import { useRef, useState } from 'react'
import { ACCEPT, FORMATS } from '../core/detect'
import { IconAlert, IconBolt, IconCode, IconLayers, IconShield, IconUpload } from './Icons'

const DOT: Record<string, string> = {
  parquet: '#5b4cdb', avro: '#c0337a', feather: '#e0663a', arrow: '#d14b2f', orc: '#1f9e74', csv: '#1f6fd1',
  geojson: '#2aa198', netcdf: '#8a44c7', json: '#b4541b', excel: '#1d7a46', vortex: '#7c3aed',
}

export const SAMPLES = [
  { file: 'cidades.parquet', label: 'Parquet', note: 'zstd · 1.200 linhas' },
  { file: 'cidades.avro', label: 'Avro', note: 'deflate · aninhado' },
  { file: 'cidades.feather', label: 'Feather', note: 'Arrow IPC v2' },
  { file: 'cidades.arrow', label: 'Arrow', note: 'IPC arquivo' },
  { file: 'cidades.orc', label: 'ORC', note: 'zstd · listas/structs' },
  { file: 'cidades.csv', label: 'CSV', note: 'tipos inferidos' },
  { file: 'cidades.geojson', label: 'GeoJSON', note: 'pontos/linhas/polígonos' },
  { file: 'clima.nc', label: 'NetCDF-4', note: 'grade 12×18×36' },
  { file: 'cidades.json', label: 'JSON', note: 'árvore + tabela' },
  { file: 'cidades.xlsx', label: 'Excel', note: '2 planilhas' },
  { file: 'cidades.vortex', label: 'Vortex', note: 'via WASM oficial' },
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
        <h1>Seus dados, <em>lindamente</em> legíveis.</h1>
        <p>Abra Parquet, Avro, ORC, Arrow, NetCDF, Excel e mais — direto no navegador. Nada é enviado a servidor algum.</p>
      </section>
      <div
        className={`drop${over ? ' active' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f) }}
      >
        <div className="drop-icon"><IconUpload size={26} /></div>
        <h2>Arraste um arquivo para cá</h2>
        <p>ou escolha no seu computador — até 2 GB</p>
        <button className="btn primary" onClick={() => input.current?.click()}>Escolher arquivo</button>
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
          <div><strong>Não foi possível abrir o arquivo</strong><p>{error}</p></div>
        </div>
      )}
      <div className="formats" aria-label="Formatos suportados">
        {FORMATS.map((f) => (
          <span className="chip" key={f.id} title={f.description}>
            <span className="dot" style={{ background: DOT[f.id] }} />{f.label}
          </span>
        ))}
      </div>
      <section className="samples">
        <h3>Ou experimente um exemplo</h3>
        <div className="samples-grid">
          {SAMPLES.map((s) => (
            <button className="sample" key={s.file} onClick={() => onSample(s.file)}>
              <strong>{s.label}</strong><span>{s.note}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="features">
        <div className="feature"><IconShield size={20} /><h4>Privado por design</h4><p>Processamento 100% local. Política de segurança de conteúdo bloqueia qualquer conexão externa.</p></div>
        <div className="feature"><IconBolt size={20} /><h4>Rápido com arquivos grandes</h4><p>Tabela virtualizada e leitura sob demanda de Parquet com milhões de linhas.</p></div>
        <div className="feature"><IconLayers size={20} /><h4>Entende a estrutura</h4><p>Esquema, metadados, perfil de colunas, árvores JSON, mapas e grades científicas.</p></div>
        <div className="feature"><IconCode size={20} /><h4>Código aberto</h4><p>Leitores ORC, Avro e XLSX próprios, sem dependências nativas. Builds auditáveis via GitHub Actions.</p></div>
      </section>
      <p className="footer">Parview · os arquivos nunca saem do seu dispositivo</p>
    </main>
  )
}
