import { describe, expect, it } from 'vitest'
import { exportTable, safeFileName, type ExportFormatId } from '../src/export'
import { toColumns, uniqueNames } from '../src/export/columns'
import { sheetName } from '../src/export/xlsx'
import { readParquet } from '../src/formats/parquet'
import { readArrow } from '../src/formats/arrow'
import { readCsv } from '../src/formats/csv'
import { readJson } from '../src/formats/json'
import { readExcel } from '../src/formats/excel'
import { formatCell, stringifyCompact } from '../src/core/format'
import type { Dataset, Field, Row } from '../src/core/types'
import { fixture } from './helpers'

const READERS: Record<ExportFormatId, (b: Blob, n: string) => Promise<Dataset>> = {
  parquet: readParquet,
  arrow: (b, n) => readArrow(b, n, false),
  feather: (b, n) => readArrow(b, n, true),
  csv: readCsv,
  tsv: readCsv,
  json: readJson,
  ndjson: readJson,
  xlsx: readExcel,
}

const byName = (ds: Dataset, row: number) => {
  const t = ds.tables[0]
  return Object.fromEntries(t.columns.map((c, i) => [c.name, t.rows![row][i]]))
}

describe('export round trip', async () => {
  const src = (await readParquet(fixture('cidades.parquet'), 'cidades.parquet')).tables[0]
  const ext: Record<ExportFormatId, string> = { parquet: 'parquet', arrow: 'arrow', feather: 'feather', csv: 'csv', tsv: 'tsv', json: 'json', ndjson: 'jsonl', xlsx: 'xlsx' }

  for (const fmt of Object.keys(READERS) as ExportFormatId[]) {
    it(`writes ${fmt} that reads back`, async () => {
      const blob = await exportTable(src.columns, src.rows!, fmt, 'cidades')
      const ds = await READERS[fmt](blob, `out.${ext[fmt]}`)
      const t = ds.tables[0]
      expect(t.rowCount).toBe(src.rowCount)
      expect(t.columns.map((c) => c.name)).toEqual(src.columns.map((c) => c.name))
      const a = byName(ds, 1)
      expect(Number(a.id)).toBe(2)
      expect(String(a.active)).toBe('false')
      expect(formatCell(a.ts)).toMatch(/^2024-01-01[ T]09:07:00/)
    })
  }

  it('keeps types in binary formats', async () => {
    for (const fmt of ['parquet', 'arrow'] as const) {
      const ds = await READERS[fmt](await exportTable(src.columns, src.rows!, fmt, 'x'), `o.${fmt}`)
      const r = byName(ds, 1)
      expect(r.active).toBe(false)
      expect(r.ts).toBeInstanceOf(Date)
      // nested values are stored as JSON (Parquet's JSON type is decoded back by the reader)
      const tags = typeof r.tags === 'string' ? JSON.parse(r.tags) : r.tags
      expect(tags).toEqual(src.rows![1][src.columns.findIndex((c) => c.name === 'tags')])
    }
  })

  it('compresses parquet with gzip', async () => {
    const blob = await exportTable(src.columns, src.rows!, 'parquet', 'x', { parquetCodec: 'GZIP' })
    const ds = await readParquet(blob, 'g.parquet')
    expect(ds.tables[0].rowCount).toBe(src.rowCount)
    expect(stringifyCompact(ds.metadata)).toContain('GZIP')
  })
})

describe('export details', () => {
  const f = (name: string, type = 'string', kind: Field['kind'] = 'string'): Field => ({ name, type, kind })

  it('dedupes column names', () => {
    expect(uniqueNames(['a', 'a', '', 'a'])).toEqual(['a', 'a_2', 'column_3', 'a_3'])
  })

  it('infers column types', () => {
    const rows: Row[] = [[1, 1.5, 2n ** 60n, true, new Date(0), 'x', { a: 1 }, 7], [null, 2, null, null, null, null, [1], 2 ** 40]]
    const cols = toColumns([f('i'), f('f'), f('b'), f('t'), f('d'), f('s'), f('j'), f('w')], rows)
    expect(cols.map((c) => c.type)).toEqual(['int32', 'float64', 'int64', 'bool', 'timestamp', 'string', 'json', 'int64'])
    expect(cols[7].values).toEqual([7n, 2n ** 40n])
  })

  it('neutralises spreadsheet formulas in CSV but keeps negative numbers', async () => {
    const text = await (await exportTable([f('a'), f('n', 'int32', 'number')], [['=1+1', -5]], 'csv', 'x')).text()
    expect(text).toContain(`"'=1+1",-5`)
  })

  it('keeps big integers exact in JSON', async () => {
    const text = await (await exportTable([f('n', 'int64', 'number')], [[2n ** 60n], [3n]], 'json', 'x')).text()
    expect(JSON.parse(text)).toEqual([{ n: (2n ** 60n).toString() }, { n: 3 }])
  })

  it('writes Excel dates as dates', async () => {
    const d = new Date(Date.UTC(2024, 4, 6, 12, 30))
    const ds = await readExcel(await exportTable([f('d'), f('x')], [[d, '=SUM(A1)'], [new Date(Date.UTC(2024, 0, 1)), 'ok']], 'xlsx', 'S'), 's.xlsx')
    const rows = ds.tables[0].rows!
    expect(rows[0][0]).toEqual(d)
    expect(rows[0][1]).toBe('=SUM(A1)') // stored as text, never as a formula
    expect(formatCell(rows[1][0])).toBe('2024-01-01')
  })

  it('round-trips nulls for every type through Arrow and Parquet', async () => {
    const fields = [f('b'), f('i'), f('l', 'int64'), f('x'), f('t'), f('s'), f('bin'), f('j')]
    const d = new Date(Date.UTC(2020, 1, 3, 4, 5, 6, 7))
    const rows: Row[] = [
      [true, 1, 2n ** 50n, 1.5, d, 'olá', new Uint8Array([1, 2]), { k: [1] }],
      [null, null, null, null, null, null, null, null],
      [false, -3, -1n, -0.25, new Date(0), '', new Uint8Array(0), [true]],
    ]
    for (const fmt of ['arrow', 'parquet'] as const) {
      const ds = await READERS[fmt](await exportTable(fields, rows, fmt, 'x'), `n.${fmt}`)
      const got = ds.tables[0].rows!
      expect(got[1].every((v) => v === null)).toBe(true)
      // readers may hand back safe int64 values as plain numbers
      const norm = (r: Row) => r.slice(0, 6).map((v) => (typeof v === 'bigint' ? Number(v) : v))
      expect(norm(got[0])).toEqual([true, 1, 2 ** 50, 1.5, d, 'olá'])
      expect(norm(got[2])).toEqual([false, -3, -1, -0.25, new Date(0), ''])
      // hyparquet decodes un-annotated BYTE_ARRAY as text, so only Arrow keeps the bytes as-is
      if (fmt === 'arrow') expect(Array.from(got[0][6] as Uint8Array)).toEqual([1, 2])
    }
  })

  it('exports an empty table', async () => {
    for (const fmt of ['parquet', 'arrow', 'xlsx', 'csv', 'json'] as const) {
      const ds = await READERS[fmt](await exportTable([f('a'), f('n', 'int32', 'number')], [], fmt, 'x'), `e.${fmt}`)
      expect(ds.tables[0]?.rowCount ?? 0).toBe(0)
    }
  })

  it('cleans file and sheet names', () => {
    expect(safeFileName('dados/2024:v1.parquet', 'csv')).toBe('dados_2024_v1.csv')
    expect(safeFileName('x.csv.gz', 'json')).toBe('x.json')
    expect(safeFileName('...', 'csv')).toBe('data.csv')
    expect(sheetName('a/b[1]*' + 'x'.repeat(40))).toHaveLength(31)
  })
})
