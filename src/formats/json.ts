import { inferField } from '../core/format'
import { readText } from '../core/text'
import { msg } from '../i18n'
import { MAX_ROWS, UserFacingError, type DataTable, type Dataset, type Field, type GeoJSONLike, type Row } from '../core/types'

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Finds arrays of objects (up to depth 3) that can be shown as tables. */
function findTables(root: unknown): { path: string; items: unknown[] }[] {
  const found: { path: string; items: unknown[] }[] = []
  const walk = (v: unknown, path: string, depth: number) => {
    if (Array.isArray(v)) {
      if (v.length && v.slice(0, 100).every((x) => isPlainObject(x) || x === null)) found.push({ path: path || '$', items: v })
      else if (v.length && v.slice(0, 100).every((x) => Array.isArray(x)) && !path) found.push({ path: '$', items: v })
      return
    }
    if (isPlainObject(v) && depth < 3) for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k, depth + 1)
  }
  walk(root, '', 0)
  return found.sort((a, b) => b.items.length - a.items.length).slice(0, 12)
}

export function tableFromObjects(name: string, items: unknown[]): DataTable {
  const limited = items.slice(0, MAX_ROWS)
  if (limited.every((x) => Array.isArray(x))) {
    const width = Math.max(0, ...limited.slice(0, 1000).map((r) => (r as unknown[]).length))
    const rows = limited.map((r) => Array.from({ length: width }, (_, i) => (r as unknown[])[i] ?? null))
    const columns = Array.from({ length: width }, (_, i) => inferField(`[${i}]`, rows.slice(0, 5000).map((r) => r[i])))
    return { name, columns, rowCount: rows.length, rows }
  }
  const keys: string[] = []
  const seen = new Set<string>()
  for (const it of limited.slice(0, 10_000)) {
    if (isPlainObject(it)) for (const k of Object.keys(it)) if (!seen.has(k)) { seen.add(k); keys.push(k) }
  }
  const rows: Row[] = limited.map((it) => keys.map((k) => (isPlainObject(it) ? it[k] ?? null : null)))
  const columns: Field[] = keys.map((k, i) => inferField(k, rows.slice(0, 5000).map((r) => r[i])))
  return {
    name, columns, rowCount: rows.length, rows,
    truncated: items.length > MAX_ROWS ? { shown: MAX_ROWS, total: items.length } : undefined,
  }
}

function parseNdjson(text: string): unknown[] {
  const out: unknown[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    if (!l) continue
    try { out.push(JSON.parse(l)) } catch {
      throw new UserFacingError('err.jsonLine', { n: i + 1 })
    }
  }
  return out
}

export async function readJson(file: Blob, name: string): Promise<Dataset> {
  const { text, encoding } = await readText(file, name)
  let root: unknown
  let variant = 'JSON'
  if (/\.(ndjson|jsonl)$/i.test(name)) { root = parseNdjson(text); variant = 'JSON Lines' }
  else {
    try { root = JSON.parse(text) } catch (e) {
      try { root = parseNdjson(text); variant = 'JSON Lines' } catch {
        throw new UserFacingError('err.jsonInvalid', { msg: (e as Error).message })
      }
    }
  }
  if (isPlainObject(root) && (root.type === 'FeatureCollection' || root.type === 'Feature')) {
    return geojsonDataset(root as unknown as GeoJSONLike, name, file.size)
  }
  const tables = findTables(root).map((t) => tableFromObjects(t.path, t.items))
  return {
    format: 'json',
    formatLabel: variant,
    fileName: name,
    fileSize: file.size,
    tables,
    json: root,
    metadata: {
      variant,
      encoding,
      root: Array.isArray(root) ? msg('v.jsonRootArray', { n: root.length }) : root === null ? 'null' : typeof root,
      detectedTables: tables.map((t) => msg('v.jsonTable', { name: String(t.name), n: t.rowCount })),
    },
  }
}

export function geojsonDataset(root: GeoJSONLike, name: string, size: number): Dataset {
  const features = root.type === 'FeatureCollection' ? root.features ?? [] : [root as unknown as NonNullable<GeoJSONLike['features']>[number]]
  const geomTypes = new Map<string, number>()
  const items = features.map((f, i) => {
    const g = f?.geometry?.type ?? 'null'
    geomTypes.set(g, (geomTypes.get(g) ?? 0) + 1)
    return { '#': i, geometry: g, ...(f?.properties ?? {}) }
  })
  const table = tableFromObjects('features', items)
  const geomCol = table.columns.find((c) => c.name === 'geometry')
  if (geomCol) geomCol.label = msg('field.geometry')
  return {
    format: 'geojson',
    formatLabel: 'GeoJSON',
    fileName: name,
    fileSize: size,
    tables: [table],
    geojson: { type: 'FeatureCollection', features },
    json: root,
    metadata: {
      type: root.type,
      features: features.length,
      geometries: Object.fromEntries(geomTypes),
      ...Object.fromEntries(Object.entries(root).filter(([k]) => !['type', 'features'].includes(k))),
    },
  }
}

export async function readGeoJson(file: Blob, name: string): Promise<Dataset> {
  const { text } = await readText(file, name)
  let root: unknown
  try { root = JSON.parse(text) } catch (e) { throw new UserFacingError('err.geojsonInvalid', { msg: (e as Error).message }) }
  if (!isPlainObject(root) || typeof root.type !== 'string') throw new UserFacingError('err.geojsonNoType')
  if (root.type !== 'FeatureCollection' && root.type !== 'Feature') {
    root = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: root, properties: {} }] }
  }
  return geojsonDataset(root as unknown as GeoJSONLike, name, file.size)
}
