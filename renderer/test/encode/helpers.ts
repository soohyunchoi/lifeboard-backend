// Test helpers: PNG chunk splitter (checks every CRC, so tests can assert on IHDR/PLTE bytes) and a seeded PRNG.

import { crc32 } from '../../src/encode/png'

export interface PngChunk {
  type: string
  data: Uint8Array
}

export function pngChunks(png: Uint8Array): PngChunk[] {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG')
  const out: PngChunk[] = []
  let o = 8
  while (o < buf.length) {
    const len = buf.readUInt32BE(o)
    const type = buf.toString('latin1', o + 4, o + 8)
    const data = buf.subarray(o + 8, o + 8 + len)
    const crc = buf.readUInt32BE(o + 8 + len)
    if (crc32(buf.subarray(o + 4, o + 8 + len)) !== crc) throw new Error(`bad CRC on ${type}`)
    out.push({ type, data })
    o += 12 + len
  }
  return out
}

/** Deterministic PRNG so the "random" fixtures are the same every run. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s
  }
}
