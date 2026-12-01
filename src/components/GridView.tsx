import { useEffect, useMemo, useRef, useState } from 'react'
import { formatCell, formatFloat } from '../core/format'
import type { GridVariable } from '../core/types'
import { JsonTree } from './JsonTree'
import { t } from '../i18n'

// Viridis colormap control points
const VIRIDIS = [
  [68, 1, 84], [72, 35, 116], [64, 67, 135], [52, 94, 141], [41, 120, 142], [32, 144, 140],
  [34, 167, 132], [68, 190, 112], [121, 209, 81], [189, 222, 38], [253, 231, 37],
]
function colormap(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (VIRIDIS.length - 1)
  const i = Math.min(VIRIDIS.length - 2, Math.floor(x))
  const f = x - i
  const a = VIRIDIS[i]
  const b = VIRIDIS[i + 1]
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
}
const RAMP = `linear-gradient(90deg, ${VIRIDIS.map((c) => `rgb(${c.join(',')})`).join(', ')})`

function coordLabel(v: GridVariable, dim: number, i: number): string {
  const c = v.coords[dim]
  if (c && i < c.length) {
    const x = c[i]
    return typeof x === 'number' ? formatFloat(Number(x.toPrecision(7))) : formatCell(x)
  }
  return String(i)
}

function LineChart({ data, v }: { data: ArrayLike<number>; v: GridVariable }) {
  const n = data.length
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < n; i++) { const x = data[i]; if (Number.isFinite(x)) { if (x < lo) lo = x; if (x > hi) hi = x } }
  if (!Number.isFinite(lo)) return <p className="muted">{t('nc.noValues')}</p>
  const span = hi - lo || 1
  const step = Math.max(1, Math.floor(n / 2000))
  let d = ''
  let first = true
  for (let i = 0; i < n; i += step) {
    const x = Number(data[i])
    if (!Number.isFinite(x)) { first = true; continue }
    const px = 50 + ((n === 1 ? 0.5 : i / (n - 1)) * 840)
    const py = 230 - ((x - lo) / span) * 210
    d += `${first ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`
    first = false
  }
  return (
    <svg className="chart" viewBox="0 0 900 260" preserveAspectRatio="none" role="img" aria-label={t('nc.chart', { name: v.name })}>
      <line className="axis" x1="50" y1="230" x2="890" y2="230" />
      <line className="axis" x1="50" y1="20" x2="50" y2="230" />
      <path className="line" d={d} />
      <text x="44" y="24" textAnchor="end">{formatFloat(Number(hi.toPrecision(5)))}</text>
      <text x="44" y="232" textAnchor="end">{formatFloat(Number(lo.toPrecision(5)))}</text>
      <text x="50" y="250">{coordLabel(v, 0, 0)}</text>
      <text x="890" y="250" textAnchor="end">{coordLabel(v, 0, n - 1)}</text>
    </svg>
  )
}

function Heatmap({ v, data }: { v: GridVariable; data: ArrayLike<number> }) {
  const nd = v.shape.length
  const [idx, setIdx] = useState<number[]>(() => v.shape.slice(0, -2).map(() => 0))
  const [readout, setReadout] = useState('')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => setIdx(v.shape.slice(0, -2).map(() => 0)), [v])
  const rowsN = v.shape[nd - 2]
  const colsN = v.shape[nd - 1]
  // flip so north is up when the y axis looks like latitude and is increasing
  const yc = v.coords[nd - 2]
  const flip = !!yc && yc.length > 1 && Number(yc[0]) < Number(yc[yc.length - 1]) && /lat|^y$|north/i.test(v.dims[nd - 2])

  const { slice, lo, hi } = useMemo(() => {
    let offset = 0
    let stride = rowsN * colsN
    for (let k = nd - 3; k >= 0; k--) { offset += (idx[k] ?? 0) * stride; stride *= v.shape[k] }
    const s = new Float64Array(rowsN * colsN)
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < s.length; i++) {
      const x = Number(data[offset + i])
      s[i] = x
      if (Number.isFinite(x)) { if (x < lo) lo = x; if (x > hi) hi = x }
    }
    return { slice: s, lo, hi }
  }, [data, idx, rowsN, colsN, nd, v.shape])

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    c.width = colsN
    c.height = rowsN
    const ctx = c.getContext('2d')
    if (!ctx) return
    const img = ctx.createImageData(colsN, rowsN)
    const span = hi - lo || 1
    for (let r = 0; r < rowsN; r++) {
      const srcRow = flip ? rowsN - 1 - r : r
      for (let col = 0; col < colsN; col++) {
        const x = slice[srcRow * colsN + col]
        const o = (r * colsN + col) * 4
        if (!Number.isFinite(x)) { img.data[o + 3] = 0; continue }
        const [R, G, B] = colormap((x - lo) / span)
        img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = 255
      }
    }
    ctx.putImageData(img, 0, 0)
  }, [slice, lo, hi, rowsN, colsN, flip])

  const scale = Math.max(1, Math.min(24, Math.floor(820 / colsN), Math.floor(520 / rowsN)))
  const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const col = Math.floor(((e.clientX - r.left) / r.width) * colsN)
    let row = Math.floor(((e.clientY - r.top) / r.height) * rowsN)
    if (col < 0 || row < 0 || col >= colsN || row >= rowsN) return
    if (flip) row = rowsN - 1 - row
    const val = slice[row * colsN + col]
    setReadout(`${v.dims[nd - 2]} = ${coordLabel(v, nd - 2, row)} · ${v.dims[nd - 1]} = ${coordLabel(v, nd - 1, col)} → ${Number.isFinite(val) ? formatFloat(val) : t('nc.noData')}${v.attrs.units ? ' ' + v.attrs.units : ''}`)
  }

  return (
    <>
      {nd > 2 && (
        <div className="nc-controls">
          {v.shape.slice(0, -2).map((n, k) => (
            <label className="slider" key={k}>
              <b>{v.dims[k]}</b>
              <input type="range" min={0} max={n - 1} value={idx[k] ?? 0} onChange={(e) => setIdx((s) => s.map((x, j) => (j === k ? Number(e.target.value) : x)))} />
              <span className="mono">{coordLabel(v, k, idx[k] ?? 0)} <span className="muted">({(idx[k] ?? 0) + 1}/{n})</span></span>
            </label>
          ))}
        </div>
      )}
      <div className="heat-wrap">
        <canvas ref={canvasRef} className="heat" style={{ width: colsN * scale, height: rowsN * scale }} onMouseMove={onMove} onMouseLeave={() => setReadout('')} />
      </div>
      <div className="colorbar">
        <span>{Number.isFinite(lo) ? formatFloat(Number(lo.toPrecision(5))) : '—'}</span>
        <div className="ramp" style={{ background: RAMP }} />
        <span>{Number.isFinite(hi) ? formatFloat(Number(hi.toPrecision(5))) : '—'}</span>
        {v.attrs.units ? <span className="muted">{String(v.attrs.units)}</span> : null}
      </div>
      <div className="readout">{readout || `${v.dims[nd - 2]} × ${v.dims[nd - 1]} — ${t('nc.hover')}`}</div>
    </>
  )
}

export function GridView({ grids }: { grids: GridVariable[] }) {
  const numeric = grids.filter((g) => !/string|compound|reference|char|vlen|opaque/.test(g.dtype))
  const initial = useMemo(() => {
    const best = [...numeric].sort((a, b) => b.shape.length - a.shape.length)[0]
    return best ? numeric.indexOf(best) : 0
  }, [numeric])
  const [sel, setSel] = useState(initial)
  const v = numeric[sel]
  const [data, setData] = useState<ArrayLike<number> | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!v) return
    let alive = true
    setData(null)
    setErr(null)
    v.read().then((d) => { if (alive) setData(d as ArrayLike<number>) }).catch((e) => alive && setErr(String(e?.message ?? e)))
    return () => { alive = false }
  }, [v])

  if (!numeric.length) return <div className="empty">{t('nc.noNumeric')}</div>
  const total = v.shape.reduce((a, b) => a * b, 1)
  return (
    <div className="nc">
      <nav className="nc-list" aria-label={t('nc.variables')}>
        {numeric.map((g, i) => (
          <button key={g.path} className="nc-item" aria-pressed={i === sel} onClick={() => setSel(i)}>
            <b>{g.path}</b>
            <small>{g.dtype} [{g.shape.join('×') || '—'}]</small>
          </button>
        ))}
      </nav>
      <div className="nc-main">
        <div className="nc-head">
          <h2>{String(v.attrs.long_name ?? v.name)}</h2>
          <p className="mono">{v.path}({v.dims.join(', ')}) · {v.dtype} · {t('nc.values', { n: total })}{v.attrs.units ? ` · ${v.attrs.units}` : ''}</p>
        </div>
        {err && <div className="error-card"><p>{err}</p></div>}
        {!data && !err && <div className="spinner" />}
        {data && v.shape.length >= 2 && <Heatmap v={v} data={data} />}
        {data && v.shape.length === 1 && <LineChart v={v} data={data} />}
        {data && v.shape.length === 0 && <div className="meta-tile" style={{ display: 'inline-block' }}><small>{t('nc.value')}</small><b>{formatCell(data[0])}</b></div>}
        <h3 className="section-title" style={{ marginTop: 24 }}>{t('nc.attributes')}</h3>
        <div className="meta-block"><JsonTree value={v.attrs} defaultDepth={1} /></div>
      </div>
    </div>
  )
}
