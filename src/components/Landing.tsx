import { useRef, useState } from 'react'
import { ACCEPT, FORMATS } from '../core/detect'
import { t, type Key } from '../i18n'
import { IconAlert, IconBolt, IconCode, IconLayers, IconShield, IconUpload } from './Icons'

const DOT: Record<string, string> = {
  parquet: '#5b4cdb', avro: '#c0337a', feather: '#e0663a', arrow: '#d14b2f', orc: '#1f9e74', csv: '#1f6fd1',
  geojson: '#2aa198', netcdf: '#8a44c7', json: '#b4541b', excel: '#1d7a46', vortex: '#7c3aed',
}

export const SAMPLES: { file: string; label: string; note: Key }[] = [
  { file: 'cidades.parquet', label: 'Parquet', note: 'sample.parquet' },
  { file: 'cidades.avro', label: 'Avro', note: 'sample.avro' },
  { file: 'cidades.feather', label: 'Feather', note: 'sample.feather' },
  { file: 'cidades.arrow', label: 'Arrow', note: 'sample.arrow' },
  { file: 'cidades.orc', label: 'ORC', note: 'sample.orc' },
  { file: 'cidades.csv', label: 'CSV', note: 'sample.csv' },
  { file: 'cidades.geojson', label: 'GeoJSON', note: 'sample.geojson' },
  { file: 'clima.nc', label: 'NetCDF-4', note: 'sample.netcdf' },
  { file: 'cidades.json', label: 'JSON', note: 'sample.json' },
  { file: 'cidades.xlsx', label: 'Excel', note: 'sample.excel' },
  { file: 'cidades.vortex', label: 'Vortex', note: 'sample.vortex' },
]

interface Props {
  onFile: (f: File) => void
  onSample: (name: string) => void
  error: string | null
  themeToggle: React.ReactNode
}

export function Landing({ onFile, onSample, error, themeToggle }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <main className="landing">
      <div className="landing-top">
        <div className="brand"><span className="brand-mark"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M5 19V9M10 19V5M15 19v-7M20 19v-4" /></svg></span>Parview</div>
        {themeToggle}
      </div>
      <section className="hero">
        <h1>{t('hero.title1')} <em>{t('hero.em')}</em> {t('hero.title2')}</h1>
        <p>{t('hero.sub')}</p>
      </section>
      <div
        className={`drop${over ? ' active' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f) }}
      >
        <div className="drop-icon"><IconUpload size={26} /></div>
        <h2>{t('drop.title')}</h2>
        <p>{t('drop.sub')}</p>
        <button className="btn primary" onClick={() => input.current?.click()}>{t('drop.button')}</button>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = '' }}
        />
      </div>
      {error && (
        <div className="error-card" role="alert">
          <IconAlert size={18} />
          <div><strong>{t('error.title')}</strong><p>{error}</p></div>
        </div>
      )}
      <div className="formats" aria-label={t('formats.aria')}>
        {FORMATS.map((f) => (
          <span className="chip" key={f.id} title={t(`format.${f.id}` as Key)}>
            <span className="dot" style={{ background: DOT[f.id] }} />{f.label}
          </span>
        ))}
      </div>
      <section className="samples">
        <h3>{t('samples.title')}</h3>
        <div className="samples-grid">
          {SAMPLES.map((s) => (
            <button className="sample" key={s.file} onClick={() => onSample(s.file)}>
              <strong>{s.label}</strong><span>{t(s.note)}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="features">
        <div className="feature"><IconShield size={20} /><h4>{t('feature.private.title')}</h4><p>{t('feature.private.text')}</p></div>
        <div className="feature"><IconBolt size={20} /><h4>{t('feature.fast.title')}</h4><p>{t('feature.fast.text')}</p></div>
        <div className="feature"><IconLayers size={20} /><h4>{t('feature.structure.title')}</h4><p>{t('feature.structure.text')}</p></div>
        <div className="feature"><IconCode size={20} /><h4>{t('feature.open.title')}</h4><p>{t('feature.open.text')}</p></div>
      </section>
      <p className="footer">{t('footer')}</p>
    </main>
  )
}
