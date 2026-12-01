import { formatCell } from './format'
import type { Kind, Row } from './types'

export interface ColumnStats {
  count: number
  nulls: number
  distinct: number
  distinctCapped: boolean
  top: { value: string; n: number }[]
  min?: unknown
  max?: unknown
  mean?: number
  std?: number
  hist?: { bins: number[]; lo: number; hi: number }
  minLen?: number
  maxLen?: number
  trues?: number
}

const DISTINCT_CAP = 50_000
export const STATS_SAMPLE = 250_000

export function computeStats(rows: Row[], col: number, kind: Kind): ColumnStats {
  const n = Math.min(rows.length, STATS_SAMPLE)
  let nulls = 0
  const counts = new Map<string, number>()
  let capped = false
  let sum = 0
  let sumSq = 0
  let nums = 0
  let min: unknown
  let max: unknown
  let minLen = Infinity
  let maxLen = 0
  let trues = 0
  const numeric: number[] = []
  for (let i = 0; i < n; i++) {
    const v = rows[i][col]
    if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) { nulls++; continue }
    if (kind !== 'nested' && kind !== 'binary') {
      const key = typeof v === 'string' ? v : formatCell(v, 200)
      const c = counts.get(key)
      if (c !== undefined) counts.set(key, c + 1)
      else if (counts.size < DISTINCT_CAP) counts.set(key, 1)
      else capped = true
    }
    if (typeof v === 'number' || typeof v === 'bigint' || (kind === 'number' && typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)))) {
      const x = Number(v)
      if (Number.isFinite(x)) {
        sum += x; sumSq += x * x; nums++
        numeric.push(x)
        if (min === undefined || x < (min as number)) min = x
        if (max === undefined || x > (max as number)) max = x
      }
    } else if (v instanceof Date) {
      if (min === undefined || v < (min as Date)) min = v
      if (max === undefined || v > (max as Date)) max = v
    } else if (typeof v === 'string') {
      if (v.length < minLen) minLen = v.length
      if (v.length > maxLen) maxLen = v.length
    } else if (typeof v === 'boolean') {
      if (v) trues++
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([value, c]) => ({ value, n: c }))
  const s: ColumnStats = { count: n, nulls, distinct: counts.size, distinctCapped: capped, top }
  if (nums) {
    s.min = min; s.max = max
    s.mean = sum / nums
    s.std = Math.sqrt(Math.max(0, sumSq / nums - s.mean * s.mean))
    const lo = min as number
    const hi = max as number
    const B = 24
    const bins = new Array(B).fill(0)
    const w = hi - lo || 1
    for (const x of numeric) bins[Math.min(B - 1, Math.floor(((x - lo) / w) * B))]++
    s.hist = { bins, lo, hi }
  } else if (min !== undefined) { s.min = min; s.max = max }
  if (maxLen) { s.minLen = minLen; s.maxLen = maxLen }
  if (kind === 'boolean') s.trues = trues
  return s
}
