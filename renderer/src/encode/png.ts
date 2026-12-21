// Minimal truecolour PNG writer built on node:zlib: per-scanline adaptive filtering keeps flat UI frames small, and
// the output is a pure function of the pixels (no timestamps or other metadata chunks), so equal frames are equal
// bytes.
// Spec: https://www.w3.org/TR/png-3/ (IHDR, PLTE, IDAT, IEND; scanline filters; CRC-32 over type + data).

import { deflateSync } from 'node:zlib'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/**
 * zlib/PNG CRC-32 (polynomial 0xEDB88320). Start with crc = 0 and feed the result back in to continue.
 * Same function as zlib.crc32 (Node >= 20.15) and the fugleramme firmware's fuglefeed_crc32.
 */
export function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  out.set(data, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

function ihdr(width: number, height: number, bitDepth: number, colorType: number): Buffer {
  const b = Buffer.alloc(13)
  b.writeUInt32BE(width, 0)
  b.writeUInt32BE(height, 4)
  b[8] = bitDepth
  b[9] = colorType
  b[10] = 0 // compression: deflate
  b[11] = 0 // filter method 0
  b[12] = 0 // no interlace
  return b
}

function assertDims(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`bad PNG size ${width}x${height}`)
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/**
 * Truecolour PNG (colour type 2, 8 bits per channel) from packed RGB. Each scanline gets whichever of the five filters
 * gives the smallest sum of absolute (signed) residuals, the usual libpng heuristic; flat UI colours compress well.
 */
export function encodeRgbPng(rgb: Uint8Array, width: number, height: number, level = 6): Buffer {
  assertDims(width, height)
  const stride = width * 3
  if (rgb.length !== stride * height) throw new RangeError(`expected ${stride * height} RGB bytes, got ${rgb.length}`)

  const raw = Buffer.alloc((stride + 1) * height)
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride))
  for (let y = 0; y < height; y++) {
    const cur = rgb.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? rgb.subarray((y - 1) * stride, y * stride) : null
    let best = 0
    let bestScore = Infinity
    for (let f = 0; f < 5; f++) {
      const out = candidates[f]
      let score = 0
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? cur[i - 3] : 0
        const b = prev ? prev[i] : 0
        const c = prev && i >= 3 ? prev[i - 3] : 0
        const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c)
        const v = (cur[i] - pred) & 0xff
        out[i] = v
        score += v < 128 ? v : 256 - v
        if (score >= bestScore) break
      }
      if (score < bestScore) {
        bestScore = score
        best = f
      }
    }
    // Losing filters may have stopped early, but the winner's candidate row always ran to the end, so it is complete.
    const row = y * (stride + 1)
    raw[row] = best
    raw.set(candidates[best], row + 1)
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr(width, height, 8, 2)),
    chunk('IDAT', deflateSync(raw, { level })),
    chunk('IEND', new Uint8Array(0)),
  ])
}
