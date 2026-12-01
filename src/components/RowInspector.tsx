import { useEffect } from 'react'
import type { Field, Row } from '../core/types'
import { IconX } from './Icons'
import { JsonTree, Leaf } from './JsonTree'

export function RowInspector({ index, row, columns, onClose }: { index: number; row: Row; columns: Field[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <aside className="drawer" aria-label="Detalhes da linha">
      <div className="drawer-head">
        <h3>Linha {index + 1}</h3>
        <button className="btn ghost icon sm" onClick={onClose} aria-label="Fechar"><IconX size={15} /></button>
      </div>
      <div className="drawer-body">
        {columns.map((c, i) => {
          const v = row[i]
          const nested = typeof v === 'object' && v !== null && !(v instanceof Date) && !(v instanceof Uint8Array)
          return (
            <div className="kv" key={i}>
              <div className="kv-key">{c.name}<small>{c.type}</small></div>
              <div className="kv-val">{nested ? <JsonTree value={v} defaultDepth={2} /> : <Leaf value={v} />}</div>
            </div>
          )
        })}
      </div>
    </aside>
  )
}
