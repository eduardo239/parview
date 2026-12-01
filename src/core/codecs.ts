import { inflateSync, unzlibSync, gunzipSync } from 'fflate'
import { decompress as zstdDecompress } from 'fzstd'
import { snappyUncompress } from 'hyparquet'

/** Upper bound for any single decompressed buffer (defence against decompression bombs). */
export const MAX_DECOMPRESSED = 1024 * 1024 * 1024

export function inflateRaw(input: Uint8Array): Uint8Array {
  return inflateSync(input)
}

export function inflateZlib(input: Uint8Array): Uint8Array {
  return unzlibSync(input)
}

export function gunzip(input: Uint8Array): Uint8Array {
  return gunzipSync(input)
}

export function zstd(input: Uint8Array): Uint8Array {
  return zstdDecompress(input)
}

function readVarint(input: Uint8Array): [value: number, bytes: number] {
  let value = 0
  let shift = 0
  let i = 0
  for (;;) {
    if (i >= input.length || i > 4) throw new Error('snappy: invalid length header')
    const b = input[i++]
    value += (b & 0x7f) * 2 ** shift
    if (!(b & 0x80)) break
    shift += 7
  }
  return [value, i]
}

/** Raw snappy block (length-prefixed). */
export function snappy(input: Uint8Array): Uint8Array {
  const [length] = readVarint(input)
  if (length > MAX_DECOMPRESSED) throw new Error('snappy: block too large')
  const out = new Uint8Array(length)
  snappyUncompress(input, out)
  return out
}

/**
 * LZ4 raw block decoder. When `expected` is unknown the output grows as needed.
 */
export function lz4Block(input: Uint8Array, expected?: number): Uint8Array {
  let out = new Uint8Array(expected ?? Math.max(64, input.length * 4))
  let o = 0
  let i = 0
  const ensure = (n: number) => {
    if (o + n <= out.length) return
    if (expected !== undefined) throw new Error('lz4: output overflow')
    let size = out.length * 2
    while (size < o + n) size *= 2
    if (size > MAX_DECOMPRESSED) throw new Error('lz4: block too large')
    const next = new Uint8Array(size)
    next.set(out.subarray(0, o))
    out = next
  }
  while (i < input.length) {
    const token = input[i++]
    let lit = token >>> 4
    if (lit === 15) {
      let b
      do { b = input[i++]; lit += b } while (b === 255 && i < input.length)
    }
    ensure(lit)
    out.set(input.subarray(i, i + lit), o)
    i += lit
    o += lit
    if (i >= input.length) break
    const offset = input[i] | (input[i + 1] << 8)
    i += 2
    if (offset === 0 || offset > o) throw new Error('lz4: invalid offset')
    let len = token & 15
    if (len === 15) {
      let b
      do { b = input[i++]; len += b } while (b === 255 && i < input.length)
    }
    len += 4
    ensure(len)
    let from = o - offset
    for (let k = 0; k < len; k++) out[o++] = out[from++]
  }
  return expected !== undefined && o === out.length ? out : out.slice(0, o)
}

/** LZ4 frame format (used by Arrow IPC / Feather v2). */
export function lz4Frame(input: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = []
  let total = 0
  let i = 0
  while (i < input.length) {
    const magic = (input[i] | (input[i + 1] << 8) | (input[i + 2] << 16) | (input[i + 3] << 24)) >>> 0
    i += 4
    if ((magic & 0xfffffff0) === 0x184d2a50) {
      // skippable frame
      const size = (input[i] | (input[i + 1] << 8) | (input[i + 2] << 16) | (input[i + 3] << 24)) >>> 0
      i += 4 + size
      continue
    }
    if (magic !== 0x184d2204) throw new Error('lz4: invalid frame magic')
    const flg = input[i++]
    const bd = input[i++]
    const blockChecksum = (flg >> 4) & 1
    const contentSize = (flg >> 3) & 1
    const contentChecksum = (flg >> 2) & 1
    const dictId = flg & 1
    const maxBlock = [0, 0, 0, 0, 64 << 10, 256 << 10, 1 << 20, 4 << 20][(bd >> 4) & 7] || 4 << 20
    if (contentSize) i += 8
    if (dictId) i += 4
    i += 1 // header checksum
    for (;;) {
      const raw = (input[i] | (input[i + 1] << 8) | (input[i + 2] << 16) | (input[i + 3] << 24)) >>> 0
      i += 4
      if (raw === 0) break
      const size = raw & 0x7fffffff
      const block = input.subarray(i, i + size)
      i += size
      const data = raw & 0x80000000 ? block.slice() : lz4Block(block)
      if (data.length > maxBlock) throw new Error('lz4: block exceeds declared size')
      parts.push(data)
      total += data.length
      if (total > MAX_DECOMPRESSED) throw new Error('lz4: output too large')
      if (blockChecksum) i += 4
    }
    if (contentChecksum) i += 4
  }
  const out = new Uint8Array(total)
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}
