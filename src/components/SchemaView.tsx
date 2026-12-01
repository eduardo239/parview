import { useState } from 'react'
import type { Field } from '../core/types'
import { fieldLabel } from '../core/labels'
import { t } from '../i18n'
import { IconChevron } from './Icons'
import { KindIcon } from './KindIcon'

function SchemaNode({ f, depth }: { f: Field; depth: number }) {
  const [open, setOpen] = useState(depth < 2)
  const has = !!f.children?.length
  return (
    <>
      <div className="schema-row" style={{ paddingLeft: 12 + depth * 22 }}>
        {has ? (
          <button className={`jt-toggle${open ? ' open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t(open ? 'collapse' : 'expand')}>
            <IconChevron size={12} />
          </button>
        ) : <span className="jt-toggle" />}
        <div className="schema-name">
          <KindIcon kind={f.kind} />
          <span>{fieldLabel(f)}</span>
        </div>
        {f.meta && <span className="schema-meta">{Object.entries(f.meta).map(([k, v]) => `${k}: ${v}`).join(' · ')}</span>}
        <span className="schema-type" title={f.type}>{f.type}</span>
        <span className="schema-null">{f.nullable === false ? t('schema.required') : f.nullable ? t('schema.nullable') : ''}</span>
      </div>
      {has && open && f.children!.map((c, i) => <SchemaNode key={i} f={c} depth={depth + 1} />)}
    </>
  )
}

export function SchemaView({ fields }: { fields: Field[] }) {
  return (
    <div className="scroll-pane">
      <div className="schema card">
        {fields.map((f, i) => <SchemaNode key={i} f={f} depth={0} />)}
      </div>
    </div>
  )
}
