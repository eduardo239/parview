import { useEffect, useMemo, useRef, useState } from 'react'
import { formatCell } from '../core/format'
import type { GeoJSONLike, Geometry } from '../core/types'
import { IconFit, IconMinus, IconPlus } from './Icons'
import { JsonTree } from './JsonTree'
import { t } from '../i18n'

/*
 * Self-contained SVG map (Web Mercator). No tile servers are contacted,
 * so the viewer keeps working offline and never leaks data to third parties.
 */

const W = 1000
const H = 1000
const MAX_LAT = 85.05112878

function project(lon: number, lat: number): [number, number] {
  const l = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat))
  const x = ((lon + 180) / 360) * W
  const y = (H / 2) - (W / (2 * Math.PI)) * Math.log(Math.tan(Math.PI / 4 + (l * Math.PI) / 360))
  return [x, y]
}

type Pos = number[]
interface Shape { kind: 'point' | 'line' | 'poly'; d: string; pts: [number, number][]; idx: number; gtype: string }

function ringPath(ring: Pos[]): string {
  let s = ''
  ring.forEach((p, i) => {
    const [x, y] = project(p[0], p[1])
    s += `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`
  })
  return s
}

function shapesOf(g: Geometry | null | undefined, idx: number, out: Shape[]) {
  if (!g) return
  const c = g.coordinates as unknown
  const push = (kind: Shape['kind'], d: string, pts: [number, number][]) => out.push({ kind, d, pts, idx, gtype: g.type })
  switch (g.type) {
    case 'Point': { const p = project((c as Pos)[0], (c as Pos)[1]); push('point', '', [p]); break }
    case 'MultiPoint': for (const q of c as Pos[]) push('point', '', [project(q[0], q[1])]); break
    case 'LineString': push('line', ringPath(c as Pos[]), (c as Pos[]).map((q) => project(q[0], q[1]))); break
    case 'MultiLineString': for (const l of c as Pos[][]) push('line', ringPath(l), l.map((q) => project(q[0], q[1]))); break
    case 'Polygon': push('poly', (c as Pos[][]).map((r) => ringPath(r) + 'Z').join(''), (c as Pos[][])[0]?.map((q) => project(q[0], q[1])) ?? []); break
    case 'MultiPolygon':
      for (const poly of c as Pos[][][]) push('poly', poly.map((r) => ringPath(r) + 'Z').join(''), poly[0]?.map((q) => project(q[0], q[1])) ?? [])
      break
    case 'GeometryCollection': for (const sub of g.geometries ?? []) shapesOf(sub, idx, out); break
  }
}

const COLORS: Record<string, string> = { point: '#5b4cdb', line: '#e0663a', poly: '#1f9e74' }

function graticule(): string {
  let d = ''
  for (let lon = -180; lon <= 180; lon += 30) d += ringPath([[lon, -80], [lon, 80]])
  for (let lat = -60; lat <= 60; lat += 30) d += ringPath([[-180, lat], [180, lat]])
  return d
}

export function GeoMap({ geo }: { geo: GeoJSONLike }) {
  const features = geo.features ?? []
  const shapes = useMemo(() => {
    const out: Shape[] = []
    features.forEach((f, i) => shapesOf(f?.geometry, i, out))
    return out
  }, [features])

  const bounds = useMemo(() => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const s of shapes) for (const [x, y] of s.pts) {
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y
    }
    if (!Number.isFinite(x0)) return { x: 0, y: 0, w: W, h: H }
    const pad = Math.max(x1 - x0, y1 - y0) * 0.08 + 2
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 }
  }, [shapes])

  const svgRef = useRef<SVGSVGElement>(null)
  const [view, setView] = useState(bounds)
  const [hover, setHover] = useState<{ idx: number; x: number; y: number } | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  useEffect(() => setView(bounds), [bounds])

  // keep aspect ratio consistent with element size
  const [size, setSize] = useState({ w: 800, h: 600 })
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 800, h: el.clientHeight || 600 }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const vb = useMemo(() => {
    const ar = size.w / size.h
    let { x, y, w, h } = view
    if (w / h > ar) { const nh = w / ar; y -= (nh - h) / 2; h = nh } else { const nw = h * ar; x -= (nw - w) / 2; w = nw }
    return { x, y, w, h }
  }, [view, size])
  const scale = vb.w / size.w // world units per pixel

  const zoom = (factor: number, cx?: number, cy?: number) => {
    setView((v) => {
      const px = cx ?? v.x + v.w / 2
      const py = cy ?? v.y + v.h / 2
      const w = Math.max(0.01, Math.min(W * 4, v.w * factor))
      const h = Math.max(0.01, Math.min(H * 4, v.h * factor))
      return { x: px - ((px - v.x) * w) / v.w, y: py - ((py - v.y) * h) / v.h, w, h }
    })
  }

  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const cx = vb.x + ((e.clientX - r.left) / r.width) * vb.w
      const cy = vb.y + ((e.clientY - r.top) / r.height) * vb.h
      zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15, cx, cy)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [vb])

  const drag = useRef<{ x: number; y: number; v: typeof view; moved: boolean } | null>(null)
  const onDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, v: view, moved: false }
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (d) {
      const dx = (e.clientX - d.x) * scale
      const dy = (e.clientY - d.y) * scale
      if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) { d.moved = true; setDragging(true) }
      setView({ ...d.v, x: d.v.x - dx, y: d.v.y - dy })
    }
  }
  const onUp = () => { drag.current = null; setDragging(false) }

  const hoverFeature = hover !== null ? features[hover.idx] : null
  const label = (i: number) => {
    const p = features[i]?.properties ?? {}
    const k = ['name', 'nome', 'NAME', 'title', 'label', 'id'].find((x) => p[x] !== undefined)
    return k ? formatCell(p[k]) : t('map.feature', { n: i })
  }
  const legend = ['point', 'line', 'poly'].filter((k) => shapes.some((s) => s.kind === k))

  return (
    <div className="content">
      <div className="map-wrap">
        <svg
          ref={svgRef}
          className={`map-svg${dragging ? ' dragging' : ''}`}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={t('map.aria')}
        >
          <rect className="frame" x={0} y={0} width={W} height={H} />
          <path className="grat" d={graticule()} />
          {shapes.map((s, i) => {
            const color = COLORS[s.kind]
            const cls = `feat ${s.kind}${hover?.idx === s.idx ? ' hover' : ''}${sel === s.idx ? ' sel' : ''}`
            const events = {
              onPointerEnter: (e: React.PointerEvent) => setHover({ idx: s.idx, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY }),
              onPointerMove: (e: React.PointerEvent) => setHover({ idx: s.idx, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY }),
              onPointerLeave: () => setHover(null),
              onClick: () => { if (!drag.current?.moved) setSel(sel === s.idx ? null : s.idx) },
            }
            if (s.kind === 'point') {
              const [x, y] = s.pts[0]
              const r = (sel === s.idx || hover?.idx === s.idx ? 7 : 5) * scale
              return <circle key={i} className={cls} cx={x} cy={y} r={r} fill={color} stroke="var(--bg-elev)" strokeWidth={1.5} {...events} />
            }
            return <path key={i} className={cls} d={s.d} stroke={color} fill={s.kind === 'poly' ? color : 'none'} fillRule="evenodd" {...events} />
          })}
        </svg>
        {hover && hoverFeature && (
          <div className="tooltip" style={{ left: Math.min(hover.x + 14, size.w - 290), top: hover.y + 14 }}>
            <b>{label(hover.idx)}</b>
            <span className="mono">{hoverFeature.geometry?.type}</span>
          </div>
        )}
        <div className="map-controls">
          <button className="btn icon" onClick={() => zoom(1 / 1.5)} aria-label={t('map.zoomIn')} title={t('map.zoomIn')}><IconPlus /></button>
          <button className="btn icon" onClick={() => zoom(1.5)} aria-label={t('map.zoomOut')} title={t('map.zoomOut')}><IconMinus /></button>
          <button className="btn icon" onClick={() => setView(bounds)} aria-label={t('map.fit')} title={t('map.fit')}><IconFit /></button>
        </div>
        <div className="map-legend">
          <span>{t('map.features', { n: features.length })}</span>
          {legend.map((k) => <span key={k}><i style={{ background: COLORS[k] }} />{t(k === 'point' ? 'map.points' : k === 'line' ? 'map.lines' : 'map.polygons')}</span>)}
          <span className="muted">{t('map.noBasemap')}</span>
        </div>
      </div>
      {sel !== null && features[sel] && (
        <aside className="drawer" aria-label={t('map.featureAria')}>
          <div className="drawer-head">
            <h3>{label(sel)}</h3>
            <button className="btn ghost icon sm" onClick={() => setSel(null)} aria-label={t('close')}>✕</button>
          </div>
          <div className="drawer-body" style={{ padding: '10px 16px' }}>
            <h4 className="section-title">{t('map.properties')}</h4>
            <JsonTree value={features[sel].properties ?? {}} defaultDepth={2} />
            <h4 className="section-title" style={{ marginTop: 18 }}>{t('map.geometry')}</h4>
            <JsonTree value={features[sel].geometry} defaultDepth={1} />
          </div>
        </aside>
      )}
    </div>
  )
}
