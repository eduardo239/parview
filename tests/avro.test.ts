import { describe, expect, it } from 'vitest'
import { readAvro } from '../src/formats/avro'
import { formatCell } from '../src/core/format'
import { fixture } from './helpers'

describe('Avro', () => {
  for (const codec of ['null', 'deflate', 'snappy', 'zstandard']) {
    it(`reads ${codec} codec`, async () => {
      const ds = await readAvro(fixture(`${codec}.avro`), 'x.avro')
      const t = ds.tables[0]
      expect(t.rowCount).toBe(1200)
      const names = t.columns.map((c) => c.name)
      const r = Object.fromEntries(names.map((n, k) => [n, t.rows![1][k]]))
      expect(r.id).toBe(2)
      expect(typeof r.city).toBe('string')
      expect(r.attrs).toEqual({})
      expect(t.rows![0][names.indexOf('attrs')]).toEqual({ k: 1.5, z: -2 })
      expect(formatCell(r.day)).toBe('2024-01-02')
      expect(formatCell(r.ts)).toMatch(/^2024-01-01 \d\d:07:00$/)
      expect(r.hash).toEqual(new Uint8Array([0, 0, 0, 2]))
      expect(String(r.price)).toMatch(/^\d+\.\d\d$/)
      expect(ds.metadata!.Codec).toBe(codec)
    })
  }
})
