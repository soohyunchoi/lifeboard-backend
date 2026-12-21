// Spot-aware chrome (button B tap switches Beach 90th / Beach 67th): the map title names the active spot, the
// header shows the payload's spot, the tide meta shows tide.station_name, the map canvas gets payload.spot as it
// is, and the footer legend labels B as the spot switch within the room between Sources and Status.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../src/contract/payload'
import * as mapModule from '../../src/template/canvas/map'
import { LEGEND_ICONS, LEGEND_ITEMS, legendRowWidth } from '../../src/template/components/ButtonLegend'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { figmaTextWidth, textWidth } from '../../src/template/measure'
import { footerStatus } from '../../src/template/panels/FooterPanel'
import { MAP_META, MAP_TITLE, mapTitle } from '../../src/template/panels/MapPanel'
import { PANELS, type Box } from '../../src/template/tokens'
import { loadSamplePayload } from './goldenHarness'

vi.mock('../../src/template/canvas/map', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/template/canvas/map')>()
  return { ...mod, mapCanvasSvg: vi.fn(mod.mapCanvasSvg) }
})

const W = 1600
let tpl: DashboardTemplate
beforeAll(async () => {
  tpl = await DashboardTemplate.load()
})

/** The sample payload as Beach 90th or Beach 67th (a short walk east along the boardwalk). */
function spotPayload(spot: 'b90' | 'b67'): RenderPayload {
  const p = loadSamplePayload()
  p.spot =
    spot === 'b90'
      ? { ...p.spot, id: 'b90', short: 'B90' }
      : { ...p.spot, id: 'b67', short: 'B67', name: 'ROCKAWAY 67TH', lat: 40.5897, lon: -73.7962 }
  return p
}

const inside = (x: number, y: number, [bx, by, bw, bh]: Box) => x >= bx && x < bx + bw && y >= by && y < by + bh

/** Differing pixels of two renders, split into those inside `allowed` boxes and the rest. */
function diffIn(a: Uint8Array, b: Uint8Array, boxes: Record<string, Box>): { in: Record<string, number>; elsewhere: number } {
  const counts: Record<string, number> = Object.fromEntries(Object.keys(boxes).map((k) => [k, 0]))
  let elsewhere = 0
  for (let y = 0; y < 1200; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4
      if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue
      const hit = Object.entries(boxes).find(([, bx]) => inside(x, y, bx))
      if (hit) counts[hit[0]]++
      else elsewhere++
    }
  return { in: counts, elsewhere }
}

const HEADER_BAR = (panel: keyof typeof PANELS): Box => [PANELS[panel][0], PANELS[panel][1], PANELS[panel][2], 44]

describe('map panel title', () => {
  it('names the active spot: short code, else the id, else B90', () => {
    expect(MAP_TITLE).toBe('B90 // SWELL + WIND FIELD')
    expect(mapTitle(undefined)).toBe(MAP_TITLE)
    expect(mapTitle({})).toBe(MAP_TITLE)
    expect(mapTitle({ id: 'b67', short: 'B67' })).toBe('B67 // SWELL + WIND FIELD')
    expect(mapTitle({ id: 'b67' })).toBe('B67 // SWELL + WIND FIELD')
    expect(mapTitle({ id: 'b90', short: 'B90' })).toBe(MAP_TITLE)
    expect(mapTitle({ short: ' ' })).toBe(MAP_TITLE)
  })

  it('never runs into the meta: a code too wide falls back to the id', () => {
    const room = PANELS.Map[2] - 32 - textWidth('Label/M', MAP_META)! - 16
    expect(mapTitle({ id: 'b67', short: 'WWWWWW' })).toBe('B67 // SWELL + WIND FIELD')
    expect(mapTitle({ short: 'WWWWWW' })).toBe(MAP_TITLE)
    for (const spot of [{ short: 'B67' }, { short: 'B90' }, { short: 'R67' }, { short: 'WWWW' }]) {
      expect(textWidth('Display/M', mapTitle(spot))!, spot.short).toBeLessThanOrEqual(room)
    }
  })
})

describe('switching spot (button B tap)', () => {
  it('changes the header, the map title and the map canvas, nothing else', async () => {
    const b90 = await tpl.render(spotPayload('b90'), { themeId: 'main' })
    const b67 = await tpl.render(spotPayload('b67'), { themeId: 'main' })
    const mapCanvas: Box = [PANELS.Map[0] + 3, PANELS.Map[1] + 44, 754, 505]
    const d = diffIn(b90.rgba, b67.rgba, { header: PANELS.Header, mapTitle: HEADER_BAR('Map'), mapCanvas })
    expect(d.in.header, 'spot name and coordinates').toBeGreaterThan(300)
    expect(d.in.mapTitle, 'B67 vs B90').toBeGreaterThan(50)
    expect(d.elsewhere).toBe(0)
  })

  it('renders the payload spot as before when it has no id or short code', async () => {
    const plain = await tpl.render(loadSamplePayload(), { themeId: 'main' })
    const b90 = await tpl.render(spotPayload('b90'), { themeId: 'main' })
    // the map canvas sees the id (the active pin is B90 either way); the chrome is identical
    const d = diffIn(plain.rgba, b90.rgba, { mapCanvas: [PANELS.Map[0] + 3, PANELS.Map[1] + 44, 754, 505] })
    expect(d.elsewhere).toBe(0)
  })

  it('hands payload.spot to the map canvas unchanged (id included)', async () => {
    const spy = vi.mocked(mapModule.mapCanvasSvg)
    spy.mockClear()
    const p = spotPayload('b67')
    await tpl.renderSvg(p, { themeId: 'c4-cyanotype' })
    expect(spy).toHaveBeenCalled()
    const [map, spot] = spy.mock.calls.at(-1)!
    expect(map).toBe(p.map)
    expect(spot).toBe(p.spot)
    expect(spot.id).toBe('b67')
  })
})

describe('tide station name', () => {
  it('shows tide.station_name in the Tide header, nothing else changes', async () => {
    const base = loadSamplePayload()
    const named = loadSamplePayload()
    named.tide = { ...named.tide, station: '8518750', station_name: 'THE BATTERY' }
    const a = await tpl.render(base, { themeId: 'main' })
    const b = await tpl.render(named, { themeId: 'main' })
    const d = diffIn(a.rgba, b.rgba, { tideHeader: HEADER_BAR('Tide') })
    expect(d.in.tideHeader).toBeGreaterThan(100)
    expect(d.elsewhere).toBe(0)
  })
})

describe('button legend', () => {
  it('labels B as the spot switch with a pin icon and keeps A, C, D', () => {
    expect(LEGEND_ITEMS.map((i) => `${i.key} ${i.label}`)).toEqual(['A THEME', 'B SPOT', 'C POLL', 'D EURO/US'])
    expect(LEGEND_ITEMS[1].icon).toBe('spot')
    const pin = LEGEND_ICONS.spot
    expect(pin).toHaveLength(9)
    for (const row of pin) {
      expect(row).toHaveLength(9)
      expect(row).toMatch(/^[#R.]+$/) // black outline and red, like the map's active-spot pin
      expect([...row].reverse().join('')).toBe(row) // symmetric
    }
  })

  it('fits between Sources and Status in all four surfaces, centred; the longer B label would not', () => {
    const sample = loadSamplePayload()
    const sources = textWidth('Label/M', 'SRC')! + 10 + textWidth('Data/XS', sample.footer.sources)!
    const status = textWidth('Label/M', 'UPDATED')! + 10 + textWidth('Data/XS', footerStatus(sample.footer))!
    const gap = 1536 - sources - status
    const row = legendRowWidth()!
    const base = row + (row % 2) // parity padding → even
    for (const [surface, w] of [['Paper', base], ['Dark', base], ['Paper Plate', base + 12], ['Dark Plate', base + 12]] as const) {
      expect(w % 2, surface).toBe(0)
      // space-between leaves equal room on both sides; keep at least 8 px of it
      expect((gap - w) / 2, surface).toBeGreaterThanOrEqual(8)
    }
    const longer = legendRowWidth(LEGEND_ITEMS.map((i) => (i.key === 'B' ? { ...i, label: 'SPOT·HOLD VIEW' } : i)))!
    expect(longer).toBeGreaterThan(gap)
    expect(figmaTextWidth('Label/XS', 'SPOT')).toBe(23)
  })
})
