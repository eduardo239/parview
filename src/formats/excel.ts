import { unzipSync } from 'fflate'
import { inferField } from '../core/format'
import { UserFacingError, type DataTable, type Dataset, type Row } from '../core/types'

/*
 * Minimal .xlsx reader. XML is tokenized with a tiny scanner that never
 * processes DTDs or external entities (no XXE / entity expansion attacks).
 */

const MAX_UNZIPPED = 512 * 1024 * 1024
const MAX_CELLS = 20_000_000

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
    }
    return ENTITIES[e] ?? m
  })
}

interface Tag {
  name: string
  attrs: Record<string, string>
  close: boolean
  self: boolean
}

type Token = Tag | string

/** Yields tags and text nodes. Namespace prefixes are stripped from names. */
function* tokens(xml: string): Generator<Token> {
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    if (m[6] !== undefined) { yield decodeEntities(m[6]); continue }
    if (m[5] !== undefined) { yield m[5]; continue }
    if (!m[2]) continue
    const attrs: Record<string, string> = {}
    if (m[3]) {
      const ar = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
      let a: RegExpExecArray | null
      while ((a = ar.exec(m[3]))) attrs[a[1].replace(/^.*:/, '')] = decodeEntities(a[2] ?? a[3] ?? '')
      // keep r:id style attributes accessible by their full name too
      const ar2 = /([^\s=]+:[^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
      while ((a = ar2.exec(m[3]))) attrs[a[1]] = decodeEntities(a[2] ?? a[3] ?? '')
    }
    yield { name: m[2].replace(/^.*:/, ''), attrs, close: m[1] === '/', self: m[4] === '/' }
  }
}

const isTag = (t: Token): t is Tag => typeof t !== 'string'

function colIndex(ref: string): number {
  let n = 0
  for (const ch of ref) {
    const c = ch.charCodeAt(0)
    if (c < 65 || c > 90) break
    n = n * 26 + (c - 64)
  }
  return n - 1
}

export function colName(i: number): string {
  let s = ''
  i++
  while (i > 0) {
    const r = (i - 1) % 26
    s = String.fromCharCode(65 + r) + s
    i = Math.floor((i - 1) / 26)
  }
  return s
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57])

function isDateFormat(code: string): boolean {
  const cleaned = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
  return /[dmyhs]/i.test(cleaned) && !/^[#0.,%E+\-\s]*$/i.test(cleaned)
}

function excelDate(serial: number, date1904: boolean): Date {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  return new Date(epoch + Math.round(serial * 86_400_000))
}

export async function readExcel(file: Blob, name: string): Promise<Dataset> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let total = 0
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!/^(xl\/|\[Content_Types\]|docProps\/)/.test(f.name) || !/\.(xml|rels)$/.test(f.name)) return false
        total += f.originalSize
        if (total > MAX_UNZIPPED) throw new UserFacingError('Planilha descompactada excede o limite de segurança (512 MB).')
        return true
      },
    })
  } catch (e) {
    if (e instanceof UserFacingError) throw e
    throw new UserFacingError('Não foi possível abrir o arquivo como XLSX (zip inválido). Arquivos .xls antigos não são suportados.')
  }
  const text = (p: string) => (files[p] ? new TextDecoder().decode(files[p]) : '')
  if (!files['xl/workbook.xml']) throw new UserFacingError('XLSX inválido: xl/workbook.xml ausente.')

  // Workbook: sheet names and relationships
  const sheets: { name: string; rid: string; state?: string }[] = []
  let date1904 = false
  const definedNames: Record<string, string> = {}
  let pendingName: string | null = null
  for (const t of tokens(text('xl/workbook.xml'))) {
    if (isTag(t)) {
      if (t.name === 'sheet' && !t.close) sheets.push({ name: t.attrs.name, rid: t.attrs['r:id'] ?? t.attrs.id, state: t.attrs.state })
      if (t.name === 'workbookPr' && (t.attrs.date1904 === '1' || t.attrs.date1904 === 'true')) date1904 = true
      if (t.name === 'definedName' && !t.close) pendingName = t.attrs.name
      if (t.name === 'definedName' && t.close) pendingName = null
    } else if (pendingName) definedNames[pendingName] = t
  }
  const rels: Record<string, string> = {}
  for (const t of tokens(text('xl/_rels/workbook.xml.rels'))) {
    if (isTag(t) && t.name === 'Relationship') rels[t.attrs.Id] = t.attrs.Target
  }

  // Shared strings
  const shared: string[] = []
  {
    let inSi = false
    let inT = false
    let inRph = false
    let cur = ''
    for (const t of tokens(text('xl/sharedStrings.xml'))) {
      if (isTag(t)) {
        if (t.name === 'si') { if (t.close) { shared.push(cur); inSi = false } else { inSi = true; cur = '' } }
        else if (t.name === 'rPh') inRph = !t.close && !t.self
        else if (t.name === 't') inT = !t.close && !t.self
      } else if (inSi && inT && !inRph) cur += t
    }
  }

  // Styles → which xf indexes are dates
  const numFmts: Record<number, string> = {}
  const dateXf: boolean[] = []
  {
    let inCellXfs = false
    for (const t of tokens(text('xl/styles.xml'))) {
      if (!isTag(t)) continue
      if (t.name === 'numFmt') numFmts[Number(t.attrs.numFmtId)] = t.attrs.formatCode
      if (t.name === 'cellXfs') inCellXfs = !t.close && !t.self
      if (inCellXfs && t.name === 'xf' && !t.close) {
        const id = Number(t.attrs.numFmtId ?? 0)
        dateXf.push(BUILTIN_DATE_FORMATS.has(id) || (numFmts[id] !== undefined && isDateFormat(numFmts[id])))
      }
    }
  }

  let cellBudget = MAX_CELLS
  const tables: DataTable[] = []
  const formulas: Record<string, number> = {}
  for (const sh of sheets) {
    let target = rels[sh.rid] ?? ''
    target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '')
    const xml = text(target)
    if (!xml) continue
    const grid: unknown[][] = []
    let maxCol = 0
    let row = -1
    let cell: { col: number; t?: string; s: number } | null = null
    let value = ''
    let formula = ''
    let inV = false
    let inF = false
    let inIs = false
    let inT = false
    let nFormulas = 0
    const merges: string[] = []
    for (const t of tokens(xml)) {
      if (isTag(t)) {
        switch (t.name) {
          case 'row':
            if (!t.close) row = t.attrs.r ? Number(t.attrs.r) - 1 : row + 1
            break
          case 'c':
            if (!t.close) {
              const col: number = t.attrs.r ? colIndex(t.attrs.r) : (cell ? (cell as { col: number }).col + 1 : 0)
              cell = { col, t: t.attrs.t, s: Number(t.attrs.s ?? 0) }
              value = ''
              formula = ''
            }
            if (t.close || t.self) {
              if (cell) {
                let v: unknown = null
                const raw = value
                switch (cell.t) {
                  case 's': v = shared[Number(raw)] ?? null; break
                  case 'inlineStr': case 'str': v = raw; break
                  case 'b': v = raw === '1'; break
                  case 'e': v = raw ? `#${raw.replace(/^#/, '')}` : null; break
                  case 'd': v = raw ? new Date(raw.endsWith('Z') ? raw : raw + 'Z') : null; break
                  default:
                    if (raw !== '') {
                      const n = Number(raw)
                      v = dateXf[cell.s] ? excelDate(n, date1904) : n
                    } else if (formula) v = `=${formula}`
                }
                if (v !== null && v !== '') {
                  if (--cellBudget < 0) throw new UserFacingError('Planilha grande demais para visualizar no navegador.')
                  ;(grid[row] ??= [])[cell.col] = v
                  if (cell.col + 1 > maxCol) maxCol = cell.col + 1
                }
                if (formula) nFormulas++
              }
              cell = null
            }
            break
          case 'v': inV = !t.close && !t.self; break
          case 'f': inF = !t.close && !t.self; break
          case 'is': inIs = !t.close && !t.self; break
          case 't': inT = !t.close && !t.self; break
          case 'mergeCell': merges.push(t.attrs.ref); break
        }
      } else if (cell) {
        if (inV) value += t
        else if (inF) formula += t
        else if (inIs && inT) value += t
      }
    }
    formulas[sh.name] = nFormulas
    // Trim leading empty rows
    let start = 0
    while (start < grid.length && !grid[start]?.some((v) => v !== undefined)) start++
    const body = grid.slice(start)
    const first = body[0] ?? []
    const headerCandidate = first.length > 0 && Array.from({ length: maxCol }, (_, i) => first[i]).every((v) => v === undefined || typeof v === 'string')
      && first.filter((v) => v !== undefined).length >= Math.max(1, Math.ceil(maxCol / 2))
    const dataRows = headerCandidate ? body.slice(1) : body
    const used = new Set<string>()
    const names = Array.from({ length: maxCol }, (_, i) => {
      let n = headerCandidate && typeof first[i] === 'string' && (first[i] as string).trim() ? (first[i] as string).trim() : colName(i)
      while (used.has(n)) n += '_'
      used.add(n)
      return n
    })
    const rows: Row[] = dataRows.map((r) => Array.from({ length: maxCol }, (_, i) => (r ? r[i] ?? null : null)))
    // drop trailing fully empty rows
    while (rows.length && rows[rows.length - 1].every((v) => v === null)) rows.pop()
    const columns = names.map((n, i) => {
      const f = inferField(n, rows.slice(0, 5000).map((r) => r[i]))
      f.meta = { coluna: colName(i) }
      return f
    })
    tables.push({ name: sh.name + (sh.state && sh.state !== 'visible' ? ' (oculta)' : ''), columns, rowCount: rows.length, rows })
  }
  if (!tables.length) throw new UserFacingError('Nenhuma planilha encontrada no arquivo.')

  // Document properties
  const props: Record<string, string> = {}
  let key: string | null = null
  for (const t of tokens(text('docProps/core.xml') + text('docProps/app.xml'))) {
    if (isTag(t)) key = !t.close && !t.self ? t.name : null
    else if (key && t.trim() && !['TitlesOfParts', 'HeadingPairs', 'vector', 'lpstr', 'i4', 'variant'].includes(key)) props[key] = t.trim()
  }

  return {
    format: 'excel',
    formatLabel: 'Excel',
    fileName: name,
    fileSize: file.size,
    tables,
    metadata: {
      Planilhas: sheets.map((s) => s.name),
      'Sistema de datas': date1904 ? '1904' : '1900',
      'Fórmulas por planilha': formulas,
      ...(Object.keys(definedNames).length ? { 'Nomes definidos': definedNames } : {}),
      Propriedades: props,
    },
    notes: Object.values(formulas).some((n) => n > 0)
      ? ['Células com fórmula exibem o último valor calculado salvo no arquivo (ou a própria fórmula, quando não há valor salvo).']
      : undefined,
  }
}
