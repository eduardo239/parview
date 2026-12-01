import { useState } from 'react'
import { formatCell, formatDate } from '../core/format'
import { IconChevron } from './Icons'
import { isMsg, t, tr } from '../i18n'

const CHUNK = 100

function isContainer(v: unknown): v is object {
  return typeof v === 'object' && v !== null && !(v instanceof Date) && !(v instanceof Uint8Array) && !isMsg(v)
}

function entriesOf(v: object): [string, unknown][] {
  if (Array.isArray(v)) return v.map((x, i) => [String(i), x])
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<unknown>, (x, i) => [String(i), x])
  return Object.entries(v)
}

function sizeOf(v: object): number {
  if (Array.isArray(v)) return v.length
  if (ArrayBuffer.isView(v)) return (v as unknown as ArrayLike<unknown>).length
  return Object.keys(v).length
}

export function Leaf({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="jt-null">null</span>
  if (typeof value === 'string') return <span className="jt-str">"{value.length > 5000 ? value.slice(0, 5000) + '…' : value}"</span>
  if (typeof value === 'number' || typeof value === 'bigint') return <span className="jt-num">{formatCell(value)}</span>
  if (typeof value === 'boolean') return <span className="jt-bool">{String(value)}</span>
  if (value instanceof Date) return <span className="jt-date">{formatDate(value)}</span>
  if (value instanceof Uint8Array) return <span className="jt-bin">{formatCell(value)}</span>
  if (isMsg(value)) return <span className="jt-str">{tr(value)}</span>
  return <span>{String(value)}</span>
}

function Node({ name, value, depth, isIndex, defaultDepth }: { name?: string; value: unknown; depth: number; isIndex?: boolean; defaultDepth: number }) {
  const [open, setOpen] = useState(depth < defaultDepth)
  const [limit, setLimit] = useState(CHUNK)
  const label = name !== undefined ? <span className={isIndex ? 'jt-idx' : 'jt-key'}>{name}</span> : null
  if (!isContainer(value)) {
    return <div className="jt-row"><span className="jt-toggle" />{label}<Leaf value={value} /></div>
  }
  const arr = Array.isArray(value) || ArrayBuffer.isView(value)
  const n = sizeOf(value)
  const summary = arr ? `[${n}]` : `{${n}}`
  const entries = open ? entriesOf(value).slice(0, limit) : []
  return (
    <div>
      <div className="jt-row">
        <button className={`jt-toggle${open ? ' open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t(open ? 'collapse' : 'expand')}>
          <IconChevron size={12} />
        </button>
        {label}
        <span className="jt-meta" onClick={() => setOpen(!open)} style={{ cursor: 'pointer' }}>{summary}{!open && n > 0 ? ' …' : ''}</span>
      </div>
      {open && (
        <div className="jt-children">
          {entries.map(([k, v]) => <Node key={k} name={k} value={v} depth={depth + 1} isIndex={arr} defaultDepth={defaultDepth} />)}
          {n > limit && (
            <button className="jt-more" onClick={() => setLimit(limit + CHUNK * 5)}>
              {t('json.more', { n: Math.min(CHUNK * 5, n - limit), rest: n - limit })}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function JsonTree({ value, name, defaultDepth = 1 }: { value: unknown; name?: string; defaultDepth?: number }) {
  return <div className="jt"><Node name={name} value={value} depth={0} defaultDepth={defaultDepth} /></div>
}
