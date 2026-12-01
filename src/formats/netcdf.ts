import { stringifyCompact } from '../core/format'
import { UserFacingError, type Dataset, type Field, type GridVariable, type Row } from '../core/types'
import { msg } from '../i18n'

const SUMMARY_COLUMNS: Field[] = [
  { name: 'variable', label: msg('field.variable'), type: 'string', kind: 'string' },
  { name: 'dimensions', label: msg('field.dimensions'), type: 'string', kind: 'string' },
  { name: 'shape', label: msg('field.shape'), type: 'string', kind: 'string' },
  { name: 'type', label: msg('field.type'), type: 'string', kind: 'string' },
  { name: 'units', label: msg('field.units'), type: 'string', kind: 'string' },
  { name: 'description', label: msg('field.description'), type: 'string', kind: 'string' },
]

function attrValue(v: unknown): unknown {
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    const arr = Array.from(v as unknown as ArrayLike<number | bigint>, (x) => (typeof x === 'bigint' ? Number(x) : x))
    return arr.length === 1 ? arr[0] : arr
  }
  if (Array.isArray(v) && v.length === 1) return v[0]
  return v
}

/** Applies CF conventions: _FillValue/missing_value → NaN, scale_factor and add_offset. */
function applyCF(data: ArrayLike<number>, attrs: Record<string, unknown>): ArrayLike<number> {
  const fill = [attrs._FillValue, attrs.missing_value].flat().filter((x) => typeof x === 'number') as number[]
  const scale = typeof attrs.scale_factor === 'number' ? attrs.scale_factor : 1
  const offset = typeof attrs.add_offset === 'number' ? attrs.add_offset : 0
  if (!fill.length && scale === 1 && offset === 0 && !(data instanceof BigInt64Array) && !(data instanceof BigUint64Array)) return data
  const out = new Float64Array(data.length)
  for (let i = 0; i < data.length; i++) {
    const v = Number(data[i])
    out[i] = fill.includes(v) ? NaN : v * scale + offset
  }
  return out
}

function summaryRow(v: Omit<GridVariable, 'read' | 'coords'>): Row {
  return [
    v.path,
    v.dims.length ? v.dims.join(', ') : '—',
    v.shape.length ? v.shape.join(' × ') : msg('nc.scalar'),
    v.dtype,
    String(v.attrs.units ?? ''),
    String(v.attrs.long_name ?? v.attrs.standard_name ?? v.attrs.description ?? ''),
  ]
}

async function readClassic(bytes: Uint8Array, name: string, size: number): Promise<Dataset> {
  const { NetCDFReader } = await import('netcdfjs')
  let reader: InstanceType<typeof NetCDFReader>
  try {
    reader = new NetCDFReader(bytes)
  } catch (e) {
    throw new UserFacingError('err.ncInvalid', { msg: (e as Error).message })
  }
  const dims = reader.dimensions
  const recordLen = reader.recordDimension?.length ?? 0
  const recordId = reader.recordDimension?.id
  const globals = Object.fromEntries(reader.globalAttributes.map((a) => [a.name, a.value]))
  const vars: GridVariable[] = []
  const byName = new Map<string, GridVariable>()
  for (const v of reader.variables) {
    const attrs = Object.fromEntries((v.attributes as { name: string; value: unknown }[]).map((a) => [a.name, attrValue(a.value)]))
    const dimNames = v.dimensions.map((d) => dims[d].name)
    const shape = v.dimensions.map((d) => (d === recordId ? recordLen : dims[d].size))
    const gv: GridVariable = {
      name: v.name,
      path: v.name,
      dtype: v.type,
      shape,
      dims: dimNames,
      attrs,
      read: async () => {
        const raw = reader.getDataVariable(v.name)
        if (v.type === 'char') return [reader.getDataVariableAsString(v.name)]
        const flat = (raw as unknown[]).flat(Infinity) as number[]
        return applyCF(Float64Array.from(flat), attrs)
      },
      coords: [],
    }
    vars.push(gv)
    byName.set(v.name, gv)
  }
  for (const v of vars) v.coords = v.dims.map(() => null)
  await attachCoords(vars, byName)
  return {
    format: 'netcdf',
    formatLabel: 'NetCDF',
    fileName: name,
    fileSize: size,
    tables: [{ name: msg('table.variables'), columns: SUMMARY_COLUMNS, rows: vars.map(summaryRow), rowCount: vars.length }],
    grids: vars,
    metadata: {
      format: msg('nc.classic', { v: reader.version }),
      dimensions: Object.fromEntries(dims.map((d, i) => [d.name, i === recordId ? msg('nc.unlimited', { n: recordLen }) : d.size])),
      globalAttributes: globals,
    },
  }
}

async function attachCoords(vars: GridVariable[], byName: Map<string, GridVariable>) {
  for (const v of vars) {
    const coords: GridVariable['coords'] = []
    for (let i = 0; i < v.dims.length; i++) {
      const c = byName.get(v.dims[i])
      if (c && c.shape.length === 1 && c.shape[0] === v.shape[i] && c !== v) {
        try { coords.push((await c.read()) as ArrayLike<number>) } catch { coords.push(null) }
      } else coords.push(null)
    }
    v.coords = coords
  }
}

async function readHdf5(bytes: Uint8Array, name: string, size: number): Promise<Dataset> {
  const h5wasm = await import('h5wasm')
  const Module = await h5wasm.ready
  const FS = (Module as unknown as { FS: { writeFile(p: string, d: Uint8Array): void; unlink(p: string): void } }).FS
  const path = `/parview_${Date.now()}_${Math.random().toString(36).slice(2)}.h5`
  FS.writeFile(path, bytes)
  let file: InstanceType<typeof h5wasm.File>
  try {
    file = new h5wasm.File(path, 'r')
  } catch (e) {
    FS.unlink(path)
    throw new UserFacingError('err.hdf5Open', { msg: (e as Error).message })
  }

  const readAttrs = (obj: { attrs: Record<string, { value: unknown }> }) => {
    const out: Record<string, unknown> = {}
    for (const [k, a] of Object.entries(obj.attrs)) {
      if (k === 'DIMENSION_LIST' || k === 'REFERENCE_LIST') continue
      try { out[k] = attrValue(a.value) } catch { out[k] = msg('nc.unreadable') }
    }
    return out
  }

  type DS = InstanceType<typeof h5wasm.Dataset>
  type GR = InstanceType<typeof h5wasm.Group>
  const datasets: { path: string; ds: DS }[] = []
  const groups: Record<string, unknown> = {}
  let netcdf4 = false
  const walk = (g: GR, prefix: string, depth: number) => {
    if (depth > 16) return
    for (const key of g.keys()) {
      let child: unknown
      try { child = g.get(key) } catch { continue }
      const p = prefix ? `${prefix}/${key}` : key
      if (child instanceof h5wasm.Group) {
        groups[p] = readAttrs(child as unknown as { attrs: Record<string, { value: unknown }> })
        walk(child as GR, p, depth + 1)
      } else if (child instanceof h5wasm.Dataset) {
        datasets.push({ path: p, ds: child as DS })
      }
    }
  }
  walk(file as unknown as GR, '', 0)
  const rootAttrs = readAttrs(file as unknown as { attrs: Record<string, { value: unknown }> })
  if ('_NCProperties' in rootAttrs) netcdf4 = true

  const dtypeName = (ds: DS): string => {
    const m = ds.metadata
    const t = ['int', 'float', 'time', 'string', 'bitfield', 'opaque', 'compound', 'reference', 'enum', 'vlen', 'array'][m.type] ?? 'unknown'
    if (t === 'int') return `${m.signed ? 'int' : 'uint'}${m.size * 8}`
    if (t === 'float') return `float${m.size * 8}`
    return t
  }

  // Dimension scales (netCDF-4 coordinate variables)
  const scales = datasets.filter(({ ds }) => {
    try { return String(attrValue(ds.attrs.CLASS?.value)) === 'DIMENSION_SCALE' } catch { return false }
  })

  const vars: GridVariable[] = []
  const byName = new Map<string, GridVariable>()
  for (const { path: p, ds } of datasets) {
    const shape = ds.shape ?? []
    const attrs = readAttrs(ds as unknown as { attrs: Record<string, { value: unknown }> })
    const isScale = attrs.CLASS === 'DIMENSION_SCALE'
    const base = p.split('/').pop()!
    // Match each axis to a 1-D dimension scale of the same length (first unused one wins).
    const usedDims = new Set<string>()
    const dims = shape.map((n, i) => {
      if (isScale && shape.length === 1) return base
      const match = scales.find((s) => s.ds.shape?.length === 1 && s.ds.shape[0] === n && !usedDims.has(s.path))
      if (!match) return `dim${i}`
      usedDims.add(match.path)
      return match.path.split('/').pop()!
    })
    const meta = { ...attrs }
    delete meta.CLASS
    delete meta.NAME
    delete meta._Netcdf4Dimid
    delete meta._Netcdf4Coordinates
    if (isScale && typeof attrs.NAME === 'string' && attrs.NAME.startsWith('This is a netCDF dimension but not a netCDF variable')) continue
    const gv: GridVariable = {
      name: base,
      path: p,
      dtype: dtypeName(ds),
      shape,
      dims,
      attrs: meta,
      read: async () => {
        const v = ds.value
        if (v === null) return []
        if (ArrayBuffer.isView(v)) return applyCF(v as unknown as ArrayLike<number>, attrs)
        return Array.isArray(v) ? (v as unknown[]).flat(Infinity) : [v]
      },
      coords: [],
    }
    vars.push(gv)
    if (!byName.has(base)) byName.set(base, gv)
  }
  await attachCoords(vars, byName)

  return {
    format: 'netcdf',
    formatLabel: netcdf4 ? 'NetCDF-4' : 'HDF5',
    fileName: name,
    fileSize: size,
    tables: [{ name: msg('table.variables'), columns: SUMMARY_COLUMNS, rows: vars.map(summaryRow), rowCount: vars.length }],
    grids: vars,
    metadata: {
      format: netcdf4 ? 'NetCDF-4 (HDF5)' : 'HDF5',
      globalAttributes: rootAttrs,
      ...(Object.keys(groups).length ? { groups } : {}),
      variables: Object.fromEntries(vars.map((v) => [v.path, v.shape.length ? `${v.dtype} [${v.shape.join(' × ')}] ${stringifyCompact(v.dims)}` : v.dtype])),
    },
  }
}

export async function readNetcdf(file: Blob, name: string): Promise<Dataset> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes[0] === 0x43 && bytes[1] === 0x44 && bytes[2] === 0x46) {
    if (bytes[3] === 5) throw new UserFacingError('err.ncCdf5')
    return readClassic(bytes, name, file.size)
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x48) return readHdf5(bytes, name, file.size)
  throw new UserFacingError('err.ncFormat')
}
