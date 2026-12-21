import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { angleDiff, arrowGeometry, bearingOf, vec } from '../../src/template/canvas/bearing'
import { INK } from '../../src/template/canvas/ink'
import {
  COMPASS, MAP_LABELS, baseLayer, compassNeedle, effectiveProfile, legendLayout, mapCanvasSvg, placeLabel,
  swellArrowCells, windArrowCells, windSectors,
} from '../../src/template/canvas/map'
import { distToCoastPx, inOcean } from '../../src/template/canvas/mapGeometry'
import { parseRefractionProfile, snellProfile, swellFromAtDepth } from '../../src/template/canvas/refraction'
import { colorsIn, fontFamiliesIn, samplePayload } from './fixtures'
import { rasterize } from './raster'

const INKS = new Set(Object.values(INK).map((h) => h.toUpperCase()))

describe('bearing helpers', () => {
  it('maps compass bearings onto a north-up screen (y down)', () => {
    const [nx, ny] = vec(0)
    expect(nx).toBeCloseTo(0)
    expect(ny).toBeCloseTo(-1)
    const [ex, ey] = vec(90)
    expect(ex).toBeCloseTo(1)
    expect(ey).toBeCloseTo(0)
    expect(bearingOf(-1, 1)).toBeCloseTo(225)
    expect(angleDiff(350, 10)).toBeCloseTo(20)
    expect(angleDiff(10, 350)).toBeCloseTo(-20)
  })

  it('builds arrows that run tail → tip along the travel bearing', () => {
    const a = arrowGeometry(100, 100, 315, 40, 13)
    expect(bearingOf(a.tip[0] - a.tail[0], a.tip[1] - a.tail[1])).toBeCloseTo(315)
    expect(Math.hypot(a.tip[0] - a.tail[0], a.tip[1] - a.tail[1])).toBeCloseTo(40)
    expect(Math.hypot(a.tip[0] - a.base[0], a.tip[1] - a.base[1])).toBeCloseTo(13)
  })
})

describe('swell arrows', () => {
  const p = samplePayload()
  const cells = swellArrowCells(p.map, p.spot)

  it('fills the open ocean on the staggered 58 px grid', () => {
    expect(cells.length).toBe(41) // the two-spot frame has a little more open ocean than the B90 frame's 35
    for (const c of cells) {
      expect(inOcean(c.x, c.y)).toBe(true)
      expect(distToCoastPx(c.x, c.y)).toBeGreaterThanOrEqual(16)
      expect(Math.hypot(c.x - COMPASS.cx, c.y - COMPASS.cy)).toBeGreaterThan(COMPASS.r + 26)
      expect((c.y - 30) % 58).toBe(0)
    }
  })

  it('points down-swell: travel = from + 180, so SE swell runs toward the NW', () => {
    for (const c of cells) {
      expect(angleDiff(c.fromDeg + 180, c.travelDeg)).toBeCloseTo(0)
      const a = arrowGeometry(c.x, c.y, c.travelDeg, 40, 13)
      expect(a.tip[0]).toBeLessThan(a.tail[0]) // westward
      expect(a.tip[1]).toBeLessThan(a.tail[1]) // northward (screen up)
    }
  })

  it('refracts toward the shore normal as depth drops', () => {
    for (const c of cells) {
      expect(c.fromDeg).toBeGreaterThanOrEqual(135 - 1e-9)
      expect(c.fromDeg).toBeLessThanOrEqual(155 + 1e-9)
    }
    const near = cells.reduce((a, b) => (distToCoastPx(a.x, a.y) < distToCoastPx(b.x, b.y) ? a : b))
    const far = cells.reduce((a, b) => (distToCoastPx(a.x, a.y) > distToCoastPx(b.x, b.y) ? a : b))
    expect(Math.abs(angleDiff(near.fromDeg, 164))).toBeLessThan(Math.abs(angleDiff(far.fromDeg, 164)))
  })

  it('interpolates the profile by depth and falls back to deep water past its last row', () => {
    const prof = parseRefractionProfile(p.map.refraction_profile)
    expect(prof.map((r) => r.depth_m)).toEqual([2, 4, 8, 15, 30])
    expect(swellFromAtDepth(prof, 135, 1)).toBe(155)
    expect(swellFromAtDepth(prof, 135, 3)).toBeCloseTo(153.5)
    expect(swellFromAtDepth(prof, 135, 45)).toBe(135)
    expect(swellFromAtDepth([{ depth_m: 2, arrow_from_deg: 350 }, { depth_m: 4, arrow_from_deg: 10 }], 0, 3)).toBeCloseTo(0)
  })

  it('derives a Snell profile from the period when the payload has none', () => {
    // build_sample.py made the sample profile with a 162° normal and an 10.8 s period.
    const snell = snellProfile(135, 10.8, 162)
    const given = parseRefractionProfile(p.map.refraction_profile)
    for (const row of given) {
      const mine = snell.find((r) => r.depth_m === row.depth_m)!
      expect(Math.abs(angleDiff(mine.arrow_from_deg, row.arrow_from_deg))).toBeLessThanOrEqual(1)
    }
    const map = { ...p.map, refraction_profile: undefined }
    expect(effectiveProfile(map, p.spot)).toHaveLength(5)
    expect(swellArrowCells(map, p.spot).length).toBe(cells.length)
    // Swell from behind the beach can't wrap onto it: no bending.
    expect(snellProfile(340, 10, 164).every((r) => r.arrow_from_deg === 340)).toBe(true)
  })
})

describe('wind arrows', () => {
  const p = samplePayload()

  it('points down-wind and is not refracted', () => {
    const cells = windArrowCells(p.map)
    expect(cells.length).toBe(21)
    for (const c of cells) {
      expect(c.travelDeg).toBe(50) // from 230 (SW) → toward NE
      const a = arrowGeometry(c.x, c.y, c.travelDeg, 28, 8)
      expect(a.tip[0]).toBeGreaterThan(a.tail[0])
      expect(a.tip[1]).toBeLessThan(a.tail[1])
      expect(inOcean(c.x, c.y)).toBe(true)
    }
  })

  it('draws nothing when calm', () => {
    expect(windArrowCells({ ...p.map, wind_mph: 0 })).toEqual([])
    const svg = mapCanvasSvg({ ...p.map, wind_mph: 0 }, p.spot)
    expect(svg).toContain('<g id="wind-arrows"></g>')
  })
})

describe('compass', () => {
  it('fixes the ring sectors by the shore normal', () => {
    expect(windSectors(164)).toEqual({ offshore: [299, 29], crossA: [29, 119], onshore: [119, 209], crossB: [209, 299] })
  })

  it('draws each needle from the rim at the from-direction through the centre', () => {
    for (const from of [135, 230, 0, 300]) {
      const nd = compassNeedle(from)
      const tailBearing = bearingOf(nd.tail[0] - COMPASS.cx, nd.tail[1] - COMPASS.cy)
      expect(Math.abs(angleDiff(tailBearing, from))).toBeLessThan(1e-6)
      expect(Math.hypot(nd.tail[0] - COMPASS.cx, nd.tail[1] - COMPASS.cy)).toBeCloseTo(COMPASS.r - 8)
      expect(Math.abs(angleDiff(bearingOf(nd.tip[0] - nd.tail[0], nd.tip[1] - nd.tail[1]), from + 180))).toBeLessThan(1e-6)
    }
    // SE swell: tail lower-right of centre, tip upper-left.
    const sw = compassNeedle(135)
    expect(sw.tail[0]).toBeGreaterThan(COMPASS.cx)
    expect(sw.tail[1]).toBeGreaterThan(COMPASS.cy)
    expect(sw.tip[0]).toBeLessThan(COMPASS.cx)
    expect(sw.tip[1]).toBeLessThan(COMPASS.cy)
  })
})

describe('legend and labels', () => {
  const p = samplePayload()

  it('pins the key top-right at (473, 8), 273 × 88 for the sample labels', () => {
    const lg = legendLayout(p.map)
    expect(lg.x).toBe(473)
    expect(lg.y).toBe(8)
    expect(Math.round(lg.w)).toBe(273)
    expect(lg.h).toBe(88)
  })

  it('grows the key leftward for longer labels', () => {
    const lg = legendLayout({ ...p.map, swell_label: '12.5FT 16s SSE 157.5°' })
    expect(lg.x).toBeLessThan(473)
    expect(lg.x + lg.w).toBeCloseTo(754 - 8, 0)
  })

  it('places labels like Figma place(): anchor lands on (ax, ay) after rotation', () => {
    for (const l of MAP_LABELS) {
      if (!('anchor' in l.pos)) continue
      const pl = placeLabel(l)
      const th = (l.angle * Math.PI) / 180
      const ox = l.pos.halign === 'left' ? 0 : pl.w / 2
      const ax = pl.x + ox * Math.cos(th) + (pl.h / 2) * Math.sin(th)
      const ay = pl.y - ox * Math.sin(th) + (pl.h / 2) * Math.cos(th)
      expect(Math.abs(ax - l.pos.anchor[0])).toBeLessThanOrEqual(0.5)
      expect(Math.abs(ay - l.pos.anchor[1])).toBeLessThanOrEqual(0.5)
    }
  })
})

describe('mapCanvasSvg', () => {
  const p = samplePayload()
  const svg = mapCanvasSvg(p.map, p.spot)

  it('is a 754 × 505 document that resvg renders', () => {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="754" height="505"')).toBe(true)
    const img = rasterize(svg)
    expect([img.width, img.height]).toEqual([754, 505])
  })

  it('uses only the six sim inks and the canvas fonts', () => {
    for (const c of colorsIn(svg)) expect(INKS.has(c)).toBe(true)
    for (const f of fontFamiliesIn(svg)) expect(['Silkscreen', 'JetBrains Mono']).toContain(f)
  })

  it('stacks the static base layers verbatim, then the live layers', () => {
    const base = readFileSync(fileURLToPath(new URL('../../assets/map/map-base-layers.svg', import.meta.url)), 'utf8')
    const ids = [...base.matchAll(/<g id="([^"]+)">/g)].map((m) => m[1])
    expect(ids).toEqual([
      'water-scanlines', 'parks', 'beach', 'shoreline', 'streets-minor', 'streets-major', 'subway', 'subway-ties',
      'boardwalk', 'jetties', 'station',
    ])
    for (const id of ids) {
      expect(baseLayer(id!).length).toBeGreaterThan(50)
      expect(svg).toContain(`<g id="${id}">${baseLayer(id!)}</g>`)
    }
    const order = [...svg.matchAll(/<g id="([^"]+)">/g)].map((m) => m[1])
    expect(order).toEqual([...ids.slice(0, -1), 'wind-arrows', 'swell-arrows', 'station', 'spot-pins', 'labels', 'legend', 'compass'])
  })

  it('writes the legend values from the payload, XML-escaped', () => {
    expect(svg).toContain('>1.3FT 11s SE 135°</text>')
    expect(svg).toContain('>7MPH SW 230°</text>')
    const odd = mapCanvasSvg({ ...p.map, wind_label: 'CALM <1MPH & VAR' }, p.spot)
    expect(odd).toContain('>CALM &lt;1MPH &amp; VAR</text>')
  })
})
