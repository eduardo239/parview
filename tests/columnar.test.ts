import { describe, expect, it } from 'vitest'
import { readArrow } from '../src/formats/arrow'
import { readParquet } from '../src/formats/parquet'
import { formatCell } from '../src/core/format'
import { fixture } from './helpers'

const check = (cols: string[], row: unknown[]) => {
  const r = Object.fromEntries(cols.map((c, i) => [c, row[i]]))
  expect(r.id).toBe(2)
  expect(formatCell(r.day)).toBe('2024-01-02')
  expect(formatCell(r.ts)).toBe('2024-01-01 09:07:00')
  expect(r.point).toMatchObject({ x: expect.any(Number), y: expect.any(Number) })
  expect(Array.isArray(r.tags)).toBe(true)
  expect(String(r.price)).toMatch(/^\d+(\.\d+)?$/)
  expect(r.active).toBe(false)
  return r
}

describe('columnar', () => {
  for (const f of ['cidades.feather', 'lz4.feather', 'cidades.arrow', 'stream.arrows']) {
    it(`reads ${f}`, async () => {
      const ds = await readArrow(fixture(f), f, f.endsWith('feather'))
      const t = ds.tables[0]
      expect(t.rowCount).toBe(1200)
      const r = check(t.columns.map((c) => c.name), t.rows![1])
      expect(r.price).toMatch(/^\d+\.\d\d$/)
    })
  }
  for (const f of ['cidades.parquet', 'snappy.parquet', 'gzip.parquet']) {
    it(`reads ${f}`, async () => {
      const ds = await readParquet(fixture(f), f)
      const t = ds.tables[0]
      expect(t.rowCount).toBe(1200)
      check(t.columns.map((c) => c.name), t.rows![1])
      expect(t.columns.find((c) => c.name === 'tags')?.type).toBe('list<string>')
    })
  }
})
