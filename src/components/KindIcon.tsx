import type { Kind } from '../core/types'

const LABEL: Record<Kind, string> = { number: '#', string: 'Aa', boolean: '✓', temporal: '◷', binary: '01', nested: '{}', other: '?' }

export function KindIcon({ kind }: { kind: Kind }) {
  const color = `var(--k-${kind})`
  return (
    <span
      className="kind-icon"
      title={kind}
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      {LABEL[kind]}
    </span>
  )
}
