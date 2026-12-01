import { fieldLabel } from '../core/labels'
import type { Field, Row } from '../core/types'
import { isMsg, tr } from '../i18n'

/**
 * Physical type chosen for an exported column. Every writer maps these to its
 * own type system, so all formats agree on how a column is represented.
 */
export type ColType = 'bool' | 'int32' | 'int64' | 'float64' | 'timestamp' | 'string' | 'binary' | 'json'

export interface ExportColumn {
  name: string
  type: ColType
  /** Values normalized for `type`; `null` marks a missing value. */
  values: unknown[]
}

const INT32_MAX = 2 ** 31 - 1
const INT32_MIN = -(2 ** 31)

/** Makes column names unique and non-empty (`a`, `a_2`, `a_3`…). */
export function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>()
  return names.map((raw, i) => {
    const base = raw.trim() || `column_${i + 1}`
    let name = base
    for (let n = 2; seen.has(name); n++) name = `${base}_${n}`
    seen.add(name)
    return name
  })
}

/** Converts any cell value into something `JSON.stringify` handles faithfully. */
export function jsonSafe(v: unknown): unknown {
  if (v === null || v === undefined) return null
  switch (typeof v) {
    case 'number': return Number.isFinite(v) ? v : null
    case 'bigint': return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()
    case 'string': case 'boolean': return v
    case 'function': case 'symbol': return null
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString()
  if (v instanceof Uint8Array) return base64(v)
  if (isMsg(v)) return tr(v)
  if (Array.isArray(v)) return v.map(jsonSafe)
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number | bigint>, jsonSafe)
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), jsonSafe(x)]))
  const o: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = jsonSafe(x)
  return o
}

export function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Picks a single physical type that holds every non-null value of the column. */
function inferType(values: unknown[], field: Field): ColType {
  let bool = 0, num = 0, big = 0, date = 0, str = 0, bin = 0, obj = 0
  let fractional = false
  let wide = false
  for (const v of values) {
    if (v === null || v === undefined) continue
    switch (typeof v) {
      case 'boolean': bool++; continue
      case 'number':
        num++
        if (!Number.isInteger(v)) fractional = true
        else if (v > INT32_MAX || v < INT32_MIN) wide = true
        continue
      case 'bigint': big++; continue
      case 'string': str++; continue
    }
    if (v instanceof Date) date++
    else if (v instanceof Uint8Array) bin++
    else if (isMsg(v)) str++
    else obj++
  }
  const total = bool + num + big + date + str + bin + obj
  if (!total) return 'string'
  if (obj) return 'json'
  if (bool === total) return 'bool'
  if (num + big === total) {
    if (fractional) return 'float64'
    // Keep the declared width so int64 columns stay int64 after conversion.
    if (big || wide || /int64|long|bigint|uint32/i.test(field.type)) return 'int64'
    if (/float|double|real|decimal|numeric/i.test(field.type)) return 'float64'
    return 'int32'
  }
  if (date === total) return 'timestamp'
  if (bin === total) return 'binary'
  return 'string'
}

function scalarText(v: unknown): string {
  if (typeof v === 'string') return v
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString()
  if (isMsg(v)) return tr(v)
  const j = jsonSafe(v)
  return typeof j === 'string' ? j : JSON.stringify(j)
}

function normalize(v: unknown, type: ColType): unknown {
  if (v === null || v === undefined) return null
  switch (type) {
    case 'bool': return v
    case 'int32': return Number(v)
    case 'int64': return typeof v === 'bigint' ? v : BigInt(v as number)
    case 'float64': return Number(v)
    case 'timestamp': return Number.isNaN((v as Date).getTime()) ? null : v
    case 'binary': return v
    case 'json': return jsonSafe(v)
    case 'string': return scalarText(v)
  }
}

/** Splits row-major data into typed, normalized columns ready for a writer. */
export function toColumns(fields: Field[], rows: Row[]): ExportColumn[] {
  const names = uniqueNames(fields.map(fieldLabel))
  return fields.map((field, c) => {
    const raw = rows.map((r) => r[c])
    const type = inferType(raw, field)
    return { name: names[c], type, values: raw.map((v) => normalize(v, type)) }
  })
}
