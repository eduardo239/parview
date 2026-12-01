import { inflateRaw, lz4Block, snappy, zstd } from '../core/codecs'
import { MAX_ROWS, UserFacingError, type Dataset, type Field, type Kind, type Row } from '../core/types'
import { scaleBigInt } from './avro'

/* Dependency-free Apache ORC reader (spec v1, RLE v1 + v2, all common codecs). */

// ---------------------------------------------------------------- protobuf

type Msg = Map<number, (number | bigint | Uint8Array)[]>

function pbVarint(buf: Uint8Array, pos: { p: number }): number | bigint {
  let n = 0
  let shift = 0
  let b: number
  do {
    if (pos.p >= buf.length) throw new Error('orc: truncated protobuf')
    b = buf[pos.p++]
    if (shift >= 49) {
      let big = BigInt(n) + (BigInt(b & 0x7f) << BigInt(shift))
      shift += 7
      while (b & 0x80) {
        b = buf[pos.p++]
        big += BigInt(b & 0x7f) << BigInt(shift)
        shift += 7
      }
      return big
    }
    n += (b & 0x7f) * 2 ** shift
    shift += 7
  } while (b & 0x80)
  return n
}

function pbParse(buf: Uint8Array): Msg {
  const m: Msg = new Map()
  const pos = { p: 0 }
  while (pos.p < buf.length) {
    const key = Number(pbVarint(buf, pos))
    const field = Math.floor(key / 8)
    const wire = key & 7
    let v: number | bigint | Uint8Array
    if (wire === 0) v = pbVarint(buf, pos)
    else if (wire === 2) {
      const len = Number(pbVarint(buf, pos))
      v = buf.subarray(pos.p, pos.p + len)
      pos.p += len
    } else if (wire === 1) {
      v = buf.subarray(pos.p, pos.p + 8)
      pos.p += 8
    } else if (wire === 5) {
      v = buf.subarray(pos.p, pos.p + 4)
      pos.p += 4
    } else throw new Error('orc: unsupported protobuf wire type ' + wire)
    const arr = m.get(field)
    if (arr) arr.push(v)
    else m.set(field, [v])
  }
  return m
}

const num = (m: Msg, f: number, d = 0): number => {
  const v = m.get(f)?.[0]
  return v === undefined ? d : Number(v)
}
const msgs = (m: Msg, f: number): Msg[] => (m.get(f) ?? []).map((v) => pbParse(v as Uint8Array))
const str = (m: Msg, f: number): string | undefined => {
  const v = m.get(f)?.[0]
  return v instanceof Uint8Array ? utf8.decode(v) : undefined
}
const strs = (m: Msg, f: number): string[] => (m.get(f) ?? []).map((v) => utf8.decode(v as Uint8Array))
/** repeated uint32 that may be packed or not */
const uints = (m: Msg, f: number): number[] => {
  const out: number[] = []
  for (const v of m.get(f) ?? []) {
    if (v instanceof Uint8Array) {
      const pos = { p: 0 }
      while (pos.p < v.length) out.push(Number(pbVarint(v, pos)))
    } else out.push(Number(v))
  }
  return out
}

const utf8 = new TextDecoder()

// ---------------------------------------------------------------- compression

const COMPRESSION = ['NONE', 'ZLIB', 'SNAPPY', 'LZO', 'LZ4', 'ZSTD', 'BROTLI'] as const

function decompressStream(bytes: Uint8Array, kind: number, blockSize: number): Uint8Array {
  if (kind === 0) return bytes
  const parts: Uint8Array[] = []
  let total = 0
  let i = 0
  while (i < bytes.length) {
    if (i + 3 > bytes.length) throw new Error('orc: truncated compression header')
    const h = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16)
    i += 3
    const len = h >>> 1
    const chunk = bytes.subarray(i, i + len)
    i += len
    let out: Uint8Array
    if (h & 1) out = chunk
    else {
      switch (kind) {
        case 1: out = inflateRaw(chunk); break
        case 2: out = snappy(chunk); break
        case 4: out = lz4Block(chunk, undefined); break
        case 5: out = zstd(chunk); break
        default: throw new UserFacingError(`Compressão ORC ${COMPRESSION[kind] ?? kind} não suportada.`)
      }
      if (out.length > Math.max(blockSize, 1) * 2 && kind !== 5) {
        // sanity check only; zstd frames may legitimately exceed declared size
      }
    }
    parts.push(out)
    total += out.length
  }
  if (parts.length === 1) return parts[0]
  const res = new Uint8Array(total)
  let o = 0
  for (const p of parts) { res.set(p, o); o += p.length }
  return res
}

// ---------------------------------------------------------------- streams

class Bytes {
  p = 0
  constructor(readonly b: Uint8Array) {}
  get left() { return this.b.length - this.p }
  next(): number {
    if (this.p >= this.b.length) throw new Error('orc: unexpected end of stream')
    return this.b[this.p++]
  }
  /** unsigned varint as number|bigint */
  uvarint(): number | bigint {
    const pos = { p: this.p }
    const v = pbVarint(this.b, pos)
    this.p = pos.p
    return v
  }
}

type Int = number | bigint

const zigzag = (v: Int): Int => {
  if (typeof v === 'bigint') {
    const r = (v >> 1n) ^ -(v & 1n)
    const n = Number(r)
    return Number.isSafeInteger(n) ? n : r
  }
  return v % 2 === 0 ? v / 2 : -(v + 1) / 2
}

const add = (a: Int, b: Int): Int => {
  if (typeof a === 'number' && typeof b === 'number') {
    const s = a + b
    if (Number.isSafeInteger(s)) return s
  }
  const s = BigInt(a) + BigInt(b)
  const n = Number(s)
  return Number.isSafeInteger(n) ? n : BigInt.asIntN(64, s)
}

function byteRle(s: Bytes, count: number): Uint8Array {
  const out = new Uint8Array(count)
  let o = 0
  while (o < count) {
    const c = s.next()
    if (c < 128) {
      const v = s.next()
      const n = Math.min(c + 3, count - o)
      out.fill(v, o, o + n)
      o += n
    } else {
      const n = 256 - c
      for (let i = 0; i < n && o < count; i++) out[o++] = s.next()
    }
  }
  return out
}

function boolRle(s: Bytes, count: number): Uint8Array {
  const bytes = byteRle(s, Math.ceil(count / 8))
  const out = new Uint8Array(count)
  for (let i = 0; i < count; i++) out[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1
  return out
}

function intRleV1(s: Bytes, count: number, signed: boolean): Int[] {
  const out: Int[] = []
  while (out.length < count) {
    const c = s.next()
    if (c < 128) {
      const n = c + 3
      const delta = (s.next() << 24) >> 24
      let v = s.uvarint()
      if (signed) v = zigzag(v)
      for (let i = 0; i < n; i++) out.push(i === 0 ? v : (v = add(v, delta)))
    } else {
      const n = 256 - c
      for (let i = 0; i < n; i++) {
        const v = s.uvarint()
        out.push(signed ? zigzag(v) : v)
      }
    }
  }
  out.length = count
  return out
}

const WIDTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32, 40, 48, 56, 64]

function closestFixedBits(n: number): number {
  if (n === 0) return 1
  if (n <= 24) return n
  for (const w of [26, 28, 30, 32, 40, 48, 56, 64]) if (n <= w) return w
  return 64
}

/** Reads `n` big-endian bit-packed unsigned values of `width` bits. */
function readPacked(s: Bytes, n: number, width: number, out: Int[]) {
  let bitsLeft = 0
  let cur = 0
  for (let i = 0; i < n; i++) {
    if (width <= 48) {
      let v = 0
      let need = width
      while (need > 0) {
        if (bitsLeft === 0) { cur = s.next(); bitsLeft = 8 }
        const take = Math.min(need, bitsLeft)
        const bits = (cur >> (bitsLeft - take)) & ((1 << take) - 1)
        v = v * 2 ** take + bits
        bitsLeft -= take
        need -= take
      }
      out.push(v)
    } else {
      let v = 0n
      let need = width
      while (need > 0) {
        if (bitsLeft === 0) { cur = s.next(); bitsLeft = 8 }
        const take = Math.min(need, bitsLeft)
        const bits = (cur >> (bitsLeft - take)) & ((1 << take) - 1)
        v = (v << BigInt(take)) | BigInt(bits)
        bitsLeft -= take
        need -= take
      }
      const asNum = Number(v)
      out.push(Number.isSafeInteger(asNum) ? asNum : v)
    }
  }
}

function readBE(s: Bytes, bytes: number): Int {
  if (bytes <= 6) {
    let v = 0
    for (let i = 0; i < bytes; i++) v = v * 256 + s.next()
    return v
  }
  let v = 0n
  for (let i = 0; i < bytes; i++) v = (v << 8n) | BigInt(s.next())
  const n = Number(v)
  return Number.isSafeInteger(n) ? n : v
}

function intRleV2(s: Bytes, count: number, signed: boolean): Int[] {
  const out: Int[] = []
  while (out.length < count) {
    const h = s.next()
    const enc = h >> 6
    if (enc === 0) {
      // SHORT_REPEAT
      const w = ((h >> 3) & 7) + 1
      const n = (h & 7) + 3
      let v = readBE(s, w)
      if (signed) v = zigzag(v)
      for (let i = 0; i < n; i++) out.push(v)
    } else if (enc === 1) {
      // DIRECT
      const w = WIDTHS[(h >> 1) & 0x1f]
      const n = (((h & 1) << 8) | s.next()) + 1
      const vals: Int[] = []
      readPacked(s, n, w, vals)
      for (const v of vals) out.push(signed ? zigzag(v) : v)
    } else if (enc === 2) {
      // PATCHED_BASE
      const w = WIDTHS[(h >> 1) & 0x1f]
      const n = (((h & 1) << 8) | s.next()) + 1
      const b2 = s.next()
      const bw = ((b2 >> 5) & 7) + 1
      const pw = WIDTHS[b2 & 0x1f]
      const b3 = s.next()
      const pgw = ((b3 >> 5) & 7) + 1
      const pll = b3 & 0x1f
      let base: Int = readBE(s, bw)
      const signBit = 2 ** (bw * 8 - 1)
      if (typeof base === 'number') {
        if (base >= signBit) base = -(base - signBit)
      } else {
        const sb = 1n << BigInt(bw * 8 - 1)
        if (base & sb) base = -(base & ~sb)
      }
      const data: Int[] = []
      readPacked(s, n, w, data)
      const patches: Int[] = []
      readPacked(s, pll, closestFixedBits(pgw + pw), patches)
      let idx = 0
      for (const p of patches) {
        const pb = BigInt(p)
        const gap = Number(pb >> BigInt(pw))
        const patch = pb & ((1n << BigInt(pw)) - 1n)
        idx += gap
        if (gap === 255 && patch === 0n) continue
        const val = BigInt(data[idx]) | (patch << BigInt(w))
        const asNum = Number(val)
        data[idx] = Number.isSafeInteger(asNum) ? asNum : val
      }
      for (const d of data) out.push(add(base, d))
    } else {
      // DELTA
      const code = (h >> 1) & 0x1f
      const w = code === 0 ? 0 : WIDTHS[code]
      const n = (((h & 1) << 8) | s.next()) + 1
      let base = s.uvarint()
      if (signed) base = zigzag(base)
      const deltaBase = zigzag(s.uvarint())
      out.push(base)
      if (n > 1) {
        let v = add(base, deltaBase)
        out.push(v)
        if (w === 0) {
          for (let i = 2; i < n; i++) out.push((v = add(v, deltaBase)))
        } else {
          const deltas: Int[] = []
          readPacked(s, n - 2, w, deltas)
          const negative = typeof deltaBase === 'bigint' ? deltaBase < 0n : deltaBase < 0
          for (const d of deltas) out.push((v = add(v, negative ? (typeof d === 'bigint' ? -d : -d) : d)))
        }
      }
    }
  }
  out.length = count
  return out
}

// ---------------------------------------------------------------- types

const enum TK {
  BOOLEAN = 0, BYTE, SHORT, INT, LONG, FLOAT, DOUBLE, STRING, BINARY, TIMESTAMP,
  LIST, MAP, STRUCT, UNION, DECIMAL, DATE, VARCHAR, CHAR, TIMESTAMP_INSTANT,
}

interface OrcType {
  kind: number
  subtypes: number[]
  fieldNames: string[]
  maxLength: number
  precision: number
  scale: number
}

const KIND_NAMES = ['boolean', 'tinyint', 'smallint', 'int', 'bigint', 'float', 'double', 'string', 'binary', 'timestamp',
  'list', 'map', 'struct', 'union', 'decimal', 'date', 'varchar', 'char', 'timestamp with local time zone']

function typeName(types: OrcType[], id: number): string {
  const t = types[id]
  switch (t.kind) {
    case TK.LIST: return `list<${typeName(types, t.subtypes[0])}>`
    case TK.MAP: return `map<${typeName(types, t.subtypes[0])}, ${typeName(types, t.subtypes[1])}>`
    case TK.STRUCT: return `struct<${t.subtypes.map((s, i) => `${t.fieldNames[i]}: ${typeName(types, s)}`).join(', ')}>`
    case TK.UNION: return `uniontype<${t.subtypes.map((s) => typeName(types, s)).join(', ')}>`
    case TK.DECIMAL: return `decimal(${t.precision}, ${t.scale})`
    case TK.VARCHAR: return `varchar(${t.maxLength})`
    case TK.CHAR: return `char(${t.maxLength})`
  }
  return KIND_NAMES[t.kind] ?? `kind${t.kind}`
}

function kindOf(k: number): Kind {
  if (k <= TK.DOUBLE && k !== TK.BOOLEAN) return 'number'
  switch (k) {
    case TK.BOOLEAN: return 'boolean'
    case TK.STRING: case TK.VARCHAR: case TK.CHAR: return 'string'
    case TK.BINARY: return 'binary'
    case TK.TIMESTAMP: case TK.TIMESTAMP_INSTANT: case TK.DATE: return 'temporal'
    case TK.DECIMAL: return 'number'
  }
  return 'nested'
}

function toField(types: OrcType[], id: number, name: string): Field {
  const t = types[id]
  const f: Field = { name, type: typeName(types, id), kind: kindOf(t.kind), nullable: true }
  if (t.kind === TK.STRUCT) f.children = t.subtypes.map((s, i) => toField(types, s, t.fieldNames[i]))
  else if (t.kind === TK.LIST) f.children = [toField(types, t.subtypes[0], 'item')]
  else if (t.kind === TK.MAP) f.children = [toField(types, t.subtypes[0], 'key'), toField(types, t.subtypes[1], 'value')]
  else if (t.kind === TK.UNION) f.children = t.subtypes.map((s, i) => toField(types, s, `tag${i}`))
  return f
}

// ---------------------------------------------------------------- stripe decoding

const S = { PRESENT: 0, DATA: 1, LENGTH: 2, DICTIONARY_DATA: 3, SECONDARY: 5 }
const ORC_EPOCH = 1420070400 // 2015-01-01T00:00:00Z

class StripeReader {
  constructor(
    readonly types: OrcType[],
    readonly streams: Map<string, Uint8Array>,
    readonly encodings: { kind: number; dictSize: number }[],
  ) {}

  private stream(col: number, kind: number): Bytes | null {
    const b = this.streams.get(`${col}:${kind}`)
    return b ? new Bytes(b) : null
  }
  private ints(col: number, kind: number, count: number, signed: boolean): Int[] {
    const s = this.stream(col, kind)
    if (!s) throw new Error(`orc: missing stream ${kind} for column ${col}`)
    const enc = this.encodings[col]?.kind ?? 0
    return enc >= 2 ? intRleV2(s, count, signed) : intRleV1(s, count, signed)
  }

  /** Reads `count` slots for column `col` (nulls included). */
  read(col: number, count: number): unknown[] {
    const t = this.types[col]
    const presentS = this.stream(col, S.PRESENT)
    const present = presentS ? boolRle(presentS, count) : null
    let nonNull = count
    if (present) { nonNull = 0; for (let i = 0; i < count; i++) nonNull += present[i] }
    const values = this.readValues(col, t, nonNull)
    if (!present) return values
    const out = new Array(count)
    let j = 0
    for (let i = 0; i < count; i++) out[i] = present[i] ? values[j++] : null
    return out
  }

  private readValues(col: number, t: OrcType, n: number): unknown[] {
    if (n === 0) return []
    switch (t.kind) {
      case TK.BOOLEAN: {
        const s = this.stream(col, S.DATA)!
        return Array.from(boolRle(s, n), (b) => b === 1)
      }
      case TK.BYTE: {
        const s = this.stream(col, S.DATA)!
        return Array.from(byteRle(s, n), (b) => (b << 24) >> 24)
      }
      case TK.SHORT: case TK.INT: case TK.LONG:
        return this.ints(col, S.DATA, n, true)
      case TK.FLOAT: case TK.DOUBLE: {
        const s = this.stream(col, S.DATA)!
        const size = t.kind === TK.FLOAT ? 4 : 8
        const view = new DataView(s.b.buffer, s.b.byteOffset, s.b.byteLength)
        const out = new Array(n)
        for (let i = 0; i < n; i++) out[i] = size === 4 ? view.getFloat32(i * 4, true) : view.getFloat64(i * 8, true)
        return out
      }
      case TK.STRING: case TK.VARCHAR: case TK.CHAR: case TK.BINARY: {
        const binary = t.kind === TK.BINARY
        const enc = this.encodings[col]?.kind ?? 0
        if (enc === 1 || enc === 3) {
          const dictSize = this.encodings[col].dictSize
          const lens = dictSize ? this.ints(col, S.LENGTH, dictSize, false) : []
          const blob = this.stream(col, S.DICTIONARY_DATA)?.b ?? new Uint8Array(0)
          const dict: unknown[] = []
          let off = 0
          for (const l of lens) {
            const b = blob.subarray(off, off + Number(l))
            dict.push(binary ? b.slice() : utf8.decode(b))
            off += Number(l)
          }
          return this.ints(col, S.DATA, n, false).map((i) => dict[Number(i)])
        }
        const lens = this.ints(col, S.LENGTH, n, false)
        const blob = this.stream(col, S.DATA)?.b ?? new Uint8Array(0)
        const out = new Array(n)
        let off = 0
        for (let i = 0; i < n; i++) {
          const l = Number(lens[i])
          const b = blob.subarray(off, off + l)
          out[i] = binary ? b.slice() : utf8.decode(b)
          off += l
        }
        return out
      }
      case TK.DATE:
        return this.ints(col, S.DATA, n, true).map((d) => new Date(Number(d) * 86_400_000))
      case TK.TIMESTAMP: case TK.TIMESTAMP_INSTANT: {
        const secs = this.ints(col, S.DATA, n, true)
        const nanosRaw = this.ints(col, S.SECONDARY, n, false)
        const out = new Array(n)
        for (let i = 0; i < n; i++) {
          const raw = Number(nanosRaw[i])
          const z = raw & 7
          let nanos = Math.floor(raw / 8)
          if (z) nanos *= 10 ** (z + 1)
          let sec = Number(secs[i]) + ORC_EPOCH
          if (sec < 0 && nanos > 999_999) sec -= 1
          out[i] = new Date(sec * 1000 + Math.floor(nanos / 1e6))
        }
        return out
      }
      case TK.DECIMAL: {
        const s = this.stream(col, S.DATA)!
        const scales = this.ints(col, S.SECONDARY, n, true)
        const out = new Array(n)
        for (let i = 0; i < n; i++) {
          // unbounded zig-zag varint
          let v = 0n
          let shift = 0n
          let b: number
          do { b = s.next(); v |= BigInt(b & 0x7f) << shift; shift += 7n } while (b & 0x80)
          v = (v >> 1n) ^ -(v & 1n)
          out[i] = scaleBigInt(v, Number(scales[i]))
        }
        return out
      }
      case TK.STRUCT: {
        const children = t.subtypes.map((c) => this.read(c, n))
        const out = new Array(n)
        for (let i = 0; i < n; i++) {
          const o: Record<string, unknown> = {}
          t.fieldNames.forEach((name, k) => (o[name] = children[k][i]))
          out[i] = o
        }
        return out
      }
      case TK.LIST: {
        const lens = this.ints(col, S.LENGTH, n, false).map(Number)
        const total = lens.reduce((a, b) => a + b, 0)
        const items = this.read(t.subtypes[0], total)
        const out = new Array(n)
        let off = 0
        for (let i = 0; i < n; i++) { out[i] = items.slice(off, off + lens[i]); off += lens[i] }
        return out
      }
      case TK.MAP: {
        const lens = this.ints(col, S.LENGTH, n, false).map(Number)
        const total = lens.reduce((a, b) => a + b, 0)
        const keys = this.read(t.subtypes[0], total)
        const vals = this.read(t.subtypes[1], total)
        const out = new Array(n)
        let off = 0
        for (let i = 0; i < n; i++) {
          const o: Record<string, unknown> = {}
          for (let k = 0; k < lens[i]; k++) o[String(keys[off + k])] = vals[off + k]
          out[i] = o
          off += lens[i]
        }
        return out
      }
      case TK.UNION: {
        const tags = byteRle(this.stream(col, S.DATA)!, n)
        const counts = t.subtypes.map((_, k) => tags.reduce((a, tg) => a + (tg === k ? 1 : 0), 0))
        const children = t.subtypes.map((c, k) => this.read(c, counts[k]))
        const idx = t.subtypes.map(() => 0)
        return Array.from(tags, (tg) => children[tg][idx[tg]++])
      }
    }
    throw new UserFacingError(`Tipo ORC ${KIND_NAMES[t.kind] ?? t.kind} não suportado.`)
  }
}

// ---------------------------------------------------------------- file

export async function readOrc(file: Blob, name: string): Promise<Dataset> {
  const buf = new Uint8Array(await file.arrayBuffer())
  if (buf.length < 4 || utf8.decode(buf.subarray(0, 3)) !== 'ORC') throw new UserFacingError('Arquivo ORC inválido.')
  const psLen = buf[buf.length - 1]
  const psStart = buf.length - 1 - psLen
  const ps = pbParse(buf.subarray(psStart, buf.length - 1))
  const footerLen = num(ps, 1)
  const compression = num(ps, 2)
  const blockSize = num(ps, 3, 256 * 1024)
  const version = uints(ps, 4)
  const footerBytes = decompressStream(buf.subarray(psStart - footerLen, psStart), compression, blockSize)
  const footer = pbParse(footerBytes)

  const types: OrcType[] = msgs(footer, 4).map((m) => ({
    kind: num(m, 1),
    subtypes: uints(m, 2),
    fieldNames: strs(m, 3),
    maxLength: num(m, 4),
    precision: num(m, 5),
    scale: num(m, 6),
  }))
  const stripes = msgs(footer, 3).map((m) => ({
    offset: num(m, 1),
    indexLength: num(m, 2),
    dataLength: num(m, 3),
    footerLength: num(m, 4),
    rows: num(m, 5),
  }))
  const totalRows = num(footer, 6)
  const userMeta: Record<string, string> = {}
  for (const m of msgs(footer, 5)) {
    const k = str(m, 1) ?? ''
    const v = m.get(2)?.[0]
    userMeta[k] = v instanceof Uint8Array ? utf8.decode(v) : ''
  }

  const root = types[0]
  const isStruct = root?.kind === TK.STRUCT
  const columns: Field[] = isStruct
    ? root.subtypes.map((s, i) => toField(types, s, root.fieldNames[i]))
    : [toField(types, 0, 'value')]

  const rows: Row[] = []
  let truncated = false
  let timezone: string | undefined
  for (const st of stripes) {
    const sfBytes = decompressStream(
      buf.subarray(st.offset + st.indexLength + st.dataLength, st.offset + st.indexLength + st.dataLength + st.footerLength),
      compression, blockSize,
    )
    const sf = pbParse(sfBytes)
    timezone ??= str(sf, 3)
    const streams = new Map<string, Uint8Array>()
    let off = st.offset
    for (const s of msgs(sf, 1)) {
      const kind = num(s, 1)
      const col = num(s, 2)
      const len = num(s, 3)
      if (kind <= 5) streams.set(`${col}:${kind}`, decompressStream(buf.subarray(off, off + len), compression, blockSize))
      off += len
    }
    const encodings = msgs(sf, 2).map((m) => ({ kind: num(m, 1), dictSize: num(m, 2) }))
    const reader = new StripeReader(types, streams, encodings)
    const take = Math.min(st.rows, MAX_ROWS - rows.length)
    if (isStruct) {
      const cols = root.subtypes.map((c) => reader.read(c, st.rows))
      for (let i = 0; i < take; i++) rows.push(cols.map((c) => c[i]))
    } else {
      const vals = reader.read(0, st.rows)
      for (let i = 0; i < take; i++) rows.push([vals[i]])
    }
    if (rows.length >= MAX_ROWS && totalRows > rows.length) { truncated = true; break }
  }

  const writers = ['ORC Java', 'ORC C++', 'Presto', 'Scritchley Go', 'Trino', 'CUDF']
  return {
    format: 'orc',
    formatLabel: 'ORC',
    fileName: name,
    fileSize: file.size,
    tables: [{
      name: 'linhas',
      columns,
      rowCount: rows.length,
      rows,
      truncated: truncated ? { shown: rows.length, total: totalRows } : undefined,
    }],
    metadata: {
      'Versão do formato': version.join('.'),
      Compressão: COMPRESSION[compression] ?? compression,
      'Tamanho do bloco de compressão': blockSize,
      Linhas: totalRows,
      Stripes: stripes.length,
      'Passo do índice de linhas': num(footer, 8),
      Escritor: writers[num(footer, 9, -1)] ?? num(footer, 9, -1),
      'Fuso horário do escritor': timezone ?? '—',
      'Detalhe das stripes': stripes.map((s, i) => ({ stripe: i, offset: s.offset, linhas: s.rows, dados: s.dataLength })),
      'Metadados do usuário': userMeta,
    },
  }
}
