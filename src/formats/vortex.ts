import { UserFacingError, type Dataset } from '../core/types'
import { arrowField, decodeIpc, tableRows } from './arrow'

/**
 * Vortex support uses the official Vortex WASM build (vortex-data/vortex,
 * crate `vortex-web`), compiled in CI by scripts/build-vortex-wasm.sh and
 * served from `vendor/vortex/` on the same origin.
 */
interface VortexHandle {
  readonly row_count: bigint | number
  readonly dtype: string
  file_structure(): string
  layout_tree(): string
  preview_data(node: string, limit: number): Promise<Uint8Array>
  free?(): void
}
interface VortexModule {
  default: (opts?: { module_or_path?: string | URL }) => Promise<unknown>
  open_vortex_file(file: File): Promise<VortexHandle>
}

const PREVIEW_LIMIT = 200_000
let modPromise: Promise<VortexModule> | null = null

function loadModule(): Promise<VortexModule> {
  if (!modPromise) {
    const base = new URL(`${import.meta.env.BASE_URL}vendor/vortex/`, window.location.href)
    modPromise = (async () => {
      const js = new URL('vortex_web.js', base).href
      const head = await fetch(js, { method: 'HEAD' })
      if (!head.ok || !(head.headers.get('content-type') ?? '').includes('javascript')) {
        throw new UserFacingError('O leitor Vortex (WASM) não está disponível nesta build. Rode "npm run build:vortex" ou use a versão publicada no GitHub Pages.')
      }
      const mod = (await import(/* @vite-ignore */ js)) as VortexModule
      await mod.default({ module_or_path: new URL('vortex_web_bg.wasm', base) })
      return mod
    })().catch((e) => { modPromise = null; throw e })
  }
  return modPromise
}

function layoutSummary(node: unknown, depth = 0): unknown {
  if (!node || typeof node !== 'object' || depth > 6) return node
  const n = node as Record<string, unknown>
  const children = Array.isArray(n.children) ? n.children : []
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(n)) if (k !== 'children' && (typeof v !== 'object' || v === null)) out[k] = v
  if (children.length) out.children = children.slice(0, 50).map((c) => layoutSummary(c, depth + 1))
  if (children.length > 50) out.mais = `${children.length - 50} filhos omitidos`
  return out
}

export async function readVortex(file: File, name: string): Promise<Dataset> {
  const mod = await loadModule()
  let handle: VortexHandle
  try {
    handle = await mod.open_vortex_file(file)
  } catch (e) {
    throw new UserFacingError(`Não foi possível abrir o arquivo Vortex: ${String((e as Error)?.message ?? e)}`)
  }
  const total = Number(handle.row_count)
  const ipc = await handle.preview_data('root', Math.min(total, PREVIEW_LIMIT))
  const table = decodeIpc(ipc)
  let columns = table.schema.fields.map(arrowField)
  let rows = tableRows(table)
  // A non-struct root comes back as a single "value" column; a struct root may be wrapped.
  if (columns.length === 1 && columns[0].kind === 'nested' && columns[0].children && columns[0].type.startsWith('Struct')) {
    const kids = columns[0].children
    rows = rows.map((r) => kids.map((k) => (r[0] as Record<string, unknown> | null)?.[k.name] ?? null))
    columns = kids
  }
  let structure: unknown = {}
  let layout: unknown = {}
  try { structure = JSON.parse(handle.file_structure()) } catch { /* optional */ }
  try { layout = layoutSummary(JSON.parse(handle.layout_tree())) } catch { /* optional */ }
  return {
    format: 'vortex',
    formatLabel: 'Vortex',
    fileName: name,
    fileSize: file.size,
    tables: [{
      name: 'tabela',
      columns,
      rowCount: rows.length,
      rows,
      truncated: total > rows.length ? { shown: rows.length, total } : undefined,
    }],
    metadata: {
      Linhas: total,
      DType: handle.dtype,
      Estrutura: structure,
      Layout: layout,
    },
  }
}
