import { useEffect, useMemo, useState } from 'react'
import { formatBytes, formatCount } from '../core/format'
import type { Dataset, Row } from '../core/types'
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

  const tabs = useMemo(() => {
    const t: { id: TabId; label: string; icon: React.ReactNode; count?: number }[] = []
    if (ds.geojson) t.push({ id: 'map', label: 'Mapa', icon: <IconMap /> })
    if (ds.grids?.length) t.push({ id: 'grid', label: 'Grade', icon: <IconGrid /> })
    if (ds.tables.length) t.push({ id: 'data', label: ds.grids ? 'Variáveis' : 'Dados', icon: <IconTable /> })
    if (ds.tables.length && !ds.grids) t.push({ id: 'columns', label: 'Colunas', icon: <IconColumns />, count: table?.columns.length })
    if (ds.tables.length && !ds.grids) t.push({ id: 'schema', label: 'Esquema', icon: <IconSchema /> })
    if (ds.json !== undefined) t.push({ id: 'json', label: 'JSON', icon: <IconBraces /> })
    t.push({ id: 'meta', label: 'Metadados', icon: <IconInfo /> })
    return t
  }, [ds, table])
  const [tab, setTab] = useState<TabId>(tabs[0].id)
  useEffect(() => { setTab(tabs[0].id); setTableIdx(0); setSelected(null) }, [dataset]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadAll = async () => {
    if (!table?.fetch) return
    setLoadingAll(true)
    try {
      const rows = await table.fetch(0, table.rowCount)
      const tables = ds.tables.map((t, i) => (i === tableIdx ? { ...t, rows, fetch: undefined } : t))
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
          {table && <span><b>{formatCount(table.truncated?.total ?? table.rowCount)}</b> {ds.grids ? 'variáveis' : 'linhas'}</span>}
          {table && !ds.grids && <span><b>{cols}</b> colunas</span>}
          <span><b>{formatBytes(ds.fileSize)}</b></span>
        </div>
        <button className="btn sm" onClick={onOpen}>Abrir outro</button>
        {themeToggle}
        <button className="btn ghost icon" onClick={onClose} aria-label="Fechar arquivo" title="Fechar"><IconX /></button>
      </header>
      <nav className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
            {t.icon}{t.label}{t.count !== undefined && <span className="count">{t.count}</span>}
          </button>
        ))}
      </nav>
      {ds.notes?.map((n, i) => (
        <div className="notice" key={i}><IconAlert size={16} /><span>{n}</span></div>
      ))}
      {table?.truncated && tab === 'data' && (
        <div className="notice"><IconAlert size={16} /><span>Exibindo as primeiras {formatCount(table.truncated.shown)} linhas{table.truncated.total ? ` de ${formatCount(table.truncated.total)}` : ''} para manter o navegador responsivo.</span></div>
      )}
      {ds.tables.length > 1 && (tab === 'data' || tab === 'columns' || tab === 'schema') && (
        <div className="toolbar" style={{ paddingBottom: 0, borderBottom: 0 }}>
          <div className="segmented" role="group" aria-label="Tabelas">
            {ds.tables.map((t, i) => (
              <button key={i} aria-pressed={i === tableIdx} onClick={() => { setTableIdx(i); setSelected(null) }}>
                {t.name} <span className="muted">{formatCount(t.rowCount)}</span>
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
