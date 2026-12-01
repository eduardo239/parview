import { describe, expect, it } from 'vitest'
import { readCsv } from '../src/formats/csv'
import { readJson, readGeoJson } from '../src/formats/json'
import { readExcel } from '../src/formats/excel'
import { readNetcdf } from '../src/formats/netcdf'
import { detectFormat } from '../src/core/detect'
import { formatCell } from '../src/core/format'
import { fixture } from './helpers'

describe('text formats', () => {
  it('csv', async () => {
    const ds = await readCsv(fixture('cidades.csv'), 'cidades.csv')
    const t = ds.tables[0]
    expect(t.rowCount).toBe(500)
    expect(t.columns.map((c) => c.type)).toEqual(['integer', 'string', 'string', 'float', 'integer', 'boolean', 'float', 'date', 'datetime'])
    expect(t.rows![0][0]).toBe(1)
    expect(ds.metadata!.Delimitador).toBe(',')
  })
  it('csv semicolon latin1 without header', async () => {
    const bytes = new Uint8Array([...'1;São;2,5\n2;Ação;3\n'].map((c) => c.charCodeAt(0)))
    const ds = await readCsv(new Blob([bytes]), 'x.csv')
    expect(ds.metadata!.Codificação).toBe('Windows-1252')
    expect(ds.tables[0].rows![0][1]).toBe('São')
    expect(ds.tables[0].columns[0].name).toBe('coluna_1')
  })
  it('json with nested table', async () => {
    const ds = await readJson(fixture('cidades.json'), 'cidades.json')
    expect(ds.tables[0].name).toBe('items')
    expect(ds.tables[0].rowCount).toBe(200)
  })
  it('ndjson', async () => {
    const ds = await readJson(fixture('rows.ndjson'), 'rows.ndjson')
    expect(ds.formatLabel).toBe('JSON Lines')
    expect(ds.tables[0].rowCount).toBe(100)
  })
  it('geojson', async () => {
    const ds = await readGeoJson(fixture('cidades.geojson'), 'cidades.geojson')
    expect(ds.geojson!.features!.length).toBe(10)
    expect(ds.tables[0].columns.map((c) => c.name)).toContain('name')
  })
  it('excel', async () => {
    const ds = await readExcel(fixture('cidades.xlsx'), 'cidades.xlsx')
    expect(ds.tables.map((t) => t.name)).toEqual(['Cidades', 'Resumo'])
    const t = ds.tables[0]
    expect(t.rowCount).toBe(300)
    expect(t.columns[1].name).toBe('Cidade')
    expect(formatCell(t.rows![1][6])).toBe('2024-01-01 09:07:00')
    expect(t.rows![0][7]).toBe('=E2*2')
    expect(t.rows![0][5]).toBe(true)
  })
  it('netcdf classic', async () => {
    const ds = await readNetcdf(fixture('clima_classic.nc'), 'clima_classic.nc')
    const tas = ds.grids!.find((g) => g.name === 'tas')!
    expect(tas.shape).toEqual([12, 18, 36])
    expect(tas.dims).toEqual(['time', 'lat', 'lon'])
    const data = await tas.read()
    expect(data.length).toBe(12 * 18 * 36)
    expect(tas.coords[1]!.length).toBe(18)
  })
  it('detects formats by magic', () => {
    const enc = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)))
    expect(detectFormat('a.bin', enc('PAR1xxxx'), enc('PAR1'))).toBe('parquet')
    expect(detectFormat('a.bin', enc('ORCxxx'), enc(''))).toBe('orc')
    expect(detectFormat('a', enc('  {"type": "FeatureCollection"'), enc(''))).toBe('geojson')
    expect(detectFormat('a.feather', enc('ARROW1'), enc(''))).toBe('feather')
    expect(detectFormat('a.vortex', enc('VTXF'), enc('VTXF'))).toBe('vortex')
  })
})
