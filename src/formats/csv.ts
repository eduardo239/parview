import Papa from 'papaparse'
import { readText } from '../core/text'
import { msg } from '../i18n'
import { MAX_ROWS, UserFacingError, type Dataset, type Field, type Row } from '../core/types'

const INT = /^[-+]?\d{1,15}$/
const FLOAT = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/
const BOOL = /^(true|false)$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

type Infer = 'integer' | 'float' | 'boolean' | 'date' | 'datetime' | 'string'

function inferColumn(values: string[]): Infer {
  let t: Infer | null = null
  const order: Infer[] = ['integer', 'float']
  for (const raw of values) {
    const v = raw.trim()
    if (v === '') continue
    let k: Infer
    if (INT.test(v) && !(v.length > 1 && v[0] === '0' && !v.startsWith('0.'))) k = 'integer'
    else if (FLOAT.test(v)) k = 'float'
    else if (BOOL.test(v)) k = 'boolean'
    else if (DATE.test(v)) k = 'date'
    else if (DATETIME.test(v)) k = 'datetime'
    else return 'string'
    if (t === null) t = k
    else if (t !== k) {
      if (order.includes(t) && order.includes(k)) t = 'float'
      else if ((t === 'date' && k === 'datetime') || (t === 'datetime' && k === 'date')) t = 'datetime'
      else return 'string'
    }
  }
  return t ?? 'string'
}

function convert(v: string, t: Infer): unknown {
  if (v === '') return null
  switch (t) {
    case 'integer': case 'float': return Number(v)
    case 'boolean': return v.toLowerCase() === 'true'
    case 'date': return new Date(v + 'T00:00:00Z')
    case 'datetime': {
      const s = v.replace(' ', 'T')
      return new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : s + 'Z')
    }
  }
  return v
}

const KIND = { integer: 'number', float: 'number', boolean: 'boolean', date: 'temporal', datetime: 'temporal', string: 'string' } as const

function looksLikeHeader(first: string[], rest: string[][]): boolean {
  if (!rest.length) return true
  if (new Set(first).size !== first.length || first.some((c) => c.trim() === '')) return false
  // A numeric-looking cell (including "2,5" style decimals) in the first row means it is data.
  return !first.some((c) => /^[-+]?[\d.,]+([eE][-+]?\d+)?$/.test(c.trim()))
}

export async function readCsv(file: Blob, name: string): Promise<Dataset> {
  const { text, encoding } = await readText(file, name)
  const isTsv = /\.(tsv|tab)$/i.test(name)
  const parsed = Papa.parse<string[]>(text, {
    delimiter: isTsv ? '\t' : '',
    delimitersToGuess: [',', ';', '\t', '|'],
    skipEmptyLines: 'greedy',
    preview: MAX_ROWS + 1,
  })
  const data = parsed.data
  if (!data.length) throw new UserFacingError('err.empty')
  const header = looksLikeHeader(data[0], data.slice(1))
  const body = header ? data.slice(1) : data
  const width = Math.max(...data.slice(0, 1000).map((r) => r.length))
  const names = Array.from({ length: width }, (_, i) => (header ? data[0][i]?.trim() : '') || `column_${i + 1}`)
  const sample = body.slice(0, 5000)
  const types = names.map((_, i) => inferColumn(sample.map((r) => r[i] ?? '')))
  const columns: Field[] = names.map((n, i) => ({
    name: n, type: types[i], kind: KIND[types[i]], nullable: true,
    label: header && data[0][i]?.trim() ? undefined : msg('field.column', { n: String(i + 1) }),
  }))
  const rows: Row[] = body.slice(0, MAX_ROWS).map((r) => names.map((_, i) => convert(r[i] ?? '', types[i])))
  const delimiter = parsed.meta.delimiter === '\t' ? 'TAB' : parsed.meta.delimiter
  return {
    format: 'csv',
    formatLabel: isTsv ? 'TSV' : 'CSV',
    fileName: name,
    fileSize: file.size,
    tables: [{
      name: msg('table.rows'), columns, rowCount: rows.length, rows,
      truncated: body.length > MAX_ROWS ? { shown: MAX_ROWS, total: null } : undefined,
    }],
    metadata: {
      delimiter,
      encoding,
      header: msg(header ? 'v.headerDetected' : 'v.headerMissing'),
      rows: rows.length,
      columns: width,
      lineBreak: parsed.meta.linebreak === '\r\n' ? 'CRLF' : parsed.meta.linebreak === '\n' ? 'LF' : 'CR',
      ...(parsed.errors.length ? { warnings: parsed.errors.slice(0, 20).map((e) => msg('v.csvWarning', { row: String(e.row ?? '?'), msg: e.message })) } : {}),
    },
  }
}
