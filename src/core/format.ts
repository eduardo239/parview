import { intlLocale, isMsg, tr } from '../i18n'
import type { Field, Kind } from './types'

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

export function formatDate(d: Date, kind: 'date' | 'datetime' = 'datetime'): string {
  if (Number.isNaN(d.getTime())) return 'Invalid Date'
  const y = d.getUTCFullYear()
  const date = `${y < 0 ? '-' + pad(-y, 4) : pad(y, 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  if (kind === 'date') return date
  const ms = d.getUTCMilliseconds()
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  if (ms === 0 && time === '00:00:00') return date
  return `${date} ${time}${ms ? '.' + pad(ms, 3) : ''}`
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i === 0 || n >= 100 ? 0 : 1)} ${units[i]}`
}

export function formatCount(n: number): string {
  return n.toLocaleString(intlLocale())
}

function hex(bytes: Uint8Array, max = 16): string {
  let s = ''
  for (let i = 0; i < Math.min(bytes.length, max); i++) s += bytes[i].toString(16).padStart(2, '0')
  return s + (bytes.length > max ? '…' : '')
}

/** Short single-line representation used inside table cells. */
export function formatCell(v: unknown, max = 200): string {
  if (v === null || v === undefined) return 'null'
  switch (typeof v) {
    case 'string': return v.length > max ? v.slice(0, max) + '…' : v
    case 'number':
      if (Number.isNaN(v)) return 'NaN'
      if (!Number.isFinite(v)) return v > 0 ? '∞' : '-∞'
      return Number.isInteger(v) ? String(v) : formatFloat(v)
    case 'bigint': return v.toString()
    case 'boolean': return v ? 'true' : 'false'
  }
  if (v instanceof Date) return formatDate(v)
  if (v instanceof Uint8Array) return `0x${hex(v)} (${v.length} B)`
  if (isMsg(v)) return tr(v)
  const s = stringifyCompact(v, max)
  return s.length > max ? s.slice(0, max) + '…' : s
}

export function formatFloat(v: number): string {
  if (v !== 0 && (Math.abs(v) >= 1e15 || Math.abs(v) < 1e-6)) return v.toExponential(6).replace(/\.?0+e/, 'e')
  // Keep shortest round-trip representation, but avoid absurd float noise.
  const s = String(v)
  if (s.length <= 18) return s
  return String(Number(v.toPrecision(15)))
}

/** JSON-like compact string supporting bigint, Date, typed arrays. Stops early once `max` is exceeded. */
export function stringifyCompact(v: unknown, max = Infinity): string {
  let out = ''
  const seen = new Set<unknown>()
  const walk = (x: unknown) => {
    if (out.length > max) return
    if (x === null || x === undefined) { out += 'null'; return }
    if (typeof x === 'string') { out += JSON.stringify(x); return }
    if (typeof x === 'number' || typeof x === 'bigint' || typeof x === 'boolean') { out += formatCell(x); return }
    if (x instanceof Date) { out += formatDate(x); return }
    if (x instanceof Uint8Array) { out += `0x${hex(x)}`; return }
    if (typeof x !== 'object') { out += String(x); return }
    if (seen.has(x)) { out += '[circular]'; return }
    seen.add(x)
    if (Array.isArray(x) || ArrayBuffer.isView(x)) {
      const arr = x as ArrayLike<unknown>
      out += '['
      for (let i = 0; i < arr.length; i++) {
        if (i) out += ', '
        walk(arr[i])
        if (out.length > max) break
      }
      out += ']'
    } else {
      out += '{'
      let first = true
      for (const [k, val] of Object.entries(x as object)) {
        if (!first) out += ', '
        first = false
        out += k + ': '
        walk(val)
        if (out.length > max) break
      }
      out += '}'
    }
    seen.delete(x)
  }
  walk(v)
  return out
}

export function kindOfValue(v: unknown): Kind {
  if (v === null || v === undefined) return 'other'
  switch (typeof v) {
    case 'number': case 'bigint': return 'number'
    case 'string': return 'string'
    case 'boolean': return 'boolean'
  }
  if (v instanceof Date) return 'temporal'
  if (v instanceof Uint8Array) return 'binary'
  if (typeof v === 'object') return 'nested'
  return 'other'
}

/** Infers a Field from sample values (for schemaless formats). */
export function inferField(name: string, values: unknown[]): Field {
  const kinds = new Map<Kind, number>()
  let nulls = 0
  let ints = true
  for (const v of values) {
    if (v === null || v === undefined) { nulls++; continue }
    const k = kindOfValue(v)
    kinds.set(k, (kinds.get(k) ?? 0) + 1)
    if (typeof v === 'number' && !Number.isInteger(v)) ints = false
  }
  let kind: Kind = 'other'
  let type = 'null'
  if (kinds.size === 1) {
    kind = [...kinds.keys()][0]
    type = kind === 'number' ? (ints ? 'integer' : 'float') : kind === 'temporal' ? 'datetime' : kind === 'nested' ? 'object' : kind
  } else if (kinds.size > 1) {
    kind = 'other'
    type = 'mixed'
  }
  return { name, type, kind, nullable: nulls > 0 }
}

export function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : 1
  if ((typeof a === 'bigint' || typeof a === 'number') && (typeof b === 'bigint' || typeof b === 'number')) return Number(a) - Number(b)
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime()
  if (typeof a === 'boolean' && typeof b === 'boolean') return a ? 1 : -1
  return collator().compare(formatCell(a, 1000), formatCell(b, 1000))
}

const collators = new Map<string, Intl.Collator>()
function collator(): Intl.Collator {
  const loc = intlLocale()
  let c = collators.get(loc)
  if (!c) { c = new Intl.Collator(loc, { numeric: true, sensitivity: 'base' }); collators.set(loc, c) }
  return c
}
