import { useEffect, useMemo, useState } from 'react'
import { formatBytes, formatCount } from '../core/format'
import type { Dataset, Row } from '../core/types'
import { tableName } from '../core/labels'
import { t, tr, useLocale } from '../i18n'
import { ColumnsView } from './ColumnsView'
import { DataGrid } from './DataGrid'
import { GeoMap } from './GeoMap'
import { GridView } from './GridView'
import { IconAlert, IconBraces, IconColumns, IconFile, IconGrid, IconInfo, IconMap, IconSchema, IconTable, IconX } from './Icons'
import { JsonTree } from './JsonTree'
import { MetadataView } from './MetadataView'
import { RowInspector } from './RowInspector'
import { SchemaView } from './SchemaView'

type TabId = 'data' | 'columns' | 'schema' | 'meta' | 'json' | 'map' | 'grid'

interface Props {
  dataset: Dataset
  onClose: () => void
  onOpen: () => void
  themeToggle: React.ReactNode
}

export function Viewer({ dataset, onClose, onOpen, themeToggle }: Props) {
  const [ds, setDs] = useState(dataset)
  useEffect(() => setDs(dataset), [dataset])
  const [tableIdx, setTableIdx] = useState(0)
  const table = ds.tables[tableIdx]
  const [selected, setSelected] = useState<{ index: number; row: Row } | null>(null)
  const [loadingAll, setLoadingAll] = useState(false)
  const locale = useLocale()

  const tabs = useMemo(() => {
        const list: { id: TabId; label: string; icon: React.ReactNode; count?: number }[] = []
    if (ds.geojson) list.push({ id: 'map', label: t('tab.map'), icon: <IconMap /> })
    if (ds.grids?.length) list.push({ id: 'grid', label: t('tab.grid'), icon: <IconGrid /> })
    if (ds.tables.length) list.push({ id: 'data', label: t(ds.grids ? 'tab.variables' : 'tab.data'), icon: <IconTable /> })
    if (ds.tables.length && !ds.grids) list.push({ id: 'columns', label: t('tab.columns'), icon: <IconColumns />, count: table?.columns.length })
    if (ds.tables.length && !ds.grids) list.push({ id: 'schema', label: t('tab.schema'), icon: <IconSchema /> })
    if (ds.json !== undefined) list.push({ id: 'json', label: t('tab.json'), icon: <IconBraces /> })
    list.push({ id: 'meta', label: t('tab.meta'), icon: <IconInfo /> })
    return list
  }, [ds, table, locale])
  const [tab, setTab] = useState<TabId>(tabs[0].id)
  useEffect(() => { setTab(tabs[0].id); setTableIdx(0); setSelected(null) }, [dataset]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadAll = async () => {
    if (!table?.fetch) return
    setLoadingAll(true)
    try {
      const rows = await table.fetch(0, table.rowCount)
      const tables = ds.tables.map((tb, i) => (i === tableIdx ? { ...tb, rows, fetch: undefined } : tb))
      setDs({ ...ds, tables, notes: undefined })
    } finally {
      setLoadingAll(false)
    }
  }

  const cols = table?.columns.length ?? 0
  return (
    <div className="shell">
      <header className="topbar">
        <div className="file-title">
          <span className="brand-mark" aria-hidden><IconFile size={15} /></span>
          <h1 title={ds.fileName}>{ds.fileName}</h1>
          <span className="badge">{ds.formatLabel}</span>
        </div>
        <div className="stats">
          {table && <span><b>{formatCount(table.truncated?.total ?? table.rowCount)}</b> {t(ds.grids ? 'stats.vars' : 'stats.rows')}</span>}
          {table && !ds.grids && <span><b>{cols}</b> {t('stats.cols')}</span>}
          <span><b>{formatBytes(ds.fileSize)}</b></span>
        </div>
        <button className="btn sm" onClick={onOpen}>{t('viewer.openOther')}</button>
        {themeToggle}
        <button className="btn ghost icon" onClick={onClose} aria-label={t('viewer.closeFile')} title={t('close')}><IconX /></button>
      </header>
      <nav className="tabs" role="tablist">
        {tabs.map((tb) => (
          <button key={tb.id} role="tab" className="tab" aria-selected={tab === tb.id} onClick={() => setTab(tb.id)}>
            {tb.icon}{tb.label}{tb.count !== undefined && <span className="count">{tb.count}</span>}
          </button>
        ))}
      </nav>
      {ds.notes?.map((n, i) => (
        <div className="notice" key={i}><IconAlert size={16} /><span>{tr(n)}</span></div>
      ))}
      {table?.truncated && tab === 'data' && (
        <div className="notice"><IconAlert size={16} /><span>{table.truncated.total ? t('viewer.truncatedOf', { shown: table.truncated.shown, total: table.truncated.total }) : t('viewer.truncated', { shown: table.truncated.shown })}</span></div>
      )}
      {ds.tables.length > 1 && (tab === 'data' || tab === 'columns' || tab === 'schema') && (
        <div className="toolbar" style={{ paddingBottom: 0, borderBottom: 0 }}>
          <div className="segmented" role="group" aria-label={t('viewer.tables')}>
            {ds.tables.map((tb, i) => (
              <button key={i} aria-pressed={i === tableIdx} onClick={() => { setTableIdx(i); setSelected(null) }}>
                {tableName(tb)} <span className="muted">{formatCount(tb.rowCount)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="content">
        {tab === 'data' && table && (
          <>
            <DataGrid
              table={table}
              selected={selected?.index ?? null}
              onSelect={(index, row) => setSelected(index === null || !row ? null : { index, row })}
              onLoadAll={table.fetch && table.rowCount <= 2_000_000 ? loadAll : undefined}
              loadingAll={loadingAll}
              exportName={ds.tables.length > 1 ? `${ds.fileName.replace(/\.[^.]+$/, '')}-${tableName(table)}` : ds.fileName}
            />
            {selected && <RowInspector index={selected.index} row={selected.row} columns={table.columns} onClose={() => setSelected(null)} />}
          </>
        )}
        {tab === 'columns' && table && <ColumnsView table={table} />}
        {tab === 'schema' && <SchemaView fields={ds.schema ?? table?.columns ?? []} />}
        {tab === 'meta' && <MetadataView ds={ds} />}
        {tab === 'json' && <div className="scroll-pane"><div className="meta-block"><JsonTree value={ds.json} defaultDepth={2} /></div></div>}
        {tab === 'map' && ds.geojson && <GeoMap geo={ds.geojson} />}
        {tab === 'grid' && ds.grids && <GridView grids={ds.grids} />}
      </div>
    </div>
  )
}
