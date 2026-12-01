import { useSyncExternalStore } from 'react'
import { en } from './en'
import { es } from './es'
import { pt, type Dict, type Key } from './pt'

export type { Key } from './pt'
export type Locale = 'pt' | 'en' | 'es'
export type Params = Record<string, string | number>

export const LOCALES: { id: Locale; label: string; short: string; bcp47: string }[] = [
  { id: 'en', label: 'English', short: 'EN', bcp47: 'en-US' },
  { id: 'pt', label: 'Português', short: 'PT', bcp47: 'pt-BR' },
  { id: 'es', label: 'Español', short: 'ES', bcp47: 'es-ES' },
]

const DICTS: Record<Locale, Dict> = { pt, en, es }
const STORAGE_KEY = 'parview-lang'

function detect(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'pt' || saved === 'en' || saved === 'es') return saved
  } catch { /* storage unavailable */ }
  const langs = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : []
  for (const l of langs) {
    const base = String(l).toLowerCase().slice(0, 2)
    if (base === 'pt' || base === 'en' || base === 'es') return base
  }
  return 'en'
}

let current: Locale = detect()
const listeners = new Set<() => void>()

export function getLocale(): Locale {
  return current
}

/** BCP 47 tag of the current locale, for Intl number/date formatting. */
export function intlLocale(): string {
  return LOCALES.find((l) => l.id === current)!.bcp47
}

export function setLocale(l: Locale) {
  if (l === current) return
  current = l
  try { localStorage.setItem(STORAGE_KEY, l) } catch { /* ignore */ }
  if (typeof document !== 'undefined') document.documentElement.lang = intlLocale()
  listeners.forEach((fn) => fn())
}

export function isKey(k: string): k is Key {
  return k in pt
}

function interpolate(s: string, params?: Params): string {
  if (!params) return s
  return s.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = params[name]
    if (v === undefined) return m
    return typeof v === 'number' ? v.toLocaleString(intlLocale()) : v
  })
}

export function t(key: Key, params?: Params): string {
  return interpolate(DICTS[current][key] ?? pt[key] ?? key, params)
}

/**
 * A message translated at render time, so switching languages updates text
 * produced while a file was being read (metadata values, notes, labels).
 */
export interface Msg {
  readonly $msg: Key
  readonly params?: Params
}

export function msg(key: Key, params?: Params): Msg {
  return { $msg: key, params }
}

export function isMsg(v: unknown): v is Msg {
  return typeof v === 'object' && v !== null && '$msg' in v
}

/** Renders a Msg (or passes strings through). */
export function tr(v: Msg | string): string {
  return typeof v === 'string' ? v : t(v.$msg, v.params)
}

/** Deeply replaces Msg objects with their translated strings. */
export function resolveMsgs(v: unknown): unknown {
  if (isMsg(v)) return tr(v)
  if (Array.isArray(v)) return v.map(resolveMsgs)
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveMsgs(x)]))
  }
  return v
}

/** Translates a metadata key (`m.<key>`), falling back to the key itself. */
export function metaKey(k: string): string {
  const key = `m.${k}`
  return isKey(key) ? t(key) : k
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Re-renders the component whenever the language changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale)
}

if (typeof document !== 'undefined') document.documentElement.lang = intlLocale()
