import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { readOrc } from '../src/formats/orc'
import { formatCell } from '../src/core/format'
import { fixture } from './helpers'

const expected = JSON.parse(readFileSync('tests/fixtures/orc_expected.json', 'utf8'))


describe('ORC', () => {
  for (const f of ['uncompressed', 'zlib', 'snappy', 'lz4', 'zstd', 'v011', 'nodict']) {
    it(`reads ${f}.orc`, async () => {
      const ds = await readOrc(fixture(`${f}.orc`), `${f}.orc`)
      const t = ds.tables[0]
      expect(t.rowCount).toBe(expected.rows)
      const names = t.columns.map((c) => c.name)
      for (let i = 0; i < 50; i++) {
        const row = Object.fromEntries(names.map((n, k) => [n, t.rows![i][k]]))
        const exp = expected.main[i]
        expect(Number(row.id)).toBe(exp.id)
        expect(row.city).toBe(exp.city)
        expect(row.category).toBe(exp.category)
        expect(row.temperature).toBe(exp.temperature)
        expect(Number(row.big)).toBe(exp.big)
        expect(row.active).toBe(exp.active)
        expect(row.price).toBe(exp.price)
        expect(formatCell(row.day)).toBe(exp.day)
        expect((row.ts as Date).getTime()).toBe(Math.floor(Date.parse(String(exp.ts).replace(' ', 'T').slice(0, 23) + 'Z')))
        expect(row.tags).toEqual(exp.tags)
        expect(row.point).toEqual(exp.point)
        expect(row.small).toBe(exp.small)
      }
      // last row sanity
      expect(Number(t.rows![t.rowCount - 1][0])).toBe(expected.rows)
    })
  }
  it('reads maps, binary, deltas', async () => {
    const ds = await readOrc(fixture('extra.orc'), 'extra.orc')
    const t = ds.tables[0]
    const names = t.columns.map((c) => c.name)
    expected.extra.forEach((exp: Record<string, unknown>, i: number) => {
      const row = Object.fromEntries(names.map((n, k) => [n, t.rows![i][k]]))
      expect(Number(row.u)).toBe(exp.u)
      expect(Number(row.seq)).toBe(exp.seq)
      expect(row.const).toBe(exp.const)
      expect(row.f).toBe(exp.f)
      if (exp.m === null) expect(row.m).toBeNull()
      else expect(row.m).toEqual(Object.fromEntries(exp.m as [string, number][]))
      if (exp.bin === null) expect(row.bin).toBeNull()
    })
  })
})
