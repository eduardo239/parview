import { afterEach, describe, expect, it } from 'vitest'
import { pt } from '../src/i18n/pt'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { msg, resolveMsgs, setLocale, t, tr } from '../src/i18n'
import { UserFacingError } from '../src/core/types'
import { readCsv } from '../src/formats/csv'
import { formatCount } from '../src/core/format'

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('i18n', () => {
  afterEach(() => setLocale('pt'))

  it('every language has the same keys and placeholders', () => {
    for (const dict of [en, es]) {
      expect(Object.keys(dict).sort()).toEqual(Object.keys(pt).sort())
      for (const k of Object.keys(pt) as (keyof typeof pt)[]) {
        expect(placeholders(dict[k]), k).toEqual(placeholders(pt[k]))
        expect(dict[k].trim(), k).not.toBe('')
      }
    }
  })

  it('translates and interpolates with locale-aware numbers', () => {
    setLocale('en')
    expect(t('grid.rowsCols', { rows: 1200, cols: 3 })).toBe('1,200 rows · 3 columns')
    expect(formatCount(1200)).toBe('1,200')
    setLocale('es')
    expect(t('tab.data')).toBe('Datos')
    setLocale('pt')
    expect(t('grid.rowsCols', { rows: 1200, cols: 3 })).toBe('1.200 linhas · 3 colunas')
  })

  it('messages stored at load time follow later language changes', async () => {
    const ds = await readCsv(new Blob(['1;2\n3;4\n']), 'x.csv')
    const header = ds.metadata!.header
    setLocale('en')
    expect(resolveMsgs(ds.metadata)).toMatchObject({ header: 'missing (generated names)' })
    expect(tr(ds.tables[0].columns[0].label!)).toBe('column_1')
    setLocale('es')
    expect(tr(header as ReturnType<typeof msg>)).toBe('ausente (nombres generados)')
  })

  it('user-facing errors carry translation keys', () => {
    const e = new UserFacingError('err.avroCodec', { codec: 'xz' })
    setLocale('en')
    expect(t(e.key, e.params)).toBe('Avro codec "xz" is not supported.')
  })
})
