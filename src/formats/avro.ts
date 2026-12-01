import { inflateRaw, snappy, zstd } from '../core/codecs'
import { MAX_ROWS, UserFacingError, type Dataset, type Field, type Kind, type Row } from '../core/types'

/* Minimal, dependency-free Apache Avro Object Container File reader. */

const utf8 = new TextDecoder()

class Reader {
  pos = 0
  readonly view: DataView
  constructor(readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  get done() {
    return this.pos >= this.buf.length
  }
  byte(): number {
    if (this.pos >= this.buf.length) throw new Error('avro: unexpected end of data')
    return this.buf[this.pos++]
  }
  /** zig-zag varint; returns a number when safe, otherwise a bigint */
  long(): number | bigint {
    let b = this.byte()
    let n = b & 0x7f
    let shift = 7
    while (b & 0x80) {
      if (shift >= 49) return this.longBig(n, shift)
      b = this.byte()
      n += (b & 0x7f) * 2 ** shift
      shift += 7
    }
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2
  }
  private longBig(start: number, startShift: number): number | bigint {
    let n = BigInt(start)
    let shift = BigInt(startShift)
    let b: number
    do {
      b = this.byte()
      n |= BigInt(b & 0x7f) << shift
      shift += 7n
    } while (b & 0x80 && shift < 70n)
    const v = (n >> 1n) ^ -(n & 1n)
    const asNum = Number(v)
    return Number.isSafeInteger(asNum) ? asNum : BigInt.asIntN(64, v)
  }
  int(): number {
    return Number(this.long())
  }
  float(): number {
    const v = this.view.getFloat32(this.pos, true)
    this.pos += 4
    return v
  }
  double(): number {
    const v = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return v
  }
  bytes(n = this.int()): Uint8Array {
    if (n < 0 || this.pos + n > this.buf.length) throw new Error('avro: invalid length')
    const out = this.buf.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }
  string(): string {
    return utf8.decode(this.bytes())
  }
}

type Decoder = (r: Reader) => unknown
type Schema = string | Schema[] | { type: Schema; [k: string]: unknown }

interface Ctx {
  named: Map<string, { schema: Record<string, unknown>; dec?: Decoder; field?: Field }>
}

function fullName(name: string, ns?: string): string {
  if (name.includes('.') || !ns) return name
  return `${ns}.${name}`
}

const PRIMITIVES = new Set(['null', 'boolean', 'int', 'long', 'float', 'double', 'bytes', 'string'])

function decimalToString(bytes: Uint8Array, scale: number): string {
  let v = 0n
  for (const b of bytes) v = (v << 8n) | BigInt(b)
  if (bytes.length && bytes[0] & 0x80) v -= 1n << BigInt(bytes.length * 8)
  return scaleBigInt(v, scale)
}

export function scaleBigInt(v: bigint, scale: number): string {
  const neg = v < 0n
  let s = (neg ? -v : v).toString()
  if (scale > 0) {
    s = s.padStart(scale + 1, '0')
    s = s.slice(0, -scale) + '.' + s.slice(-scale)
  } else if (scale < 0) {
    s += '0'.repeat(-scale)
  }
  return (neg ? '-' : '') + s
}

const DAY_MS = 86_400_000

function timeString(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = (ms % 60_000) / 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s < 10 ? '0' : ''}${s.toFixed(ms % 1000 ? 3 : 0)}`
}

function compile(schema: Schema, ctx: Ctx, ns?: string): { dec: Decoder; field: Omit<Field, 'name'> } {
  if (typeof schema === 'string') {
    if (PRIMITIVES.has(schema)) return primitive(schema)
    const named = ctx.named.get(fullName(schema, ns)) ?? ctx.named.get(schema)
    if (!named) throw new UserFacingError(`Avro: tipo desconhecido "${schema}"`)
    // Lazy lookup supports recursive types.
    return {
      dec: (r) => named.dec!(r),
      field: named.field ? { ...named.field } : { type: schema, kind: 'nested' },
    }
  }
  if (Array.isArray(schema)) {
    const branches = schema.map((s) => compile(s, ctx, ns))
    const nonNull = schema.map((s, i) => (s === 'null' ? -1 : i)).filter((i) => i >= 0)
    const field: Omit<Field, 'name'> =
      nonNull.length === 1
        ? { ...branches[nonNull[0]].field, nullable: schema.length > 1 }
        : { type: `union<${branches.map((b) => b.field.type).join(', ')}>`, kind: 'other', nullable: nonNull.length < schema.length }
    return {
      dec: (r) => {
        const i = r.int()
        const b = branches[i]
        if (!b) throw new Error('avro: invalid union index')
        return b.dec(r)
      },
      field,
    }
  }
  const s = schema as Record<string, unknown>
  const type = s.type as Schema
  const logical = s.logicalType as string | undefined

  if (typeof type === 'string' && PRIMITIVES.has(type)) {
    const base = primitive(type)
    if (logical) return logicalType(base, logical, s)
    return base
  }

  switch (type) {
    case 'record':
    case 'error': {
      const name = fullName(s.name as string, (s.namespace as string) ?? ns)
      const childNs = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : ns
      const entry: { schema: Record<string, unknown>; dec?: Decoder; field?: Field } = { schema: s }
      ctx.named.set(name, entry)
      const fields = (s.fields as { name: string; type: Schema; doc?: string }[]).map((f) => ({
        name: f.name,
        doc: f.doc,
        ...compile(f.type, ctx, childNs),
      }))
      const field: Field = {
        name,
        type: `record ${s.name}`,
        kind: 'nested',
        children: fields.map((f) => ({ name: f.name, ...f.field, meta: f.doc ? { doc: f.doc } : undefined })),
      }
      const names = fields.map((f) => f.name)
      const decs = fields.map((f) => f.dec)
      const dec: Decoder = (r) => {
        const o: Record<string, unknown> = {}
        for (let i = 0; i < decs.length; i++) o[names[i]] = decs[i](r)
        return o
      }
      entry.dec = dec
      entry.field = field
      return { dec, field }
    }
    case 'enum': {
      const name = fullName(s.name as string, (s.namespace as string) ?? ns)
      const symbols = s.symbols as string[]
      const dec: Decoder = (r) => symbols[r.int()] ?? null
      const field: Field = { name, type: `enum ${s.name}`, kind: 'string', meta: { symbols: symbols.join(', ') } }
      ctx.named.set(name, { schema: s, dec, field })
      return { dec, field }
    }
    case 'fixed': {
      const name = fullName(s.name as string, (s.namespace as string) ?? ns)
      const size = s.size as number
      let base: { dec: Decoder; field: Omit<Field, 'name'> } = {
        dec: (r) => r.bytes(size).slice(),
        field: { type: `fixed[${size}]`, kind: 'binary' },
      }
      if (logical) base = logicalType(base, logical, s, size)
      ctx.named.set(name, { schema: s, dec: base.dec, field: { name, ...base.field } })
      return base
    }
    case 'array': {
      const items = compile(s.items as Schema, ctx, ns)
      return {
        dec: (r) => {
          const out: unknown[] = []
          for (;;) {
            let n = r.int()
            if (n === 0) break
            if (n < 0) { n = -n; r.long() }
            for (let i = 0; i < n; i++) out.push(items.dec(r))
          }
          return out
        },
        field: { type: `array<${items.field.type}>`, kind: 'nested', children: [{ name: 'item', ...items.field }] },
      }
    }
    case 'map': {
      const values = compile(s.values as Schema, ctx, ns)
      return {
        dec: (r) => {
          const out: Record<string, unknown> = {}
          for (;;) {
            let n = r.int()
            if (n === 0) break
            if (n < 0) { n = -n; r.long() }
            for (let i = 0; i < n; i++) {
              const k = r.string()
              out[k] = values.dec(r)
            }
          }
          return out
        },
        field: { type: `map<string, ${values.field.type}>`, kind: 'nested', children: [{ name: 'value', ...values.field }] },
      }
    }
    default:
      // {"type": {"type": "..."}} or {"type": "SomeNamedType"}
      return compile(type, ctx, ns)
  }
}

function primitive(t: string): { dec: Decoder; field: Omit<Field, 'name'> } {
  const kind = (k: Kind) => k
  switch (t) {
    case 'null': return { dec: () => null, field: { type: 'null', kind: kind('other') } }
    case 'boolean': return { dec: (r) => r.byte() !== 0, field: { type: 'boolean', kind: 'boolean' } }
    case 'int': return { dec: (r) => r.int(), field: { type: 'int', kind: 'number' } }
    case 'long': return { dec: (r) => r.long(), field: { type: 'long', kind: 'number' } }
    case 'float': return { dec: (r) => r.float(), field: { type: 'float', kind: 'number' } }
    case 'double': return { dec: (r) => r.double(), field: { type: 'double', kind: 'number' } }
    case 'bytes': return { dec: (r) => r.bytes().slice(), field: { type: 'bytes', kind: 'binary' } }
    case 'string': return { dec: (r) => r.string(), field: { type: 'string', kind: 'string' } }
  }
  throw new Error('avro: unknown primitive ' + t)
}

function logicalType(
  base: { dec: Decoder; field: Omit<Field, 'name'> },
  logical: string,
  s: Record<string, unknown>,
  fixedSize?: number,
): { dec: Decoder; field: Omit<Field, 'name'> } {
  const raw = base.dec
  switch (logical) {
    case 'decimal': {
      const scale = (s.scale as number) ?? 0
      const read = fixedSize !== undefined ? (r: Reader) => r.bytes(fixedSize) : (r: Reader) => r.bytes()
      return {
        dec: (r) => decimalToString(read(r), scale),
        field: { type: `decimal(${s.precision}, ${scale})`, kind: 'number' },
      }
    }
    case 'date':
      return { dec: (r) => new Date((raw(r) as number) * DAY_MS), field: { type: 'date', kind: 'temporal', meta: { unit: 'date' } } }
    case 'time-millis':
      return { dec: (r) => timeString(raw(r) as number), field: { type: 'time[ms]', kind: 'temporal' } }
    case 'time-micros':
      return { dec: (r) => timeString(Number(raw(r)) / 1000), field: { type: 'time[us]', kind: 'temporal' } }
    case 'timestamp-millis':
    case 'local-timestamp-millis':
      return { dec: (r) => new Date(Number(raw(r))), field: { type: `${logical.replace('-millis', '')}[ms]`, kind: 'temporal' } }
    case 'timestamp-micros':
    case 'local-timestamp-micros':
      return { dec: (r) => new Date(Number(raw(r)) / 1000), field: { type: `${logical.replace('-micros', '')}[us]`, kind: 'temporal' } }
    case 'timestamp-nanos':
    case 'local-timestamp-nanos':
      return { dec: (r) => new Date(Number(raw(r)) / 1e6), field: { type: `${logical.replace('-nanos', '')}[ns]`, kind: 'temporal' } }
    case 'uuid':
      return { dec: raw, field: { type: 'uuid', kind: 'string' } }
    case 'duration':
      return {
        dec: (r) => {
          const b = r.bytes(12)
          const v = new DataView(b.buffer, b.byteOffset, 12)
          return { months: v.getUint32(0, true), days: v.getUint32(4, true), millis: v.getUint32(8, true) }
        },
        field: { type: 'duration', kind: 'nested' },
      }
  }
  return base
}

function readHeader(r: Reader) {
  if (r.buf[0] !== 0x4f || r.buf[1] !== 0x62 || r.buf[2] !== 0x6a || r.buf[3] !== 1) {
    throw new UserFacingError('Arquivo Avro inválido (assinatura "Obj\\x01" ausente).')
  }
  r.pos = 4
  const meta: Record<string, string> = {}
  for (;;) {
    let n = r.int()
    if (n === 0) break
    if (n < 0) { n = -n; r.long() }
    for (let i = 0; i < n; i++) {
      const k = r.string()
      meta[k] = utf8.decode(r.bytes())
    }
  }
  const sync = r.bytes(16).slice()
  return { meta, sync }
}

export async function readAvro(file: Blob, name: string): Promise<Dataset> {
  const buf = new Uint8Array(await file.arrayBuffer())
  const r = new Reader(buf)
  const { meta, sync } = readHeader(r)
  const schema = JSON.parse(meta['avro.schema']) as Schema
  const codec = meta['avro.codec'] || 'null'
  const ctx: Ctx = { named: new Map() }
  const { dec, field } = compile(schema, ctx)

  const isRecord = field.kind === 'nested' && field.children && String(field.type).startsWith('record')
  const columns: Field[] = isRecord ? field.children! : [{ name: 'value', ...field }]
  const names = columns.map((c) => c.name)

  const decompress = (data: Uint8Array): Uint8Array => {
    switch (codec) {
      case 'null': return data
      case 'deflate': return inflateRaw(data)
      case 'snappy': return snappy(data.subarray(0, data.length - 4))
      case 'zstandard': return zstd(data)
      default: throw new UserFacingError(`Codec Avro "${codec}" não é suportado.`)
    }
  }

  const rows: Row[] = []
  let blocks = 0
  let truncated = false
  while (!r.done) {
    const count = r.int()
    const size = r.int()
    const block = decompress(r.bytes(size))
    const marker = r.bytes(16)
    if (!marker.every((b, i) => b === sync[i])) throw new UserFacingError('Avro: marcador de sincronização inválido (arquivo corrompido).')
    blocks++
    const br = new Reader(block)
    for (let i = 0; i < count; i++) {
      const v = dec(br)
      rows.push(isRecord ? names.map((n) => (v as Record<string, unknown>)[n]) : [v])
      if (rows.length >= MAX_ROWS) { truncated = true; break }
    }
    if (truncated) break
  }

  let parsedSchema: unknown = schema
  try { parsedSchema = JSON.parse(meta['avro.schema']) } catch { /* keep */ }
  const userMeta = Object.fromEntries(Object.entries(meta).filter(([k]) => k !== 'avro.schema'))

  return {
    format: 'avro',
    formatLabel: 'Avro',
    fileName: name,
    fileSize: file.size,
    tables: [{
      name: typeof schema === 'object' && !Array.isArray(schema) && 'name' in schema ? String(schema.name) : 'registros',
      columns,
      rowCount: rows.length,
      rows,
      truncated: truncated ? { shown: rows.length, total: null } : undefined,
    }],
    metadata: {
      Codec: codec,
      Blocos: truncated ? `${blocks}+` : blocks,
      Registros: truncated ? `${rows.length}+` : rows.length,
      'Metadados do arquivo': userMeta,
      'Esquema Avro': parsedSchema,
    },
  }
}
