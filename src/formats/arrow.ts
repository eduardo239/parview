import {
  compressionRegistry, CompressionType, DataType, Type, tableFromIPC,
  type Field as ArrowField, type Table,
} from 'apache-arrow'
import { lz4Frame, zstd } from '../core/codecs'
import { MAX_ROWS, UserFacingError, type Dataset, type Field, type Kind, type Row } from '../core/types'
import { scaleBigInt } from './avro'

let registered = false
function registerCodecs() {
  if (registered) return
  registered = true
  compressionRegistry.set(CompressionType.LZ4_FRAME, { decode: (b: Uint8Array) => lz4Frame(b) })
  compressionRegistry.set(CompressionType.ZSTD, { decode: (b: Uint8Array) => zstd(b) })
}

function kindOf(t: DataType): Kind {
  switch (t.typeId) {
    case Type.Int: case Type.Float: case Type.Decimal: return 'number'
    case Type.Utf8: case Type.LargeUtf8: return 'string'
    case Type.Bool: return 'boolean'
    case Type.Date: case Type.Timestamp: case Type.Time: case Type.Duration: case Type.Interval: return 'temporal'
    case Type.Binary: case Type.LargeBinary: case Type.FixedSizeBinary: return 'binary'
    case Type.Dictionary: return kindOf((t as unknown as { dictionary: DataType }).dictionary)
    case Type.List: case Type.FixedSizeList: case Type.Struct: case Type.Map: case Type.Union: return 'nested'
  }
  const n = String(t)
  if (/utf8|string/i.test(n)) return 'string'
  if (/binary/i.test(n)) return 'binary'
  if (/list/i.test(n)) return 'nested'
  return 'other'
}

export function arrowField(f: ArrowField): Field {
  const meta = f.metadata?.size ? Object.fromEntries(f.metadata) : undefined
  const out: Field = { name: f.name, type: String(f.type), kind: kindOf(f.type), nullable: f.nullable, meta }
  const children = (f.type as unknown as { children?: ArrowField[] }).children
  if (children?.length) out.children = children.map(arrowField)
  return out
}

const UNIT_DIV = [1000, 1, 1e-3, 1e-6] // seconds, ms, us, ns -> ms factor (multiply)

function words(v: ArrayLike<number>): bigint {
  // little-endian 32-bit words, two's complement
  let x = 0n
  for (let i = v.length - 1; i >= 0; i--) x = (x << 32n) | BigInt(v[i] >>> 0)
  const bits = BigInt(v.length * 32)
  if (v.length && v[v.length - 1] & 0x80000000) x -= 1n << bits
  return x
}

/** Converts an Arrow JS value into plain JS according to its type. */
export function arrowValue(v: unknown, t: DataType): unknown {
  if (v === null || v === undefined) return null
  switch (t.typeId) {
    case Type.Timestamp: {
      const unit = (t as unknown as { unit: number }).unit
      if (typeof v === 'bigint') return new Date(Number(v) * UNIT_DIV[unit])
      // arrow-js already converts timestamps to epoch milliseconds
      return new Date(Number(v))
    }
    case Type.Date:
      return new Date(Number(v))
    case Type.Time: {
      const unit = (t as unknown as { unit: number }).unit
      const ms = Number(v) * UNIT_DIV[unit]
      return new Date(ms).toISOString().slice(11, ms % 1000 ? 23 : 19)
    }
    case Type.Decimal: {
      const scale = (t as unknown as { scale: number }).scale
      if (typeof v === 'bigint') return scaleBigInt(v, scale)
      if (ArrayBuffer.isView(v)) return scaleBigInt(words(v as unknown as Uint32Array), scale)
      return String(v)
    }
    case Type.Struct: {
      const children = (t as unknown as { children: ArrowField[] }).children
      const o: Record<string, unknown> = {}
      const row = v as Record<string, unknown>
      for (const c of children) o[c.name] = arrowValue(row[c.name], c.type)
      return o
    }
    case Type.List: case Type.FixedSizeList: case Type.LargeList as unknown as Type.List: {
      const child = (t as unknown as { children: ArrowField[] }).children[0]
      const arr = (v as { toArray?: () => ArrayLike<unknown> }).toArray?.() ?? (v as ArrayLike<unknown>)
      return Array.from(arr as ArrayLike<unknown>, (x) => arrowValue(x, child.type))
    }
    case Type.Map: {
      const entries = (t as unknown as { children: ArrowField[] }).children[0]
      const [kf, vf] = (entries.type as unknown as { children: ArrowField[] }).children
      const o: Record<string, unknown> = {}
      const m = v as { entries?: () => Iterable<[unknown, unknown]> } & Iterable<[unknown, unknown]>
      for (const [k, val] of m) o[String(arrowValue(k, kf.type))] = arrowValue(val, vf.type)
      return o
    }
    case Type.Dictionary:
      return arrowValue(v, (t as unknown as { dictionary: DataType }).dictionary)
    case Type.Int:
      if (typeof v === 'bigint') {
        const n = Number(v)
        return Number.isSafeInteger(n) ? n : v
      }
      return v
    case Type.Float:
      return typeof v === 'number' ? v : Number(v)
  }
  if (v instanceof Uint8Array) return v.slice()
  if (typeof v === 'object' && v !== null && 'toJSON' in v) return (v as { toJSON(): unknown }).toJSON()
  return v
}

export function tableRows(table: Table, limit = MAX_ROWS): Row[] {
  const n = Math.min(table.numRows, limit)
  const cols = table.schema.fields.map((f, i) => ({ vec: table.getChildAt(i)!, type: f.type }))
  const rows: Row[] = new Array(n)
  for (let r = 0; r < n; r++) rows[r] = new Array(cols.length)
  cols.forEach(({ vec, type }, c) => {
    let r = 0
    for (const v of vec) {
      if (r >= n) break
      rows[r++][c] = arrowValue(v, type)
    }
  })
  return rows
}

export function decodeIpc(bytes: Uint8Array): Table {
  registerCodecs()
  try {
    return tableFromIPC(bytes)
  } catch (e) {
    throw new UserFacingError(`Não foi possível ler o Arrow IPC: ${(e as Error).message}`)
  }
}

export async function readArrow(file: Blob, name: string, feather: boolean): Promise<Dataset> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const table = decodeIpc(bytes)
  const columns = table.schema.fields.map(arrowField)
  const rows = tableRows(table)
  const isFile = String.fromCharCode(...bytes.subarray(0, 6)) === 'ARROW1'
  return {
    format: feather ? 'feather' : 'arrow',
    formatLabel: feather ? 'Feather' : 'Arrow',
    fileName: name,
    fileSize: file.size,
    tables: [{
      name: 'tabela',
      columns,
      rowCount: rows.length,
      rows,
      truncated: table.numRows > rows.length ? { shown: rows.length, total: table.numRows } : undefined,
    }],
    metadata: {
      Variante: isFile ? (feather ? 'Feather v2 (Arrow IPC arquivo)' : 'Arrow IPC arquivo') : 'Arrow IPC stream',
      Linhas: table.numRows,
      'Record batches': table.batches.length,
      'Metadados do esquema': Object.fromEntries(table.schema.metadata),
    },
  }
}
