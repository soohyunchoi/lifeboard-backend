// SnapMode 'blend' (the default): anti-aliased edges between two inks snap to one of those two inks, never to a third.
// 'nearest' stays selectable and keeps make_inky_png.py parity (test/encode/golden.test.ts).

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import tokens from '../../assets/tokens.json'
import { DEFAULT_SNAP_MODE, INK, INK_ORDER, InkEncoder, parseSnapMode, type InkName, type InkTokens } from '../../src/encode/InkEncoder'

const inks = tokens.inks as InkTokens
const sim = (name: InkName): [number, number, number] => {
  const h = inks[name].sim
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}
const mix = (a: InkName, b: InkName, t: number) => sim(a).map((v, i) => Math.round(v + (sim(b)[i] - v) * t)) as [number, number, number]

function snapOne(enc: InkEncoder, rgb: readonly number[]): number {
  return enc.snap(new Uint8Array([rgb[0], rgb[1], rgb[2], 255]), 1, 1)[0]
}

const tiny = { width: 1, height: 1 }
const nearest = InkEncoder.fromDefaultTokens({ ...tiny, snap: 'nearest' })
const blend = InkEncoder.fromDefaultTokens(tiny)

describe("SnapMode 'blend'", () => {
  it("is the default; 'nearest' stays selectable", () => {
    expect(DEFAULT_SNAP_MODE).toBe('blend')
    expect(InkEncoder.fromDefaultTokens().snapMode).toBe('blend')
    expect(InkEncoder.fromDefaultTokens({ snap: 'nearest' }).snapMode).toBe('nearest')
    expect(() => InkEncoder.fromDefaultTokens({ snap: 'dither' as never })).toThrow(/unknown snap mode/)
  })

  it('reproduces the fringe problem it exists for: nearest turns mid-way text edges into a third ink', () => {
    expect(INK_ORDER[snapOne(nearest, mix('black', 'paper', 0.5))]).toBe('green')
    expect(INK_ORDER[snapOne(nearest, mix('black', 'yellow', 0.5))]).toBe('red')
  })

  it('snaps every blend of two inks to one of those two inks', () => {
    for (const a of INK_ORDER) {
      for (const b of INK_ORDER) {
        if (a === b) continue
        for (let k = 1; k < 16; k++) {
          const t = k / 16
          const got = INK_ORDER[snapOne(blend, mix(a, b, t))]
          expect([a, b], `${a}→${b} at ${t}`).toContain(got)
          // and to the nearer end: clearly past the middle means the other ink
          if (t < 0.4) expect(got, `${a}→${b} at ${t}`).toBe(a)
          if (t > 0.6) expect(got, `${a}→${b} at ${t}`).toBe(b)
        }
      }
    }
  })

  it('maps every exact ink to itself, and transparent pixels to paper', () => {
    for (const name of INK_ORDER) expect(INK_ORDER[snapOne(blend, sim(name))]).toBe(name)
    expect(blend.snap(new Uint8Array([0, 0, 0, 0]), 1, 1)[0]).toBe(INK.paper)
  })

  it('leaves colours far from every ink pair to nearest-ink snapping', () => {
    // pure magenta is not a blend of any two of these inks
    const rgb = [255, 0, 255]
    expect(snapOne(blend, rgb)).toBe(snapOne(nearest, rgb))
  })

  it('handles a whole image with anti-aliased edges', () => {
    const w = 64
    const h = 4
    const rgba = new Uint8Array(w * h * 4)
    for (let x = 0; x < w; x++) {
      const c = mix('black', 'paper', x / (w - 1))
      for (let y = 0; y < h; y++) rgba.set([...c, 255], (y * w + x) * 4)
    }
    const idx = InkEncoder.fromDefaultTokens({ width: w, height: h, snap: 'blend' }).snap(rgba, w, h)
    expect(new Set(idx)).toEqual(new Set([INK.black, INK.paper]))
  })
})

describe('blend on a real Figma export (v04 model run)', () => {
  const png = PNG.sync.read(
    readFileSync(fileURLToPath(new URL('../golden/v04-model-run-figma-export-2026-12-19.png', import.meta.url))),
  )
  const size = { width: png.width, height: png.height }
  const near = InkEncoder.fromDefaultTokens({ ...size, snap: 'nearest' }).snap(png.data, png.width, png.height)
  const bl = InkEncoder.fromDefaultTokens(size).snap(png.data, png.width, png.height)
  const [k, p] = [sim('black'), sim('paper')]
  const v = p.map((c, i) => c - k[i])
  const len2 = v.reduce((a, c) => a + c * c, 0)
  /** pixels whose colour is a black-paper blend (anti-aliased black text on paper), strictly between the inks */
  const blackPaperEdges: number[] = []
  for (let i = 0; i < near.length; i++) {
    const rgb = [png.data[i * 4], png.data[i * 4 + 1], png.data[i * 4 + 2]]
    if (png.data[i * 4 + 3] !== 255) continue
    const t = rgb.reduce((a, c, j) => a + (c - k[j]) * v[j], 0) / len2
    if (t <= 0.02 || t >= 0.98) continue
    const d2 = rgb.reduce((a, c, j) => a + (c - (k[j] + t * v[j])) ** 2, 0)
    if (d2 <= 36) blackPaperEdges.push(i)
  }

  it('nearest gives black text green and yellow fringes; blend gives none', () => {
    expect(blackPaperEdges.length).toBeGreaterThan(10_000)
    const third = (idx: Uint8Array) => blackPaperEdges.filter((i) => idx[i] !== INK.black && idx[i] !== INK.paper).length
    expect(third(near)).toBeGreaterThan(5_000)
    expect(third(bl)).toBe(0)
  })

  it('changes nothing but edges: every exact-ink pixel snaps the same in both modes', () => {
    const pal = InkEncoder.fromDefaultTokens().simPalette
    let checked = 0
    for (let i = 0; i < near.length; i++) {
      const o = i * 4
      for (let j = 0; j < 6; j++) {
        if (png.data[o] === pal[j * 3] && png.data[o + 1] === pal[j * 3 + 1] && png.data[o + 2] === pal[j * 3 + 2] && png.data[o + 3] === 255) {
          checked++
          if (bl[i] !== near[i]) throw new Error(`exact ink at pixel ${i} changed`)
        }
      }
    }
    expect(checked).toBeGreaterThan(1_000_000)
  })
})

describe('INK_SNAP wiring', () => {
  it('parses the setting, defaulting to blend', () => {
    expect(parseSnapMode(undefined)).toBe('blend')
    expect(parseSnapMode('nearest')).toBe('nearest')
    expect(parseSnapMode(' Nearest ')).toBe('nearest')
    expect(parseSnapMode('blend')).toBe('blend')
    expect(parseSnapMode('bogus')).toBe('blend')
  })
})
