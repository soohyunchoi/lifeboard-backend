// Every registry theme rendered with the sample payload: out/themes/<id>.png, picture-<id>.png and the contact
// sheet out/themes/sheet.png (themesHarness.ts). Smoke checks per theme (shape, inks, legible bars), what each
// figma-history concept changes, the picture view, the forecast-model meta, and render time per theme.

import { beforeAll, describe, expect, it } from 'vitest'
import { THEME_IDS, type ThemeId } from '../../src/contract/variants'
import { InkEncoder } from '../../src/encode/InkEncoder'
import { BATTERY_SLOT } from '../../src/template/batterySlot'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { forecastModel, weekMeta, WEEK_TITLE } from '../../src/template/panels/WeekPanel'
import { decodePng, rasterizeSvg } from '../../src/template/raster'
import { resolveTheme, themeSpec } from '../../src/template/theme'
import { patternSvg } from '../../src/template/themes/patterns'
import { hexToRgb, INK, MAP_TOKENS, PANELS, type Box } from '../../src/template/tokens'
import { textWidth } from '../../src/template/measure'
import { loadSamplePayload, REPO } from './goldenHarness'
import { formatTimings, renderAllThemes, type ThemeRender } from './themesHarness'
import fs from 'node:fs'
import path from 'node:path'

const W = 1600
let tpl: DashboardTemplate
let renders: Map<ThemeId, ThemeRender>

beforeAll(async () => {
  tpl = await DashboardTemplate.load()
  const rs = await renderAllThemes(tpl)
  renders = new Map(rs.map((r) => [r.id, r]))
  console.log('render time per theme\n' + formatTimings(rs))
}, 900_000)

const rgbaOf = (id: ThemeId) => renders.get(id)!.rgba
const px = (rgba: Uint8Array, x: number, y: number) => Array.from(rgba.subarray((y * W + x) * 4, (y * W + x) * 4 + 3))
const ink = (hex: string) => hexToRgb(hex)
/** Pixel at panel-relative (x, y). */
const at = (rgba: Uint8Array, panel: keyof typeof PANELS, x: number, y: number) => px(rgba, PANELS[panel][0] + x, PANELS[panel][1] + y)

function count(rgba: Uint8Array, [x0, y0, w, h]: Box, hex: string, exclude?: Box): number {
  const [r, g, b] = hexToRgb(hex)
  let n = 0
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      if (exclude && x >= exclude[0] && x < exclude[0] + exclude[2] && y >= exclude[1] && y < exclude[1] + exclude[3]) continue
      const i = (y * W + x) * 4
      if (rgba[i] === r && rgba[i + 1] === g && rgba[i + 2] === b) n++
    }
  return n
}
const exactInkShare = (rgba: Uint8Array) => {
  const inks = new Set(Object.values(INK).map((h) => hexToRgb(h).join(',')))
  let n = 0
  for (let i = 0; i < rgba.length; i += 4) if (inks.has(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`)) n++
  return n / (rgba.length / 4)
}
const artOf = (id: ThemeId) => {
  const p = themeSpec(id).page
  if (p.kind === 'art') return decodePng(fs.readFileSync(path.join(REPO, 'assets/backgrounds', `${p.background}.png`))).rgba
  if (p.kind === 'pattern') return rasterizeSvg(patternSvg(p.pattern), []).rgba
  return null
}

/** The footer Button Legend box (centred between Sources and Status). */
const LEGEND: Box = [740, 1155, 285, 45]
const MAP_CANVAS: Box = [PANELS.Map[0] + MAP_TOKENS.offsetInPanel[0], PANELS.Map[1] + MAP_TOKENS.offsetInPanel[1], ...MAP_TOKENS.viewport]

describe('every theme', () => {
  it.each([...THEME_IDS])('%s renders opaque 1600×1200, in the six inks after snapping', (id) => {
    const rgba = rgbaOf(id)
    expect(rgba.length).toBe(W * 1200 * 4)
    for (let i = 3; i < rgba.length; i += 4 * 991) expect(rgba[i]).toBe(255)
    // everything but anti-aliased glyph edges is already an exact ink
    expect(exactInkShare(rgba)).toBeGreaterThan(0.94)
    const idx = InkEncoder.fromDefaultTokens().snap(rgba, W, 1200, { premultiplied: true })
    expect(idx.every((k) => k < 6)).toBe(true)
  })

  it.each([...THEME_IDS])('%s keeps header and footer text legible', (id) => {
    const rgba = rgbaOf(id)
    const t = resolveTheme(id, loadSamplePayload())
    // the spot name and the sources list are drawn in their bar's text ink
    const headerText = t.headerFill ? t.headerPal.paper : INK.paper
    expect(count(rgba, [32, 8, 230, 48], headerText), 'header text').toBeGreaterThan(800)
    expect(count(rgba, [32, 1160, 700, 32], t.footerText), 'footer text').toBeGreaterThan(400)
    // on a solid bar the bar's own ink fills most of the band
    if (t.headerFill) expect(count(rgba, [32, 8, 230, 48], t.headerFill)).toBeGreaterThan(5000)
    if (t.footerFill) expect(count(rgba, [32, 1160, 700, 32], t.footerFill)).toBeGreaterThan(12000)
  })

  it.each([...THEME_IDS])('%s shows its page in the gutters', (id) => {
    const rgba = rgbaOf(id)
    const t = resolveTheme(id, loadSamplePayload())
    const art = artOf(id)
    // gutter column between the Map and Conditions panels, below the map shadow
    for (const [x, y] of [[800, 300], [16, 400], [1584, 900]] as const) {
      if (art) expect(px(rgba, x, y), `${id} ${x},${y}`).toEqual(px(art, x, y))
      else expect(px(rgba, x, y), `${id} ${x},${y}`).toEqual(ink(t.pageFill))
    }
  })
})

describe('what each concept changes (figma-history 014–016)', () => {
  it('concept 1: coded Panel/Header bars', () => {
    const rgba = rgbaOf('c1-coded-headers')
    expect(at(rgba, 'Map', 300, 4)).toEqual(ink(INK.blue))
    expect(at(rgba, 'Conditions', 400, 4)).toEqual(ink(INK.yellow))
    expect(at(rgba, 'Tide', 250, 4)).toEqual(ink(INK.blue))
    expect(at(rgba, 'Week', 300, 4)).toEqual(ink(INK.green))
    expect(at(rgba, 'Slot (Todos)', 200, 4)).toEqual(ink(INK.red))
    // black title text on the yellow bar
    expect(count(rgba, [PANELS.Conditions[0] + 16, PANELS.Conditions[1] + 4, 300, 36], INK.black)).toBeGreaterThan(1500)
  })

  it("concept 2: page and footer take today's call ink (WORTH A LOOK → yellow)", () => {
    const rgba = rgbaOf('c2-state-wash')
    expect(px(rgba, 16, 400)).toEqual(ink(INK.yellow))
    expect(px(rgba, 5, 1190)).toEqual(ink(INK.yellow))
  })

  it('concept 3: forecast rows, stat cells and the due todo are ink blocks', () => {
    const rgba = rgbaOf('c3-color-blocks')
    // Day list at 15,47, 60 px pitch; halves start at x 15+8+96; x +290 is the gap before the pill, y +1 above it
    expect(at(rgba, 'Week', 119 + 290, 48)).toEqual(ink(INK.yellow)) // FRI AM WORTH A LOOK
    expect(at(rgba, 'Week', 119 + 290, 48 + 120)).toEqual(ink(INK.red)) // SUN AM DON'T BOTHER
    expect(at(rgbaOf('main'), 'Week', 119 + 290, 48)).toEqual(ink(INK.paper))
    // WIND cell (cross-shore) yellow, TIDE and WATER blue, AIR untouched
    expect(at(rgba, 'Conditions', 150, 384)).toEqual(ink(INK.yellow))
    expect(at(rgba, 'Conditions', 340, 384)).toEqual(ink(INK.blue))
    expect(at(rgba, 'Conditions', 530, 384)).toEqual(ink(INK.blue))
    expect(at(rgba, 'Conditions', 720, 384)).toEqual(ink(INK.paper))
    // "Address CR feedback" (due today, open) is a red row
    const todos: Box = [PANELS['Slot (Todos)'][0] + 19, PANELS['Slot (Todos)'][1] + 150, 370, 60]
    expect(count(rgba, todos, INK.red)).toBeGreaterThan(10000)
  })

  it('concept 4: no black left outside the button legend and the battery slot, the canvases included', () => {
    const rgba = rgbaOf('c4-cyanotype')
    // the battery slot keeps fixed inks on every theme so the device can draw into it (batterySlot.ts)
    const outsideLegend = count(rgba, [0, 0, W, 1200], INK.black, LEGEND)
    expect(outsideLegend - count(rgba, BATTERY_SLOT.chip, INK.black)).toBe(0)
    expect(count(rgba, MAP_CANVAS, INK.blue)).toBeGreaterThan(count(rgbaOf('main'), MAP_CANVAS, INK.blue) + 5000)
    expect(px(rgba, 10, 10)).toEqual(ink(INK.blue))
  })

  it('concept 5: the grid runs under the panels except the map', () => {
    const rgba = rgbaOf('c5-graph-paper')
    // grid columns show through the Conditions panel on an empty row (x = 1024 is a 2 px line), not through the map
    expect(px(rgba, 1024, 348)).toEqual(ink(INK.blue))
    expect(px(rgba, 1025, 348)).toEqual(ink(INK.blue))
    expect(count(rgba, [PANELS.Conditions[0] + 3, 348, 750, 1], INK.blue)).toBeGreaterThan(40)
    expect(count(rgba, MAP_CANVAS, INK.blue)).toBe(count(rgbaOf('main'), MAP_CANVAS, INK.blue))
    const g = rasterizeSvg(patternSvg('graph-grid'), []).rgba
    expect(px(g, 64, 5)).toEqual(ink(INK.blue))
    expect(px(g, 65, 5)).toEqual(ink(INK.blue))
    expect(px(g, 66, 5)).toEqual(ink(INK.paper))
    expect(px(g, 16, 5)).toEqual(ink(INK.blue))
    expect(px(g, 17, 5)).toEqual(ink(INK.paper))
  })

  it('concept 6: paper swell lines on blue frame the panels; no shadows', () => {
    const rgba = rgbaOf('c6-swell-lines')
    const gutter: Box = [0, 640, W, 24]
    expect(count(rgba, gutter, INK.blue)).toBeGreaterThan(count(rgba, gutter, INK.paper))
    expect(count(rgba, gutter, INK.paper)).toBeGreaterThan(3000)
    expect(patternSvg('swell-lines')).not.toContain('stroke')
  })

  it('concept 8: night mode inverts the panels, the map and the tide chart', () => {
    const rgba = rgbaOf('c8-night-mode')
    const main = rgbaOf('main')
    expect(count(rgba, MAP_CANVAS, INK.black)).toBeGreaterThan(count(main, MAP_CANVAS, INK.paper) * 0.8)
    expect(count(rgba, MAP_CANVAS, INK.paper)).toBeLessThan(count(main, MAP_CANVAS, INK.paper) * 0.2)
    // tide chart ground (panel-relative 12,52 + 2,2) and the Conditions fill
    expect(at(rgba, 'Tide', 14, 54)).toEqual(ink(INK.black))
    expect(at(rgba, 'Conditions', 92, 393)).toEqual(ink(INK.black))
    expect(at(rgba, 'Week', 300, 4)).toEqual(ink(INK.paper))
  })
})

describe('picture view (button B long-press)', () => {
  it('returns the full-bleed art alone for every theme with a picture', async () => {
    for (const id of THEME_IDS.filter((t) => themeSpec(t).hasPicture)) {
      const pic = await tpl.renderPicture(id)
      expect(pic.width).toBe(1600)
      expect(pic.height).toBe(1200)
      expect(exactInkShare(pic.rgba), id).toBe(1)
      expect(Buffer.from(pic.rgba).equals(Buffer.from(artOf(id)!)), id).toBe(true)
    }
  })

  it('throws a clear error for themes without one', async () => {
    for (const id of THEME_IDS.filter((t) => !themeSpec(t).hasPicture)) {
      await expect(tpl.renderPicture(id)).rejects.toThrow(new RegExp(`theme ${id} .*has no full-bleed picture`))
    }
  })

  it('hands out copies, and an art hash that changes only with the art', async () => {
    const a = await tpl.renderPicture('v4-model-run')
    a.rgba.fill(0)
    const b = await tpl.renderPicture('v4-model-run')
    expect(b.rgba[0]).not.toBe(0)
    const h = await tpl.pictureArtHash('v4-model-run')
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(await tpl.pictureArtHash('v4-model-run')).toBe(h)
    expect(await tpl.pictureArtHash('v3-aurora')).not.toBe(h)
  })
})

describe('forecast model (button D)', () => {
  it('reads only a valid optional forecast_model', () => {
    expect(forecastModel(loadSamplePayload())).toBeUndefined()
    expect(forecastModel({ forecast_model: 'us' })).toBe('us')
    expect(forecastModel({ forecast_model: 'euro' })).toBe('euro')
    expect(forecastModel({ forecast_model: 'ECMWF' })).toBeUndefined()
  })

  it('names the model in the Week Ahead meta, within the header bar', () => {
    expect(weekMeta(7, 'NYC SURF CO')).toBe('7 DAYS · NYC SURF CO')
    const room = PANELS.Week[2] - 32 - textWidth('Display/M', WEEK_TITLE)! - 16
    for (const m of ['euro', 'us'] as const) {
      const meta = weekMeta(7, 'NYC SURF CO', m)
      expect(meta).toMatch(m === 'euro' ? /· EURO$/ : /· US$/)
      expect(meta).toContain('NYC SURF CO')
      expect(textWidth('Label/M', meta)!, meta).toBeLessThanOrEqual(room)
    }
  })

  it('changes only the Week header when the payload carries it', async () => {
    const p = loadSamplePayload()
    const plain = await tpl.render(p, { themeId: 'main' })
    const us = await tpl.render({ ...p, forecast_model: 'us' } as typeof p, { themeId: 'main' })
    const [wx, wy, ww] = PANELS.Week
    let inHeader = 0
    let elsewhere = 0
    for (let y = 0; y < 1200; y++)
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4
        if (plain.rgba[i] === us.rgba[i] && plain.rgba[i + 1] === us.rgba[i + 1] && plain.rgba[i + 2] === us.rgba[i + 2]) continue
        if (x >= wx && x < wx + ww && y >= wy && y < wy + 44) inHeader++
        else elsewhere++
      }
    expect(inHeader).toBeGreaterThan(100)
    expect(elsewhere).toBe(0)
  })
})
