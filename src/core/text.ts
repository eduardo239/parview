import { gunzip } from './codecs'

/** Decodes text as UTF-8, falling back to Windows-1252 (common for Brazilian CSVs). */
export async function readText(file: Blob, name: string): Promise<{ text: string; encoding: string }> {
  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer())
  if (/\.(gz|gzip)$/i.test(name) || (bytes[0] === 0x1f && bytes[1] === 0x8b)) bytes = gunzip(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16 LE' }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16 BE' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes), encoding: 'UTF-8' }
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'Windows-1252' }
  }
}
