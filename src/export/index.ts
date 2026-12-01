import { formatDate } from '../core/format'
import { UserFacingError, type Field, type Row } from '../core/types'
import { base64, jsonSafe, toColumns, type ExportColumn } from './columns'

export type ExportFormatId = 'csv' | 'tsv' | 'json' | 'ndjson' | 'parquet' | 'arrow' | 'feather' | 'xlsx'
export type ParquetCodec = 'SNAPPY' | 'GZIP' | 'UNCOMPRESSED'

export interface ExportFormat {
  id: ExportFormatId
  label: string
  ext: string
  mime: string
  /** True when nested values have to be flattened to JSON text. */
  flat: boolean
}

export const EXPORT_FORMATS: ExportFormat[] = [
  { id: 'parquet', label: 'Parquet', ext: 'parquet', mime: 'application/vnd.apache.parquet', flat: false },
  { id: 'csv', label: 'CSV', ext: 'csv', mime: 'text/csv;charset=utf-8', flat: true },
  { id: 'tsv', label: 'TSV', ext: 'tsv', mime: 'text/tab-separated-values;charset=utf-8', flat: true },
  { id: 'xlsx', label: 'Excel', ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', flat: true },
  { id: 'json', label: 'JSON', ext: 'json', mime: 'application/json', flat: false },
  { id: 'ndjson', label: 'JSON Lines', ext: 'jsonl', mime: 'application/x-ndjson', flat: false },
  { id: 'arrow', label: 'Arrow IPC', ext: 'arrow', mime: 'application/vnd.apache.arrow.file', flat: false },
  { id: 'feather', label: 'Feather v2', ext: 'feather', mime: 'application/vnd.apache.arrow.file', flat: false },
]

export interface ExportOptions {
  parquetCodec?: ParquetCodec
}

/** Strips characters that are unsafe in download names and keeps it short. */
export function safeFileName(name: string, ext: string): string {
  // eslint-disable-next-line no-control-regex
  const base = name.replace(/\.[a-z0-9]{1,8}(\.gz)?$/i, '').replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120)
  return `${base || 'data'}.${ext}`
}

// ---------------------------------------------------------------- text formats

function textValue(v: unknown, type: ExportColumn['type']): unknown {
  if (v === null) return ''
  switch (type) {
    // numbers and booleans are passed through so Papa never formula-escapes "-5"
    case 'timestamp': return formatDate(v as Date)
    case 'binary': return base64(v as Uint8Array)
    case 'json': return JSON.stringify(v)
    default: return v
  }
}

async function writeDelimited(cols: ExportColumn[], delimiter: string): Promise<string> {
  const Papa = (await import('papaparse')).default
  const n = cols[0]?.values.length ?? 0
  const data: unknown[][] = new Array(n)
  for (let r = 0; r < n; r++) data[r] = cols.map((c) => textValue(c.values[r], c.type))
  // escapeFormulae neutralises cells such as "=HYPERLINK(...)" when opened in a spreadsheet
  const body = Papa.unparse({ fields: cols.map((c) => c.name), data }, { delimiter, escapeFormulae: true, newline: '\r\n' })
  return '﻿' + body + '\r\n'
}

function records(cols: ExportColumn[]): string[] {
  const n = cols[0]?.values.length ?? 0
  const out: string[] = new Array(n)
  for (let r = 0; r < n; r++) {
    const o: Record<string, unknown> = {}
    for (const c of cols) o[c.name] = c.type === 'json' ? c.values[r] : jsonSafe(c.values[r])
    out[r] = JSON.stringify(o)
  }
  return out
}

// ---------------------------------------------------------------- Arrow

/**
 * Builds Arrow buffers by hand. apache-arrow's Builder API compiles its null
 * checks with `new Function`, which our CSP (no 'unsafe-eval') rightly blocks.
 */
async function writeArrow(cols: ExportColumn[]): Promise<Uint8Array> {
  const A = await import('apache-arrow')
  const n = cols[0]?.values.length ?? 0
  const enc = new TextEncoder()

  const column = (c: ExportColumn) => {
    const validity = new Uint8Array((n + 7) >> 3)
    let nullCount = 0
    for (let i = 0; i < n; i++) {
      if (c.values[i] === null) nullCount++
      else validity[i >> 3] |= 1 << (i & 7)
    }
    const base = { length: n, nullCount, nullBitmap: nullCount ? validity : undefined }
    const typed = <T extends { [i: number]: number | bigint }>(arr: T, get: (v: unknown) => number | bigint) => {
      for (let i = 0; i < n; i++) { const v = c.values[i]; if (v !== null) arr[i] = get(v) }
      return arr
    }
    switch (c.type) {
      case 'bool': {
        const bits = new Uint8Array((n + 7) >> 3)
        for (let i = 0; i < n; i++) if (c.values[i] === true) bits[i >> 3] |= 1 << (i & 7)
        return A.makeData({ type: new A.Bool(), ...base, data: bits })
      }
      case 'int32': return A.makeData({ type: new A.Int32(), ...base, data: typed(new Int32Array(n), Number) })
      case 'int64': return A.makeData({ type: new A.Int64(), ...base, data: typed(new BigInt64Array(n), (v) => v as bigint) })
      case 'float64': return A.makeData({ type: new A.Float64(), ...base, data: typed(new Float64Array(n), Number) })
      case 'timestamp':
        return A.makeData({ type: new A.TimestampMillisecond(), ...base, data: typed(new BigInt64Array(n), (v) => BigInt((v as Date).getTime())) })
      default: {
        // Utf8 / Binary: offsets + one contiguous byte buffer
        const parts: Uint8Array[] = new Array(n)
        const offsets = new Int32Array(n + 1)
        let size = 0
        for (let i = 0; i < n; i++) {
          const v = c.values[i]
          const b = v === null ? new Uint8Array(0)
            : c.type === 'binary' ? (v as Uint8Array)
            : enc.encode(c.type === 'json' ? JSON.stringify(v) : (v as string))
          parts[i] = b
          size += b.length
          if (size > 0x7fffffff) throw new UserFacingError('export.err.failed', { msg: 'column larger than 2 GB' })
          offsets[i + 1] = size
        }
        const data = new Uint8Array(size)
        for (let i = 0; i < n; i++) data.set(parts[i], offsets[i])
        const type = c.type === 'binary' ? new A.Binary() : new A.Utf8()
        return A.makeData({ type, ...base, valueOffsets: offsets, data } as never)
      }
    }
  }

  const children = cols.map(column)
  const fields = cols.map((c, i) => {
    const meta = c.type === 'json' ? new Map([['ARROW:extension:name', 'arrow.json'], ['ARROW:extension:metadata', '']]) : undefined
    return new A.Field(c.name, children[i].type, true, meta)
  })
  const schema = new A.Schema(fields, new Map([['created_by', 'Parview']]))
  const struct = A.makeData({ type: new A.Struct(fields), length: n, nullCount: 0, children })
  const table = new A.Table(schema, [new A.RecordBatch(schema, struct)])
  return A.tableToIPC(table, 'file')
}

// ---------------------------------------------------------------- Parquet

async function writeParquet(cols: ExportColumn[], codec: ParquetCodec): Promise<Uint8Array> {
  const { parquetWriteBuffer } = await import('hyparquet-writer')
  const compressors = codec === 'GZIP' ? { GZIP: (await import('fflate')).gzipSync } : undefined
  const TYPES = {
    bool: 'BOOLEAN', int32: 'INT32', int64: 'INT64', float64: 'DOUBLE',
    timestamp: 'TIMESTAMP', string: 'STRING', binary: 'BYTE_ARRAY', json: 'JSON',
  } as const
  const buf = parquetWriteBuffer({
    columnData: cols.map((c) => ({ name: c.name, data: c.values as never, type: TYPES[c.type] })),
    codec,
    compressors,
    createdBy: 'Parview',
  })
  return new Uint8Array(buf)
}

// ---------------------------------------------------------------- entry point

/** Converts a table to the requested format, entirely in memory and in the browser. */
export async function exportTable(
  fields: Field[],
  rows: Row[],
  format: ExportFormatId,
  sheet: string,
  opts: ExportOptions = {},
): Promise<Blob> {
  if (!fields.length) throw new UserFacingError('export.err.noColumns')
  const meta = EXPORT_FORMATS.find((f) => f.id === format)!
  const cols = toColumns(fields, rows)
  let part: BlobPart
  switch (format) {
    case 'csv': part = await writeDelimited(cols, ','); break
    case 'tsv': part = await writeDelimited(cols, '\t'); break
    case 'json': {
      const recs = records(cols)
      part = recs.length ? '[\n' + recs.join(',\n') + '\n]\n' : '[]\n'
      break
    }
    case 'ndjson': part = records(cols).map((l) => l + '\n').join(''); break
    case 'arrow': case 'feather': part = await writeArrow(cols) as Uint8Array<ArrayBuffer>; break
    case 'parquet': part = await writeParquet(cols, opts.parquetCodec ?? 'SNAPPY') as Uint8Array<ArrayBuffer>; break
    case 'xlsx': part = (await import('./xlsx')).writeXlsx(cols, sheet) as Uint8Array<ArrayBuffer>; break
  }
  return new Blob([part], { type: meta.mime })
}
