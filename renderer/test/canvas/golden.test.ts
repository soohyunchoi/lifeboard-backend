import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { INK } from '../../src/template/canvas/ink'
import { COMPASS, legendLayout, mapCanvasSvg } from '../../src/template/canvas/map'
import { outlineText } from '../../src/template/canvas/outline'
import { tideChartSvg } from '../../src/template/canvas/tide'
import { samplePayload } from './fixtures'
import { GOLDEN, crop, diffPercent, rasterize, readPng, snapToInks, writePng, type Rgba } from './raster'

/*
 * Golden check: rasterize each canvas with resvg (repo fonts only), crop the same region out of the 1600×1200 Figma
 * export made with sample-payload data, snap both to the six inks and count differing pixels with pixelmatch.
 * Residual differences are anti-aliasing of 1 px streets and rotated labels, JetBrains Mono hinting, and one
 * Silkscreen Bold glyph ("O") that differs between Figma's font build and assets/fonts.
 * Set CANVAS_DIFF_DIR=/some/dir to also write <name>-mine.png, -golden.png and -diff.png there.
 */
const golden = readPng(GOLDEN)
const p = samplePayload()

function goldenDiff(name: string, svg: string, x: number, y: number, w: number, h: number): number {
  const mine = snapToInks(rasterize(svg))
  expect([mine.width, mine.height]).toEqual([w, h])
  const gold = snapToInks(crop(golden, x, y, w, h))
  const d = diffPercent(mine, gold)
  const dir = process.env.CANVAS_DIFF_DIR
  if (dir) {
    mkdirSync(dir, { recursive: true })
    writePng(join(dir, `${name}-mine.png`), mine)
    writePng(join(dir, `${name}-golden.png`), gold)
    writePng(join(dir, `${name}-diff.png`), d.diff)
  }
  return d.percent
}

/** `img` with every pixel farther than `r` from (cx, cy) painted paper (both sides of a masked diff). */
function keepDisc(img: Rgba, cx: number, cy: number, r: number): Rgba {
  const data = new Uint8Array(img.data)
  const paper = [0xf3, 0xf0, 0xe7]
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) continue
      const i = (y * img.width + x) * 4
      data.set([paper[0]!, paper[1]!, paper[2]!, 255], i)
    }
  return { width: img.width, height: img.height, data }
}

describe('golden dashboard 2026-12-11', () => {
  // The Figma export predates the two-spot frame (the map was recentred to fit Beach 67th), so only the parts of the
  // map canvas the recentring did not move are compared: the legend box and the compass disc.
  const MAP_X = 35
  const MAP_Y = 132

  it('map legend (top-right key) matches the Figma export', () => {
    const lg = legendLayout(p.map)
    const [x, y, w, h] = [lg.x, lg.y, Math.round(lg.w), lg.h]
    const mine = snapToInks(crop(rasterize(mapCanvasSvg(p.map, p.spot)), x, y, w, h))
    const gold = snapToInks(crop(golden, MAP_X + x, MAP_Y + y, w, h))
    const pct = diffPercent(mine, gold).percent
    console.log(`map legend differs from golden on ${pct.toFixed(2)}% of pixels`)
    expect(pct).toBeLessThan(2)
  })

  it('map compass disc matches the Figma export', () => {
    const r = COMPASS.r + 2
    const [x, y, s] = [COMPASS.cx - r, COMPASS.cy - r, 2 * r]
    const mine = keepDisc(snapToInks(crop(rasterize(mapCanvasSvg(p.map, p.spot)), x, y, s, s)), r, r, r)
    const gold = keepDisc(snapToInks(crop(golden, MAP_X + x, MAP_Y + y, s, s)), r, r, r)
    const pct = diffPercent(mine, gold).percent
    console.log(`map compass differs from golden on ${pct.toFixed(2)}% of pixels`)
    expect(pct).toBeLessThan(3)
  })

  it('tide chart (absolute 44,716, 468×236) is within 2 % of the Figma export', () => {
    const pct = goldenDiff('tide', tideChartSvg(p.tide), 44, 716, 468, 236)
    console.log(`tide chart differs from golden on ${pct.toFixed(2)}% of pixels`)
    expect(pct).toBeLessThan(2)
  })

  it('renders the same after outlineText (safe to nest as an image)', () => {
    for (const svg of [mapCanvasSvg(p.map, p.spot), tideChartSvg(p.tide)]) {
      const outlined = outlineText(svg)
      expect(outlined).not.toContain('<text')
      expect(diffPercent(snapToInks(rasterize(svg)), snapToInks(rasterize(outlined))).percent).toBeLessThan(0.01)
    }
  })

  it('keeps the ink table in sync with assets/tokens.json', () => {
    const tokens = JSON.parse(readFileSync(fileURLToPath(new URL('../../assets/tokens.json', import.meta.url)), 'utf8')) as {
      inks: Record<string, { sim: string }>
    }
    expect(Object.fromEntries(Object.entries(tokens.inks).map(([k, v]) => [k, v.sim.toUpperCase()]))).toEqual(INK)
  })
})
