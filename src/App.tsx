import { useCallback, useEffect, useRef, useState } from 'react'
import { ACCEPT } from './core/detect'
import { loadFile } from './core/load'
import { UserFacingError, type Dataset } from './core/types'
import { msg, t, tr, useLocale, type Msg } from './i18n'
import { LanguagePicker } from './components/LanguagePicker'
import { IconMoon, IconSun, IconUpload } from './components/Icons'
import { Landing } from './components/Landing'
import { Viewer } from './components/Viewer'

type Theme = 'light' | 'dark'

function storedTheme(): Theme | null {
  try {
    const t = localStorage.getItem('parview-theme')
    return t === 'light' || t === 'dark' ? t : null
  } catch { return null }
}

export function App() {
  const [dataset, setDataset] = useState<Dataset | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<Msg | string | null>(null)
  useLocale()
  const [dragOver, setDragOver] = useState(false)
  const [theme, setTheme] = useState<Theme | null>(storedTheme)
  const input = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)

  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }, [theme])

  const systemDark = typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches
  const isDark = theme ? theme === 'dark' : systemDark
  const toggleTheme = () => {
    const next: Theme = isDark ? 'light' : 'dark'
    setTheme(next)
    try { localStorage.setItem('parview-theme', next) } catch { /* ignore */ }
  }
  const themeToggle = (
    <div className="top-actions">
      <LanguagePicker />
      <button className="btn ghost icon" onClick={toggleTheme} aria-label={t(isDark ? 'theme.light' : 'theme.dark')} title={t(isDark ? 'theme.light' : 'theme.dark')}>
        {isDark ? <IconSun /> : <IconMoon />}
      </button>
    </div>
  )

  const open = useCallback(async (file: File) => {
    setError(null)
    setLoading(file.name)
    try {
      const ds = await loadFile(file)
      setDataset(ds)
      document.title = `${file.name} · Parview`
    } catch (e) {
      console.error(e)
      setError(e instanceof UserFacingError ? msg(e.key, e.params) : msg('error.read', { msg: (e as Error)?.message ?? String(e) }))
      setDataset(null)
    } finally {
      setLoading(null)
    }
  }, [])

  const openSample = useCallback(async (name: string) => {
    setError(null)
    setLoading(name)
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}samples/${encodeURIComponent(name)}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      await open(new File([blob], name))
    } catch (e) {
      setError(msg('error.sample', { msg: (e as Error).message }))
      setLoading(null)
    }
  }, [open])

  // Global drag & drop
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files')
    const enter = (e: DragEvent) => { if (hasFiles(e)) { dragDepth.current++; setDragOver(true) } }
    const leave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragOver(false) }
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault() }
    const drop = (e: DragEvent) => {
      e.preventDefault()
      dragDepth.current = 0
      setDragOver(false)
      const f = e.dataTransfer?.files[0]
      if (f) open(f)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [open])

  const close = () => { setDataset(null); setError(null); document.title = 'Parview' }

  return (
    <>
      {dataset ? (
        <Viewer dataset={dataset} onClose={close} onOpen={() => input.current?.click()} themeToggle={themeToggle} />
      ) : (
        <Landing onFile={open} onSample={openSample} error={error ? tr(error) : null} themeToggle={themeToggle} />
      )}
      <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) open(f); e.target.value = '' }} />
      {dataset && error && (
        <div className="overlay" onClick={() => setError(null)}>
          <div className="overlay-card" role="alertdialog">
            <strong>{t('error.title')}</strong>
            <p className="muted">{tr(error)}</p>
            <button className="btn" onClick={() => setError(null)}>{t('ok')}</button>
          </div>
        </div>
      )}
      {loading && (
        <div className="overlay" aria-live="polite">
          <div className="overlay-card"><div className="spinner" /><b>{t('loading.reading', { name: loading })}</b><p className="muted" style={{ margin: '4px 0 0' }}>{t('loading.local')}</p></div>
        </div>
      )}
      {dragOver && !loading && (
        <div className="overlay">
          <div className="overlay-card drop-target"><IconUpload size={30} /><h2 style={{ margin: '10px 0 0' }}>{t('drop.release')}</h2></div>
        </div>
      )}
    </>
  )
}
