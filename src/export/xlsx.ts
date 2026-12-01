import { strToU8, zipSync, type Zippable } from 'fflate'
import { UserFacingError } from '../core/types'
import { base64, type ExportColumn } from './columns'

/** Excel limits (rows include the header). */
export const XLSX_MAX_ROWS = 1_048_576
export const XLSX_MAX_COLS = 16_384
const MAX_CELL_TEXT = 32_767
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30)
const FIRST_SERIAL_MS = Date.UTC(1900, 2, 1) // serials before March 1900 hit Excel's leap-year bug

// Characters that are not allowed in XML 1.0 documents.
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g

function esc(s: string): string {
  return s.replace(INVALID_XML, '').replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'))
}

function colName(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function textCell(ref: string, text: string, style = 0): string {
  const t = text.length > MAX_CELL_TEXT ? text.slice(0, MAX_CELL_TEXT) : text
  // Inline strings are never evaluated, so values such as "=cmd|..." cannot become formulas.
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${esc(t)}</t></is></c>`
}

function cell(ref: string, v: unknown, type: ExportColumn['type']): string {
  if (v === null) return ''
  switch (type) {
    case 'bool': return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`
    case 'int32': case 'float64':
      return Number.isFinite(v as number) ? `<c r="${ref}"><v>${v}</v></c>` : textCell(ref, String(v))
    case 'int64': {
      const n = Number(v as bigint)
      // Excel stores numbers as doubles; keep big integers exact as text.
      return Number.isSafeInteger(n) ? `<c r="${ref}"><v>${n}</v></c>` : textCell(ref, String(v))
    }
    case 'timestamp': {
      const ms = (v as Date).getTime()
      if (ms < FIRST_SERIAL_MS) return textCell(ref, (v as Date).toISOString())
      const serial = (ms - EXCEL_EPOCH_MS) / 86_400_000
      return `<c r="${ref}" s="${Number.isInteger(serial) ? 2 : 3}"><v>${serial}</v></c>`
    }
    case 'binary': return textCell(ref, base64(v as Uint8Array))
    case 'json': return textCell(ref, JSON.stringify(v))
    case 'string': return textCell(ref, v as string)
  }
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

/** Sheet names: max 31 chars, none of : \ / ? * [ ], not blank. */
export function sheetName(name: string): string {
  const s = name.replace(/[:\\/?*[\]]/g, '_').replace(/^'+|'+$/g, '').trim().slice(0, 31)
  return s || 'Sheet1'
}

export function writeXlsx(cols: ExportColumn[], name: string): Uint8Array {
  const rowCount = cols[0]?.values.length ?? 0
  if (rowCount + 1 > XLSX_MAX_ROWS || cols.length > XLSX_MAX_COLS) {
    throw new UserFacingError('export.err.xlsxLimit', { rows: XLSX_MAX_ROWS - 1, cols: XLSX_MAX_COLS })
  }
  const refs = cols.map((_, i) => colName(i))
  const last = `${refs[refs.length - 1] ?? 'A'}${rowCount + 1}`
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="A1:${last}"/>`,
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    '<sheetData>',
    `<row r="1">${cols.map((c, i) => textCell(`${refs[i]}1`, c.name, 1)).join('')}</row>`,
  ]
  // Encode in chunks so a huge sheet never becomes one giant JS string.
  const chunks: Uint8Array[] = []
  const flush = () => { chunks.push(strToU8(parts.join(''))); parts.length = 0 }
  for (let r = 0; r < rowCount; r++) {
    const n = r + 2
    let row = `<row r="${n}">`
    for (let c = 0; c < cols.length; c++) row += cell(`${refs[c]}${n}`, cols[c].values[r], cols[c].type)
    parts.push(row, '</row>')
    if (parts.length > 4000) flush()
  }
  parts.push('</sheetData>')
  if (cols.length) parts.push(`<autoFilter ref="A1:${last}"/>`)
  parts.push('</worksheet>')
  flush()
  let size = 0
  for (const c of chunks) size += c.length
  const sheet = new Uint8Array(size)
  let off = 0
  for (const c of chunks) { sheet.set(c, off); off += c.length }

  const sheetTitle = esc(sheetName(name))
  const files: Zippable = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${sheetTitle}" sheetId="1" r:id="rId1"/></sheets>
${cols.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetTitle.replace(/'/g, "''")}'!$A$1:$${refs[refs.length - 1]}$${rowCount + 1}</definedName></definedNames>` : ''}
</workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
    'xl/styles.xml': strToU8(STYLES),
    'xl/worksheets/sheet1.xml': sheet,
  }
  return zipSync(files, { level: 6 })
}
