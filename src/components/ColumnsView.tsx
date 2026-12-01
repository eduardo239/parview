import { useMemo } from 'react'
import { computeStats, STATS_SAMPLE, type ColumnStats } from '../core/stats'
import { formatCell, formatCount, formatFloat } from '../core/format'
import type { DataTable, Field } from '../core/types'
import { fieldLabel } from '../core/labels'
import { t } from '../i18n'
import { KindIcon } from './KindIcon'

function Hist({ s }: { s: NonNullable<ColumnStats['hist']> }) {
  const max = Math.max(...s.bins, 1)
  const w = 100 / s.bins.length
  return (
    <>
      <svg className="hist" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={t('col.histogram')}>
        {s.bins.map((b, i) => {
          const h = (b / max) * 38
          return (
            <rect key={i} x={i * w + 0.4} y={40 - h} width={w - 0.8} height={Math.max(h, b ? 0.8 : 0)} rx="0.6">
              <title>{`${formatFloat(s.lo + ((s.hi - s.lo) * i) / s.bins.length)} – ${formatFloat(s.lo + ((s.hi - s.lo) * (i + 1)) / s.bins.length)}: ${b}`}</title>
            </rect>
          )
        })}
      </svg>
      <div className="hist-axis"><span>{formatFloat(s.lo)}</span><span>{formatFloat(s.hi)}</span></div>
    </>
  )
}

function ColumnCard({ field, stats }: { field: Field; stats: ColumnStats }) {
  const filled = stats.count - stats.nulls
  const pct = stats.count ? (filled / stats.count) * 100 : 0
  const metrics: [string, string][] = [
    [t('col.valid'), `${pct.toFixed(pct === 100 || pct === 0 ? 0 : 1)}%`],
    [t('col.nulls'), formatCount(stats.nulls)],
    [t('col.distinct'), field.kind === 'nested' || field.kind === 'binary' ? '—' : `${formatCount(stats.distinct)}${stats.distinctCapped ? '+' : ''}`],
  ]
  if (stats.mean !== undefined) {
    metrics.push([t('col.min'), formatCell(stats.min)], [t('col.mean'), formatFloat(Number(stats.mean.toPrecision(6)))], [t('col.max'), formatCell(stats.max)])
  } else if (stats.min instanceof Date) {
    metrics.push([t('col.from'), formatCell(stats.min)], ['', ''], [t('col.to'), formatCell(stats.max)])
  } else if (stats.maxLen !== undefined) {
    metrics.push([t('col.minLen'), String(stats.minLen)], ['', ''], [t('col.maxLen'), String(stats.maxLen)])
  } else if (stats.trues !== undefined) {
    metrics.push(['true', formatCount(stats.trues)], ['', ''], ['false', formatCount(filled - stats.trues)])
  }
  const topMax = stats.top[0]?.n ?? 1
  const showTop = stats.top.length > 0 && !stats.hist && stats.distinct > 0
  return (
    <div className="card">
      <div className="card-head">
        <KindIcon kind={field.kind} />
        <h3 title={fieldLabel(field)}>{fieldLabel(field)}</h3>
        <span className="type-pill" title={field.type}>{field.type}</span>
      </div>
      <div className="card-body">
        <div className="nullbar" title={t('col.filled', { pct: pct.toFixed(1) })}><div style={{ width: `${pct}%` }} /></div>
        <div className="metric-row">
          {metrics.map(([k, v], i) => (k ? <div className="metric" key={i}><small>{k}</small><b title={v}>{v}</b></div> : <div key={i} />))}
        </div>
        {stats.hist && <Hist s={stats.hist} />}
        {showTop && (
          <div className="topvals">
            {stats.top.map((top) => (
              <div className="topval" key={top.value}>
                <div className="bar" style={{ width: `${(top.n / topMax) * 100}%` }} />
                <span title={top.value}>{top.value === '' ? <i className="muted">{t('col.emptyValue')}</i> : top.value}</span>
                <span className="n">{formatCount(top.n)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function ColumnsView({ table }: { table: DataTable }) {
  const rows = table.rows
  const stats = useMemo(() => (rows ? table.columns.map((c, i) => computeStats(rows, i, c.kind)) : null), [rows, table.columns])
  if (!rows || !stats) {
    return <div className="empty">{t('col.needAll')}</div>
  }
  return (
    <div className="scroll-pane">
      {rows.length > STATS_SAMPLE && <p className="muted" style={{ marginTop: 0 }}>{t('col.sample', { n: STATS_SAMPLE })}</p>}
      <div className="cards">
        {table.columns.map((c, i) => <ColumnCard key={i} field={c} stats={stats[i]} />)}
      </div>
    </div>
  )
}
