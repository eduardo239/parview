import { parquetMetadataAsync, parquetRead, parquetSchema, type FileMetaData, type SchemaTree } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'
import type { Dataset, Field, Kind, Row } from '../core/types'

const EAGER_LIMIT = 150_000

function asyncBuffer(file: Blob) {
  return {
    byteLength: file.size,
    slice: (start: number, end?: number) => file.slice(start, end).arrayBuffer(),
  }
}

function describe(node: SchemaTree): Field {
  const el = node.element
  const lt = el.logical_type as { type?: string; [k: string]: unknown } | undefined
  let type = String(el.type ?? 'group').toLowerCase()
  let kind: Kind = 'other'
  if (lt?.type) {
    const t = lt.type
    if (t === 'DECIMAL') type = `decimal(${lt.precision}, ${lt.scale})`
    else if (t === 'TIMESTAMP') type = `timestamp[${String(lt.unit).toLowerCase()}${lt.isAdjustedToUTC ? ', UTC' : ''}]`
    else if (t === 'INTEGER') type = `${lt.isSigned ? 'int' : 'uint'}${lt.bitWidth}`
    else type = t.toLowerCase()
  } else if (el.converted_type) {
    type = el.converted_type === 'UTF8' ? 'string' : el.converted_type.toLowerCase()
  }
  const t = type
  if (/^(u?int|int|float|double|decimal)/.test(t)) kind = 'number'
  else if (/^(string|utf8|enum|uuid|json|byte_array)/.test(t)) kind = t === 'byte_array' ? 'binary' : 'string'
  else if (t === 'boolean') kind = 'boolean'
  else if (/^(date|time|timestamp)/.test(t)) kind = 'temporal'
  else if (t === 'fixed_len_byte_array') kind = 'binary'
  if (node.children.length) {
    kind = 'nested'
    if (lt?.type === 'LIST' || el.converted_type === 'LIST') type = 'list'
    else if (lt?.type === 'MAP' || el.converted_type === 'MAP') type = 'map'
    else type = 'struct'
  }
  const f: Field = {
    name: el.name,
    type,
    kind,
    nullable: el.repetition_type !== 'REQUIRED',
    meta: el.repetition_type === 'REPEATED' ? { repetição: 'REPEATED' } : undefined,
  }
  if (node.children.length) f.children = node.children.map(describe)
  if (f.type === 'list' && f.children?.[0]?.children?.length === 1) {
    f.type = `list<${f.children[0].children[0].type}>`
  }
  return f
}

function normalize(v: unknown): unknown {
  if (typeof v === 'bigint') {
    const n = Number(v)
    return Number.isSafeInteger(n) ? n : v
  }
  return v
}

export async function readParquet(file: Blob, name: string): Promise<Dataset> {
  const buffer = asyncBuffer(file)
  const metadata: FileMetaData = await parquetMetadataAsync(buffer)
  const tree = parquetSchema(metadata)
  const columns = tree.children.map(describe)
  const total = Number(metadata.num_rows)

  const read = (rowStart: number, rowEnd: number) =>
    new Promise<Row[]>((resolve, reject) => {
      parquetRead({
        file: buffer,
        metadata,
        compressors,
        rowStart,
        rowEnd,
        rowFormat: 'array',
        onComplete: (rows) => resolve(rows.map((r) => r.map(normalize))),
      }).catch(reject)
    })

  const rowGroups = metadata.row_groups.map((rg, i) => ({
    grupo: i,
    linhas: Number(rg.num_rows),
    bytes: Number(rg.total_byte_size),
    colunas: rg.columns.map((c) => ({
      coluna: c.meta_data?.path_in_schema.join('.'),
      codec: c.meta_data?.codec,
      encodings: c.meta_data?.encodings.join(', '),
      comprimido: Number(c.meta_data?.total_compressed_size ?? 0),
      descomprimido: Number(c.meta_data?.total_uncompressed_size ?? 0),
      nulos: c.meta_data?.statistics?.null_count !== undefined ? Number(c.meta_data.statistics.null_count) : undefined,
      min: c.meta_data?.statistics?.min_value ?? c.meta_data?.statistics?.min,
      max: c.meta_data?.statistics?.max_value ?? c.meta_data?.statistics?.max,
    })),
  }))
  const codecs = [...new Set(metadata.row_groups.flatMap((rg) => rg.columns.map((c) => c.meta_data?.codec)))].filter(Boolean)
  const kv = Object.fromEntries((metadata.key_value_metadata ?? []).map((e) => {
    let value: unknown = e.value
    if (typeof value === 'string' && /^[[{]/.test(value)) {
      try { value = JSON.parse(value) } catch { /* keep string */ }
    }
    return [e.key, value]
  }))

  const eager = total <= EAGER_LIMIT
  const rows = eager ? await read(0, total) : undefined

  return {
    format: 'parquet',
    formatLabel: 'Parquet',
    fileName: name,
    fileSize: file.size,
    tables: [{
      name: 'tabela',
      columns,
      rowCount: total,
      rows,
      fetch: eager ? undefined : read,
    }],
    metadata: {
      Versão: metadata.version,
      'Criado por': metadata.created_by ?? '—',
      Linhas: total,
      'Row groups': metadata.row_groups.length,
      Compressão: codecs.join(', '),
      'Tamanho dos metadados': metadata.metadata_length,
      'Metadados chave/valor': kv,
      'Row groups (detalhe)': rowGroups,
    },
    notes: eager ? undefined : [`Arquivo grande: as linhas são lidas sob demanda conforme você rola (${total.toLocaleString('pt-BR')} linhas). Ordenação e busca exigem carregar tudo.`],
  }
}
