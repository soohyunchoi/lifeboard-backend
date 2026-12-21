import * as zlib from 'node:zlib'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { crc32, encodeRgbPng } from '../../src/encode/png'
import { lcg, pngChunks } from './helpers'

describe('crc32', () => {
  it('matches the standard check value and zlib', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array(0))).toBe(0)
    const data = Buffer.from('surf dashboard frame')
    expect(crc32(data.subarray(8), crc32(data.subarray(0, 8)))).toBe(crc32(data))
    const zcrc = (zlib as unknown as { crc32?: (d: Uint8Array) => number }).crc32
    if (zcrc) expect(crc32(data)).toBe(zcrc(data))
  })
})

describe('encodeRgbPng', () => {
  it('round-trips random and flat RGB through pngjs (every filter type gets exercised)', () => {
    const w = 37
    const h = 23
    const next = lcg(42)
    const rgb = new Uint8Array(w * h * 3)
    for (let i = 0; i < rgb.length; i++) {
      const y = Math.floor(i / (w * 3))
      rgb[i] = y % 3 === 0 ? next() & 0xff : y % 3 === 1 ? (i * 5) & 0xff : 200 // noise, gradient, flat
    }
    const back = PNG.sync.read(encodeRgbPng(rgb, w, h))
    for (let p = 0; p < w * h; p++) {
      expect([...back.data.subarray(p * 4, p * 4 + 3)]).toEqual([...rgb.subarray(p * 3, p * 3 + 3)])
    }
  })
})
