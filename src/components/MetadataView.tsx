import { formatBytes, formatCell, formatCount } from '../core/format'
import type { Dataset } from '../core/types'
import { JsonTree } from './JsonTree'

const isScalar = (v: unknown) => v === null || ['string', 'number', 'bigint', 'boolean'].includes(typeof v) || v instanceof Date

function isFlatRecordArray(v: unknown): v is Record<string, unknown>[] {
  return Array.isArray(v) && v.length > 0 && v.length <= 5000 &&
    v.every((x) => typeof x === 'object' && x !== null && !Array.isArray(x) && Object.values(x).every(isScalar))
}

function MiniTable({ rows }: { rows: Record<string, unknown>[] }) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))]
  return (
    <div style={{ maxHeight: 420, overflow: 'auto' }}>
      <table className="mini-table">
        <thead><tr>{keys.map((k) => <th key={k}>{k}</th>)}</tr></thead>
        <tbody>
          {rows.slice(0, 1000).map((r, i) => (
            <tr key={i}>{keys.map((k) => <td key={k} title={formatCell(r[k], 1000)}>{r[k] === undefined ? '' : formatCell(r[k], 120)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function MetadataView({ ds }: { ds: Dataset }) {
  const meta = ds.metadata ?? {}
  const tiles: [string, string][] = [
    ['Arquivo', ds.fileName],
    ['Formato', ds.formatLabel],
    ['Tamanho', `${formatBytes(ds.fileSize)} (${formatCount(ds.fileSize)} bytes)`],
  ]
  const blocks: [string, unknown][] = []
  for (const [k, v] of Object.entries(meta)) {
    if (isScalar(v)) tiles.push([k, typeof v === 'number' ? formatCount(v) : formatCell(v, 400)])
    else if (Array.isArray(v) && v.every(isScalar) && v.length <= 12) tiles.push([k, v.map((x) => formatCell(x)).join(', ') || '—'])
    else blocks.push([k, v])
  }
  return (
    <div className="scroll-pane">
      <h3 className="section-title">Resumo</h3>
      <div className="meta-grid">
        {tiles.map(([k, v]) => <div className="meta-tile" key={k}><small>{k}</small><b>{v}</b></div>)}
      </div>
      {blocks.map(([k, v]) => {
        const empty = typeof v === 'object' && v !== null && Object.keys(v).length === 0
        return (
          <div className="meta-block" key={k}>
            <h4>{k}</h4>
            {empty ? <span className="muted">—</span>
              : isFlatRecordArray(v) ? <MiniTable rows={v} />
              : <JsonTree value={v} defaultDepth={2} />}
          </div>
        )
      })}
    </div>
  )
}
