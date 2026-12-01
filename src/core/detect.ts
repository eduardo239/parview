import type { FormatId } from './types'

export interface FormatInfo {
  id: FormatId
  label: string
  extensions: string[]
  description: string
}

export const FORMATS: FormatInfo[] = [
  { id: 'parquet', label: 'Parquet', extensions: ['parquet', 'pq', 'parq'], description: 'Colunar Apache Parquet' },
  { id: 'avro', label: 'Avro', extensions: ['avro'], description: 'Apache Avro (container)' },
  { id: 'feather', label: 'Feather', extensions: ['feather', 'fea'], description: 'Feather v2 (Arrow IPC)' },
  { id: 'arrow', label: 'Arrow', extensions: ['arrow', 'arrows', 'ipc'], description: 'Arrow IPC arquivo/stream' },
  { id: 'orc', label: 'ORC', extensions: ['orc'], description: 'Apache ORC' },
  { id: 'csv', label: 'CSV', extensions: ['csv', 'tsv', 'tab', 'psv', 'txt'], description: 'Texto delimitado' },
  { id: 'geojson', label: 'GeoJSON', extensions: ['geojson'], description: 'Features geográficas' },
  { id: 'netcdf', label: 'NetCDF', extensions: ['nc', 'nc4', 'netcdf', 'cdf', 'h5', 'hdf5', 'he5'], description: 'NetCDF 3/4 e HDF5' },
  { id: 'json', label: 'JSON', extensions: ['json', 'jsonl', 'ndjson'], description: 'JSON e JSON Lines' },
  { id: 'excel', label: 'Excel', extensions: ['xlsx', 'xlsm'], description: 'Planilhas Office Open XML' },
  { id: 'vortex', label: 'Vortex', extensions: ['vortex', 'vtx'], description: 'Colunar Vortex' },
]

export const ACCEPT = FORMATS.flatMap((f) => f.extensions.map((e) => '.' + e)).join(',')

export function extensionOf(name: string): string {
  const base = name.toLowerCase().replace(/\.(gz|gzip)$/, '')
  const i = base.lastIndexOf('.')
  return i >= 0 ? base.slice(i + 1) : ''
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v)
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))

/**
 * Detects the format using magic bytes first and falling back to the extension.
 * `head`/`tail` are the first/last bytes of the file.
 */
export function detectFormat(name: string, head: Uint8Array, tail: Uint8Array): FormatId | 'feather-v1' | null {
  const ext = extensionOf(name)
  if (startsWith(head, ascii('PAR1'))) return 'parquet'
  if (startsWith(head, ascii('Obj'), 0) && head[3] === 1) return 'avro'
  if (startsWith(head, ascii('ARROW1'))) return ext === 'feather' || ext === 'fea' ? 'feather' : 'arrow'
  if (startsWith(head, [0xff, 0xff, 0xff, 0xff])) return 'arrow'
  if (startsWith(head, ascii('FEA1'))) return 'feather-v1'
  if (startsWith(head, ascii('ORC'))) return 'orc'
  if (startsWith(head, ascii('VTXF')) || (tail.length >= 4 && startsWith(tail, ascii('VTXF'), tail.length - 4))) return 'vortex'
  if (startsWith(head, ascii('CDF')) && [1, 2, 5].includes(head[3])) return 'netcdf'
  if (startsWith(head, [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a])) return 'netcdf'
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return ext === 'xlsx' || ext === 'xlsm' || ext === '' ? 'excel' : null
  const byExt = FORMATS.find((f) => f.extensions.includes(ext))
  if (byExt) return byExt.id
  // Sniff text content
  let i = 0
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) i = 3
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x0a || head[i] === 0x0d || head[i] === 0x09)) i++
  if (head[i] === 0x7b || head[i] === 0x5b) {
    const text = new TextDecoder().decode(head)
    if (/"type"\s*:\s*"(FeatureCollection|Feature)"/.test(text)) return 'geojson'
    return 'json'
  }
  if (head.length && head.every((b) => b === 9 || b === 10 || b === 13 || b >= 32)) return 'csv'
  return null
}

export function formatLabel(id: FormatId): string {
  return FORMATS.find((f) => f.id === id)?.label ?? id
}
