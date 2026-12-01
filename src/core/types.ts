export type FormatId =
  | 'parquet' | 'avro' | 'feather' | 'arrow' | 'orc' | 'csv'
  | 'geojson' | 'netcdf' | 'json' | 'excel' | 'vortex'

/** Broad category of a column, used for alignment, icons and statistics. */
export type Kind = 'number' | 'string' | 'boolean' | 'temporal' | 'binary' | 'nested' | 'other'

export interface Field {
  name: string
  /** Human readable type, e.g. `int64`, `list<string>`, `timestamp[us]`. */
  type: string
  kind: Kind
  nullable?: boolean
  children?: Field[]
  meta?: Record<string, string>
}

export type Row = unknown[]

export interface DataTable {
  name: string
  columns: Field[]
  rowCount: number
  /** Fully materialized rows (all `rowCount` rows). */
  rows?: Row[]
  /** Lazy access for big files; `rows` is undefined when this is used. */
  fetch?: (start: number, end: number) => Promise<Row[]>
  /** Set when only the first `shown` of `total` rows were loaded. */
  truncated?: { shown: number; total: number | null }
}

/** An n-dimensional numeric variable (NetCDF / HDF5). */
export interface GridVariable {
  name: string
  path: string
  dtype: string
  shape: number[]
  dims: string[]
  attrs: Record<string, unknown>
  /** Reads the whole variable as a flat array (C order), with scale/offset/fill applied. */
  read: () => Promise<ArrayLike<number> | unknown[]>
  /** Coordinate values for each dimension, when available. */
  coords: (ArrayLike<number> | unknown[] | null)[]
}

export interface Dataset {
  format: FormatId
  formatLabel: string
  fileName: string
  fileSize: number
  tables: DataTable[]
  /** Schema tree, defaults to the first table's columns. */
  schema?: Field[]
  metadata?: Record<string, unknown>
  json?: unknown
  geojson?: GeoJSONLike
  grids?: GridVariable[]
  notes?: string[]
}

export interface GeoJSONLike {
  type: string
  features?: { type: string; geometry: Geometry | null; properties?: Record<string, unknown> | null }[]
  geometry?: Geometry
  coordinates?: unknown
  geometries?: Geometry[]
}

export interface Geometry {
  type: string
  coordinates?: unknown
  geometries?: Geometry[]
}

export const MAX_ROWS = 1_000_000

export class UserFacingError extends Error {}
