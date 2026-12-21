import { describe, expect, it } from 'vitest'
import tokens from '../../assets/tokens.json'
import { INK, INK_ORDER, InkEncoder, compositeChannel, type InkTokens } from '../../src/encode/InkEncoder'
import { lcg } from './helpers'

const W = 1600
const H = 1200
const enc = InkEncoder.fromDefaultTokens()
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')

describe('palettes', () => {
  it('driver palette is black, white, yellow, red, blue, green in pure RGB', () => {
    expect(INK_ORDER).toEqual(['black', 'paper', 'yellow', 'red', 'blue', 'green'])
    expect(hex(enc.driverPalette)).toBe('000000' + 'ffffff' + 'ffff00' + 'ff0000' + '0000ff' + '00ff00')
  })

  it('sim palette comes from tokens.json in the same order', () => {
    expect(hex(enc.simPalette)).toBe(
      INK_ORDER.map((n) => (tokens.inks[n].sim as string).slice(1).toLowerCase()).join(''),
    )
  })

  it('rejects malformed tokens', () => {
    const bad = structuredClone(tokens.inks) as InkTokens
    bad.red = { ...bad.red, sim: 'red' }
    expect(() => new InkEncoder(bad)).toThrow(/#RRGGBB/)
    const bad2 = structuredClone(tokens.inks) as InkTokens
    bad2.blue = { ...bad2.blue, driver_rgb: [0, 0, 256] }
    expect(() => new InkEncoder(bad2)).toThrow(/driver_rgb/)
  })
})

describe('compositeChannel (Pillow alpha_composite over opaque paper)', () => {
  it('is the identity at a = 255 and returns dst at a = 0', () => {
    for (let s = 0; s < 256; s++) {
      expect(compositeChannel(s, 243, 255)).toBe(s)
      expect(compositeChannel(s, 243, 0)).toBe(243)
    }
  })

  it('stays within 1 of the exact blend everywhere', () => {
    for (let a = 1; a < 255; a += 3) for (let s = 0; s < 256; s += 5) for (const d of [0, 20, 231, 240, 243, 255]) {
      const exact = (s * a + d * (255 - a)) / 255
      expect(Math.abs(compositeChannel(s, d, a) - exact)).toBeLessThanOrEqual(1)
    }
  })

  it('matches hand-computed Pillow values', () => {
    // black ink (0x14) at alpha 128 over paper red 0xF3: SHIFTFORDIV255(20*16384 + 243*16256 + 16384) >> 7
    expect(compositeChannel(0x14, 0xf3, 128)).toBe(131)
    expect(compositeChannel(0, 243, 128)).toBe(121) // 243 * 127 / 255 = 121.02
  })
})

describe('snap', () => {
  const small = InkEncoder.fromDefaultTokens({ width: 8, height: 1, snap: 'nearest' })
  const rgba = (...px: number[][]) => new Uint8Array(px.flat())

  it('maps every exact ink to itself and fully transparent pixels to paper', () => {
    const px = INK_ORDER.map((_, i) => [...small.simPalette.subarray(i * 3, i * 3 + 3), 255])
    const idx = small.snap(rgba(...px, [255, 0, 255, 0], [0, 0, 0, 0]), 8, 1)
    expect([...idx]).toEqual([0, 1, 2, 3, 4, 5, INK.paper, INK.paper])
  })

  const greys = rgba(
    [30, 30, 30, 255], //    dark AA grey -> black
    [232, 230, 224, 255], // light AA grey -> paper
    [128, 128, 128, 255], // mid grey: green is nearest in sim RGB (dist 9569 vs black 34992)
    [0x14, 0x14, 0x14, 128], // black ink at 50% coverage composites to (131,130,126) over paper -> green
    [0x14, 0x14, 0x14, 40], //  black at 16% coverage stays paper
    [0x14, 0x14, 0x14, 230], // black at 90% coverage is black
    [250, 250, 250, 255], // brighter than paper -> paper
    [5, 5, 5, 255], //       darker than black -> black
  )

  it("snap 'nearest' snaps anti-aliased greys by nearest sim RGB with no dithering", () => {
    expect([...small.snap(greys, 8, 1)]).toEqual([INK.black, INK.paper, INK.green, INK.green, INK.paper, INK.black, INK.paper, INK.black])
  })

  it("the default 'blend' keeps the same greys on the black-paper pair", () => {
    const blend = InkEncoder.fromDefaultTokens({ width: 8, height: 1 })
    expect(blend.snapMode).toBe('blend')
    // the two mid greys sit a hair on the black side of the black-paper midpoint (131.5, 130, 125.5)
    expect([...blend.snap(greys, 8, 1)]).toEqual([INK.black, INK.paper, INK.black, INK.black, INK.paper, INK.black, INK.paper, INK.black])
  })

  it('demultiplies premultiplied input (resvg pixels) before compositing', () => {
    const one = InkEncoder.fromDefaultTokens({ width: 3, height: 1 })
    const straight = one.snap(rgba([200, 40, 40, 100], [40, 70, 160, 200], [0x14, 0x14, 0x14, 128]), 3, 1)
    const pre = (r: number, g: number, b: number, a: number) => [r, g, b].map((c) => Math.round((c * a) / 255)).concat(a)
    const premul = one.snap(rgba(pre(200, 40, 40, 100), pre(40, 70, 160, 200), pre(0x14, 0x14, 0x14, 128)), 3, 1, {
      premultiplied: true,
    })
    expect([...premul]).toEqual([...straight])
  })

  it('breaks distance ties toward the lower index, like numpy argmin', () => {
    const inks = structuredClone(tokens.inks) as InkTokens
    inks.black.sim = '#000000'
    inks.paper.sim = '#020202'
    const tie = new InkEncoder(inks, { width: 1, height: 1, snap: 'nearest' })
    expect([...tie.snap(rgba([1, 1, 1, 255]), 1, 1)]).toEqual([INK.black])
    const blendTie = new InkEncoder(inks, { width: 1, height: 1 })
    expect([...blendTie.snap(rgba([1, 1, 1, 255]), 1, 1)]).toEqual([INK.black])
  })

  it('checks sizes', () => {
    expect(() => small.snap(new Uint8Array(31), 8, 1)).toThrow(/RGBA bytes/)
    expect(() => small.snap(new Uint8Array(32), 4, 2)).toThrow(/8x1/)
  })
})

describe('driverRgb', () => {
  it('writes each ink as its exact driver colour', () => {
    const e = InkEncoder.fromDefaultTokens({ width: 6, height: 1 })
    const idx = new Uint8Array([INK.black, INK.paper, INK.yellow, INK.red, INK.blue, INK.green])
    expect(hex(e.driverRgb(idx))).toBe('000000' + 'ffffff' + 'ffff00' + 'ff0000' + '0000ff' + '00ff00')
    expect([...e.simRgba(idx).subarray(0, 8)]).toEqual([0x14, 0x14, 0x14, 255, 0xf3, 0xf0, 0xe7, 255])
  })

  it('rejects indices that are not inks, and the wrong count', () => {
    const next = lcg(7)
    const idx = new Uint8Array(W * H).map(() => next() % 6)
    idx[123] = 6
    expect(() => enc.driverRgb(idx)).toThrow(/not 0..5/)
    expect(() => enc.driverRgb(new Uint8Array(10))).toThrow(/1920000/)
  })
})
