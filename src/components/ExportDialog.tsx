import { useEffect, useRef, useState } from 'react'
import { UserFacingError, type DataTable, type Row } from '../core/types'
import { formatCount } from '../core/format'
import { EXPORT_FORMATS, exportTable, safeFileName, type ExportFormatId, type ParquetCodec } from '../export'
import { t, type Key } from '../i18n'
import { IconDownload, IconX } from './Icons'

export type ExportScope = 'view' | 'all'

interface Props {
  table: DataTable
  /** Base name for the downloaded file (usually the source file name). */
  baseName: string
  /** Row count of the filtered/sorted view, or null when the view is the whole table. */
  viewCount: number | null
  getRows: (scope: ExportScope) => Promise<Row[]>
  onClose: () => void
}

const CODECS: { id: ParquetCodec; label: Key | string }[] = [
  { id: 'SNAPPY', label: 'Snappy' },
  { id: 'GZIP', label: 'Gzip' },
  { id: 'UNCOMPRESSED', label: 'export.none' },
]

const LAST_FORMAT = 'parview-export-format'

function initialFormat(): ExportFormatId {
  try {
    const v = localStorage.getItem(LAST_FORMAT)
    if (EXPORT_FORMATS.some((f) => f.id === v)) return v as ExportFormatId
  } catch { /* storage unavailable */ }
  return 'parquet'
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function ExportDialog({ table, baseName, viewCount, getRows, onClose }: Props) {
  const [format, setFormat] = useState<ExportFormatId>(initialFormat)
  const [codec, setCodec] = useState<ParquetCodec>('SNAPPY')
  const [scope, setScope] = useState<ExportScope>(viewCount !== null ? 'view' : 'all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const meta = EXPORT_FORMATS.find((f) => f.id === format)!
  const fileName = safeFileName(baseName, meta.ext)

  useEffect(() => {
    cardRef.current?.querySelector<HTMLElement>('input[name="export-format"]:checked')?.focus()
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const kinds = new Set(table.columns.map((c) => c.kind))
  const notes: string[] = []
  if (table.truncated) notes.push(t('export.noteTruncated', { n: table.truncated.shown }))
  if (meta.flat && (kinds.has('nested') || kinds.has('binary'))) notes.push(t('export.noteFlat'))
  else if ((format === 'json' || format === 'ndjson') && (kinds.has('temporal') || kinds.has('binary'))) notes.push(t('export.noteJson'))
  else if (!meta.flat && kinds.has('nested')) notes.push(t('export.noteNested'))

  const run = async () => {
    setBusy(true)
    setError(null)
    try { localStorage.setItem(LAST_FORMAT, format) } catch { /* ignore */ }
    try {
      // let the spinner paint before the (synchronous) writers take over the thread
      await new Promise((r) => setTimeout(r, 30))
      const rows = await getRows(scope)
      const blob = await exportTable(table.columns, rows, format, baseName.replace(/\.[^.]+$/, ''), { parquetCodec: codec })
      download(blob, fileName)
      onClose()
    } catch (e) {
      setError(e instanceof UserFacingError ? t(e.key, e.params) : t('export.err.failed', { msg: String((e as Error)?.message ?? e) }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="export-card" role="dialog" aria-modal="true" aria-labelledby="export-title" ref={cardRef}>
        <div className="export-head">
          <h2 id="export-title">{t('export.title')}</h2>
          <button className="btn ghost icon sm" onClick={onClose} disabled={busy} aria-label={t('close')}><IconX size={16} /></button>
        </div>

        <fieldset className="export-formats" disabled={busy}>
          <legend className="section-title">{t('export.format')}</legend>
          {EXPORT_FORMATS.map((f) => (
            <label key={f.id} className={`export-format${format === f.id ? ' on' : ''}`}>
              <input type="radio" name="export-format" value={f.id} checked={format === f.id} onChange={() => setFormat(f.id)} />
              <b>{f.label}</b>
              <small>{t(`export.desc.${f.id}` as Key)}</small>
            </label>
          ))}
        </fieldset>

        <div className="export-options">
          {viewCount !== null && (
            <div className="export-opt">
              <span className="section-title">{t('export.rows')}</span>
              <div className="segmented" role="radiogroup" aria-label={t('export.rows')}>
                <button role="radio" aria-checked={scope === 'view'} aria-pressed={scope === 'view'} disabled={busy} onClick={() => setScope('view')}>
                  {t('export.scopeView', { n: formatCount(viewCount) })}
                </button>
                <button role="radio" aria-checked={scope === 'all'} aria-pressed={scope === 'all'} disabled={busy} onClick={() => setScope('all')}>
                  {t('export.scopeAll', { n: formatCount(table.rowCount) })}
                </button>
              </div>
            </div>
          )}
          {format === 'parquet' && (
            <div className="export-opt">
              <span className="section-title">{t('export.compression')}</span>
              <div className="segmented" role="radiogroup" aria-label={t('export.compression')}>
                {CODECS.map((c) => (
                  <button key={c.id} role="radio" aria-checked={codec === c.id} aria-pressed={codec === c.id} disabled={busy} onClick={() => setCodec(c.id)}>
                    {c.label.startsWith('export.') ? t(c.label as Key) : c.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="export-opt">
            <span className="section-title">{t('export.fileName')}</span>
            <code className="export-file">{fileName}</code>
          </div>
        </div>

        {notes.map((n) => <p key={n} className="export-note">{n}</p>)}
        {error && <div className="error-card" role="alert"><p>{error}</p></div>}

        <div className="export-foot">
          <small className="muted">{t('export.local')}</small>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>{t('export.cancel')}</button>
          <button className="btn primary" onClick={run} disabled={busy}>
            {busy ? <><span className="btn-spinner" />{t('export.working')}</> : <><IconDownload size={15} />{t('export.download')}</>}
          </button>
        </div>
      </div>
    </div>
  )
}
