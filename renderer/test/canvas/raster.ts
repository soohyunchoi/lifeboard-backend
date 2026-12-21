import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { canvasFontPaths } from '../../src/template/canvas/assets'
import { INK } from '../../src/template/canvas/ink'

/** RGBA image buffer. */
export interface Rgba {
  width: number
  height: number
  data: Uint8Array
}

export const GOLDEN = fileURLToPath(new URL('../golden/golden-dashboard-2026-12-11.png', import.meta.url))

/** Rasterizes an SVG string with resvg, only the repo fonts (no system fonts), 1:1. */
export function rasterize(svg: string): Rgba {
  const r = new Resvg(svg, { font: { fontFiles: canvasFontPaths(), loadSystemFonts: false, defaultFontFamily: 'JetBrains Mono' } })
  const img = r.render()
  return { width: img.width, height: img.height, data: new Uint8Array(img.pixels) }
}

export function readPng(path: string): Rgba {
  const png = PNG.sync.read(readFileSync(path))
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) }
}

export function crop(src: Rgba, x: number, y: number, w: number, h: number): Rgba {
  const data = new Uint8Array(w * h * 4)
  for (let j = 0; j < h; j++) {
    const s = ((y + j) * src.width + x) * 4
    data.set(src.data.subarray(s, s + w * 4), j * w * 4)
  }
  return { width: w, height: h, data }
}

const PALETTE = Object.values(INK).map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const)

/** Snaps every pixel to the nearest of the six sim inks (plain RGB distance, composited on paper). */
export function snapToInks(img: Rgba): Rgba {
  const out = new Uint8Array(img.data.length)
  const paper = PALETTE[1]!
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3]! / 255
    const r = img.data[i]! * a + paper[0] * (1 - a)
    const g = img.data[i + 1]! * a + paper[1] * (1 - a)
    const b = img.data[i + 2]! * a + paper[2] * (1 - a)
    let best = PALETTE[0]!
    let bd = Infinity
    for (const p of PALETTE) {
      const d = (r - p[0]) ** 2 + (g - p[1]) ** 2 + (b - p[2]) ** 2
      if (d < bd) {
        bd = d
        best = p
      }
    }
    out[i] = best[0]
    out[i + 1] = best[1]
    out[i + 2] = best[2]
    out[i + 3] = 255
  }
  return { width: img.width, height: img.height, data: out }
}

export interface DiffResult {
  percent: number
  pixels: number
  diff: Rgba
}

/** Percentage of differing pixels between two ink-snapped images (pixelmatch, AA counted, tight threshold). */
export function diffPercent(a: Rgba, b: Rgba): DiffResult {
  const diff = new Uint8Array(a.data.length)
  const pixels = pixelmatch(a.data, b.data, diff, a.width, a.height, { threshold: 0.05, includeAA: true })
  return { percent: (100 * pixels) / (a.width * a.height), pixels, diff: { width: a.width, height: a.height, data: diff } }
}

export function writePng(path: string, img: Rgba): void {
  const png = new PNG({ width: img.width, height: img.height })
  png.data = Buffer.from(img.data)
  writeFileSync(path, PNG.sync.write(png))
}
