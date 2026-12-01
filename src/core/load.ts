import { detectFormat } from './detect'
import { UserFacingError, type Dataset } from './types'

export const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024 // 2 GB: browsers cannot reliably hold more in memory

export async function loadFile(file: File): Promise<Dataset> {
  if (file.size === 0) throw new UserFacingError('O arquivo está vazio.')
  if (file.size > MAX_FILE_SIZE) throw new UserFacingError('Arquivos acima de 2 GB não são suportados no navegador.')
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 8)).arrayBuffer())
  const fmt = detectFormat(file.name, head, tail)
  const name = file.name
  switch (fmt) {
    case 'parquet': return (await import('../formats/parquet')).readParquet(file, name)
    case 'avro': return (await import('../formats/avro')).readAvro(file, name)
    case 'feather': return (await import('../formats/arrow')).readArrow(file, name, true)
    case 'arrow': return (await import('../formats/arrow')).readArrow(file, name, false)
    case 'orc': return (await import('../formats/orc')).readOrc(file, name)
    case 'csv': return (await import('../formats/csv')).readCsv(file, name)
    case 'json': return (await import('../formats/json')).readJson(file, name)
    case 'geojson': return (await import('../formats/json')).readGeoJson(file, name)
    case 'excel': return (await import('../formats/excel')).readExcel(file, name)
    case 'netcdf': return (await import('../formats/netcdf')).readNetcdf(file, name)
    case 'vortex': return (await import('../formats/vortex')).readVortex(file, name)
    case 'feather-v1': throw new UserFacingError('Feather v1 (formato legado) não é suportado. Regrave como Feather v2 / Arrow IPC.')
  }
  throw new UserFacingError('Formato não reconhecido. Formatos suportados: Parquet, Avro, Feather, Arrow, ORC, CSV, GeoJSON, NetCDF, JSON, Excel e Vortex.')
}
