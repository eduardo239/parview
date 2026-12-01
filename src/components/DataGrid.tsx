import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { compareValues, formatCell } from '../core/format'
import { UserFacingError, type DataTable, type Field, type Row } from '../core/types'
import { fieldLabel, tableName } from '../core/labels'
import { t } from '../i18n'
import { IconChevronDown, IconChevronUp, IconDownload, IconSearch, IconX } from './Icons'
import { KindIcon } from './KindIcon'
import { ExportDialog, type ExportScope } from './ExportDialog'

const ROW_H = 34
const OVERSCAN = 12
const PAGE = 500
const EXPORT_FETCH_LIMIT = 2_000_000

interface Props {
  table: DataTable
  selected: number | null
  onSelect: (index: number | null, row: Row | null) => void
  onLoadAll?: () => void
  loadingAll?: boolean
  /** Base name used for exported files. */
  exportName?: string
}

function initialWidth(f: Field, rows: Row[] | undefined, i: number): number {
  let w = Math.max(fieldLabel(f).length * 8.2 + 52, Math.min(f.type.length * 7 + 28, 180))
  if (rows) {
    for (let r = 0; r < Math.min(rows.length, 200); r++) {
      const s = formatCell(rows[r][i], 80)
      w = Math.max(w, s.length * 7.6 + 28)
    }
  } else w = Math.max(w, 140)
  return Math.round(Math.min(Math.max(w, 80), 420))
}

function Cell({ v, field, width }: { v: unknown; field: Field; width: number }) {
  const style: CSSProperties = { width }
  const cls = field.kind === 'number' ? 'num' : field.kind
  if (v === undefined) return <div className={`g-cell ${cls}`} style={style}><div className="loading-cell" /></div>
  if (v === null) return <div className={`g-cell ${cls}`} style={style}><span className="v-null">null</span></div>
  if (typeof v === 'boolean') {
    return <div className={`g-cell ${cls}`} style={style}><span className={`v-bool ${v ? 't' : 'f'}`}>{v ? 'true' : 'false'}</span></div>
  }
  const kindCls = typeof v === 'number' || typeof v === 'bigint' ? 'num' : cls
  const text = formatCell(v)
  return <div className={`g-cell ${kindCls}`} style={style} title={text.length > 30 ? text : undefined}><span>{text}</span></div>
}

export function DataGrid({ table, selected, onSelect, onLoadAll, loadingAll, exportName }: Props) {
  const { columns, rows, rowCount } = table
  const lazy = !rows && !!table.fetch
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(600)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [widths, setWidths] = useState<number[]>(() => columns.map((c, i) => initialWidth(c, rows, i)))
  const [pages, setPages] = useState<Map<number, Row[]>>(new Map())
  const pending = useRef(new Set<number>())
  const [resizing, setResizing] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    setWidths(columns.map((c, i) => initialWidth(c, rows, i)))
    setSort(null)
    setQuery('')
    setDebounced('')
    setPages(new Map())
    pending.current.clear()
    scrollRef.current?.scrollTo({ top: 0, left: 0 })
  }, [table, columns, rows])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim().toLowerCase()), 180)
    return () => clearTimeout(t)
  }, [query])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    setViewH(el.clientHeight)
    return () => ro.disconnect()
  }, [])

  // Filter + sort produce an index permutation over materialized rows.
  const order = useMemo<Uint32Array | null>(() => {
    if (!rows) return null
    let idx: number[] | null = null
    if (debounced) {
      idx = []
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r]
        for (let c = 0; c < row.length; c++) {
          const v = row[c]
          if (v === null || v === undefined) continue
          const s = typeof v === 'string' ? v : formatCell(v, 400)
          if (s.toLowerCase().includes(debounced)) { idx.push(r); break }
        }
      }
    }
    if (sort) {
      if (!idx) idx = Array.from({ length: rows.length }, (_, i) => i)
      const { col, dir } = sort
      idx.sort((a, b) => {
        const va = rows[a][col]
        const vb = rows[b][col]
        if (va == null && vb == null) return a - b
        if (va == null) return 1
        if (vb == null) return -1
        return dir * compareValues(va, vb) || a - b
      })
    }
    return idx ? Uint32Array.from(idx) : null
  }, [rows, debounced, sort])

  const visibleCount = order ? order.length : rowCount
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const end = Math.min(visibleCount, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN)

  // Lazy page loading
  useEffect(() => {
    if (!lazy || !table.fetch) return
    const first = Math.floor(start / PAGE)
    const last = Math.floor(Math.max(start, end - 1) / PAGE)
    for (let p = first; p <= last; p++) {
      if (pages.has(p) || pending.current.has(p)) continue
      pending.current.add(p)
      const s = p * PAGE
      table.fetch(s, Math.min(rowCount, s + PAGE)).then((data) => {
        pending.current.delete(p)
        setPages((prev) => {
          const next = new Map(prev)
          next.set(p, data)
          // keep memory bounded
          if (next.size > 40) next.delete(next.keys().next().value!)
          return next
        })
      }).catch(() => pending.current.delete(p))
    }
  }, [lazy, table, start, end, pages, rowCount])

  const getRow = useCallback((i: number): { index: number; row: Row | undefined } => {
    if (rows) {
      const index = order ? order[i] : i
      return { index, row: rows[index] }
    }
    const page = pages.get(Math.floor(i / PAGE))
    return { index: i, row: page?.[i % PAGE] }
  }, [rows, order, pages])

  const idxWidth = Math.max(56, String(rowCount).length * 8 + 26)
  const totalWidth = idxWidth + widths.reduce((a, b) => a + b, 0)

  const toggleSort = (col: number) => {
    if (lazy) return
    setSort((s) => (!s || s.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null))
  }

  const startResize = (e: React.PointerEvent, col: number) => {
    e.preventDefault()
    e.stopPropagation()
    const x0 = e.clientX
    const w0 = widths[col]
    setResizing(col)
    const move = (ev: PointerEvent) => {
      const w = Math.max(60, Math.min(1200, w0 + ev.clientX - x0))
      setWidths((ws) => ws.map((v, i) => (i === col ? w : v)))
    }
    const up = () => {
      setResizing(null)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const getExportRows = async (scope: ExportScope): Promise<Row[]> => {
    if (rows) {
      if (scope === 'all' || !order) return rows
      return Array.from(order, (i) => rows[i])
    }
    if (!table.fetch) return []
    if (rowCount > EXPORT_FETCH_LIMIT) throw new UserFacingError('export.err.tooMany', { n: rowCount, max: EXPORT_FETCH_LIMIT })
    return table.fetch(0, rowCount)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (selected === null) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    // find current visual position
    let pos = selected
    if (order) pos = order.indexOf(selected)
    pos = Math.max(0, Math.min(visibleCount - 1, pos + (e.key === 'ArrowDown' ? 1 : -1)))
    const { index, row } = getRow(pos)
    onSelect(index, row ?? null)
    const el = scrollRef.current
    if (el) {
      const top = pos * ROW_H
      if (top < el.scrollTop) el.scrollTop = top
      else if (top + ROW_H * 2 > el.scrollTop + el.clientHeight - 52) el.scrollTop = top + ROW_H * 2 - el.clientHeight + 52
    }
  }

  const items = []
  for (let i = start; i < end; i++) {
    const { index, row } = getRow(i)
    items.push(
      <div
        key={i}
        className={`g-row${i % 2 ? ' odd' : ''}${selected === index ? ' selected' : ''}`}
        style={{ top: i * ROW_H, width: totalWidth }}
        onClick={() => onSelect(selected === index ? null : index, row ?? null)}
      >
        <div className="idx-col" style={{ width: idxWidth }}>{index + 1}</div>
        {columns.map((c, ci) => <Cell key={ci} v={row ? row[ci] : undefined} field={c} width={widths[ci]} />)}
      </div>,
    )
  }

  return (
    <div className="pane">
      <div className="toolbar">
        <label className="search">
          <IconSearch />
          <span className="sr-only">{t('grid.search')}</span>
          <input
            placeholder={t(lazy ? 'grid.searchLazy' : 'grid.searchPlaceholder')}
            value={query}
            disabled={lazy}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && <button className="btn ghost icon sm" onClick={() => setQuery('')} aria-label={t('grid.clearSearch')}><IconX size={14} /></button>}
        </label>
        {sort && (
          <button className="btn sm" onClick={() => setSort(null)}>
            {t('grid.sortedBy')} <b>{fieldLabel(columns[sort.col])}</b> {sort.dir === 1 ? '↑' : '↓'} <IconX size={13} />
          </button>
        )}
        <span className="spacer" />
        <span className="rowcount">
          {order && debounced ? t('grid.filtered', { n: order.length }) : ''}{t('grid.rowsCols', { rows: rowCount, cols: columns.length })}
          {table.truncated ? (table.truncated.total ? t('grid.firstOf', { n: table.truncated.shown, total: table.truncated.total }) : t('grid.first', { n: table.truncated.shown })) : ''}
        </span>
        {lazy && onLoadAll && (
          <button className="btn sm" onClick={onLoadAll} disabled={loadingAll}>{t(loadingAll ? 'grid.loading' : 'grid.loadAll')}</button>
        )}
        <button className="btn sm" onClick={() => setExporting(true)} title={t('grid.exportTitle')}><IconDownload size={14} /> {t('export.button')}</button>
      </div>
      <div className="grid-wrap">
        <div
          className="grid-scroll"
          ref={scrollRef}
          tabIndex={0}
          onKeyDown={onKey}
          onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
          role="grid"
          aria-rowcount={visibleCount}
          aria-colcount={columns.length}
        >
          <div className="grid-header" style={{ width: totalWidth }}>
            <div className="idx-col" style={{ width: idxWidth }}>#</div>
            {columns.map((c, i) => (
              <div
                key={i}
                className={`gh-cell${c.kind === 'number' ? ' num' : ''}`}
                style={{ width: widths[i] }}
                onClick={() => toggleSort(i)}
                title={`${fieldLabel(c)}: ${c.type}${lazy ? '' : ' — ' + t('grid.sortHint')}`}
                role="columnheader"
                aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
              >
                <div className="gh-name">
                  {c.kind !== 'number' && <KindIcon kind={c.kind} />}
                  <span>{fieldLabel(c)}</span>
                  {sort?.col === i && <span className="gh-sort">{sort.dir === 1 ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}</span>}
                  {c.kind === 'number' && <KindIcon kind={c.kind} />}
                </div>
                <div className="gh-type">{c.type}</div>
                <div className={`resizer${resizing === i ? ' active' : ''}`} onPointerDown={(e) => startResize(e, i)} onClick={(e) => e.stopPropagation()} />
              </div>
            ))}
          </div>
          <div style={{ height: visibleCount * ROW_H, position: 'relative', width: totalWidth }}>
            {items}
          </div>
          {visibleCount === 0 && <div className="empty" style={{ height: 200 }}>{t(debounced ? 'grid.noMatch' : 'grid.empty')}</div>}
        </div>
      </div>
      {exporting && (
        <ExportDialog
          table={table}
          baseName={exportName ?? (tableName(table) || 'data')}
          viewCount={order ? order.length : null}
          getRows={getExportRows}
          onClose={() => setExporting(false)}
        />
      )}
    </div>
  )
}
