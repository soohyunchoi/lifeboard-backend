// The two-spot map frame: Beach 90th and Beach 67th on one canvas, the active spot (payload spot.id, default b90)
// with the solid red pin and black tag, the other with the dithered "faded red" pin and a plain paper tag.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SPOT_IDS } from '../../src/contract/variants'
import { INK } from '../../src/template/canvas/ink'
import {
  COMPASS, labelBounds, legendLayout, mapCanvasSvg, mapLabels, pinCentre, placedMapLabels, placeLabel, spotLabels,
  type PlacedLabel,
} from '../../src/template/canvas/map'
import { MAP_H, MAP_W, METRES_PER_PX, distToCoastPx, inOcean, mapSpot, mapSpots } from '../../src/template/canvas/mapGeometry'
import { NIGHT_CANVAS } from '../../src/template/canvas/recolor'
import { samplePayload } from './fixtures'
import { rasterize, snapToInks, type Rgba } from './raster'

const p = samplePayload()
const spotAs = (id: string | undefined) => ({ ...p.spot, id: id as 'b90' | 'b67' | undefined })

type Poly = readonly (readonly [number, number])[]

/** Corners of a placed tag after its rotation about the top-left (Figma's convention: degrees counter-clockwise). */
function corners(l: PlacedLabel): Poly {
  const th = (l.label.angle * Math.PI) / 180
  return ([[0, 0], [l.w, 0], [l.w, l.h], [0, l.h]] as const).map(
    ([u, v]) => [l.x + u * Math.cos(th) + v * Math.sin(th), l.y - u * Math.sin(th) + v * Math.cos(th)] as const,
  )
}

const square = (cx: number, cy: number, r: number): Poly => [[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]]

/** Separating-axis test for two convex polygons. */
function intersects(a: Poly, b: Poly): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i]!
      const [x2, y2] = poly[(i + 1) % poly.length]!
      const [nx, ny] = [y2 - y1, x1 - x2]
      const proj = (q: Poly) => q.map(([x, y]) => x * nx + y * ny)
      const pa = proj(a)
      const pb = proj(b)
      if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false
    }
  }
  return true
}

/** Great-circle distance in metres. */
function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2
  return 2 * 6371008.8 * Math.asin(Math.sqrt(a))
}

function pixel(img: Rgba, x: number, y: number): string {
  const i = (y * img.width + x) * 4
  return '#' + [0, 1, 2].map((k) => img.data[i + k]!.toString(16).padStart(2, '0')).join('').toUpperCase()
}

/** Ink counts in the w×h block whose top-left is (x, y). */
function inks(img: Rgba, x: number, y: number, w: number, h: number): Record<string, number> {
  const out: Record<string, number> = {}
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out[pixel(img, i, j)] = (out[pixel(img, i, j)] ?? 0) + 1
  return out
}

describe('two-spot frame (assets/map/geometry.json)', () => {
  const spots = mapSpots()
  const [b90, b67] = spots

  it('has both contract spots, west to east', () => {
    expect(spots.map((s) => s.id)).toEqual([...SPOT_IDS])
    expect(b90!.pin[0]).toBeLessThan(b67!.pin[0])
    expect(b90!.pin[1]).toBeGreaterThan(b67!.pin[1]) // the beach trends ENE, so B67 sits higher on a north-up map
  })

  it('centres the frame on the two pins', () => {
    const g = JSON.parse(readFileSync(fileURLToPath(new URL('../../assets/map/geometry.json', import.meta.url)), 'utf8'))
    expect(g.frame.origin_px).toEqual([MAP_W / 2, MAP_H / 2])
    expect((b90!.pin[0] + b67!.pin[0]) / 2).toBeCloseTo(MAP_W / 2, 0)
    expect((b90!.pin[1] + b67!.pin[1]) / 2).toBeCloseTo(MAP_H / 2, 0)
  })

  it('is to scale: the pins are as far apart on the canvas as on the ground (~1.3 km)', () => {
    const ground = haversine(b90!.lat, b90!.lon, b67!.lat, b67!.lon)
    expect(ground).toBeGreaterThan(1200)
    expect(ground).toBeLessThan(1400)
    const canvas = Math.hypot(b67!.pin[0] - b90!.pin[0], b67!.pin[1] - b90!.pin[1]) * METRES_PER_PX
    expect(Math.abs(canvas - ground) / ground).toBeLessThan(0.01)
  })

  it('puts each pin on the sand by its jetty, well inside the frame', () => {
    for (const s of spots) {
      const [x, y] = s.pin
      expect(inOcean(x, y)).toBe(false)
      expect(distToCoastPx(x, y)).toBeLessThan(12)
      expect(Math.hypot(x - s.jettyRoot[0], y - s.jettyRoot[1])).toBeLessThan(15)
      expect(x).toBeGreaterThan(120)
      expect(MAP_W - x).toBeGreaterThan(120)
      expect(y).toBeGreaterThan(150)
      expect(MAP_H - y).toBeGreaterThan(150)
    }
  })

  it('keeps both pins clear of the legend and the compass (and its N tag)', () => {
    const lg = legendLayout(p.map)
    for (const s of spots) {
      const [x, y] = pinCentre(s)
      expect(y - 8 - (lg.y + lg.h)).toBeGreaterThan(40)
      expect(Math.hypot(x - COMPASS.cx, y - COMPASS.cy)).toBeGreaterThan(COMPASS.r + 4 + 8 + 60)
      expect(intersects(square(x, y, 8), corners(placeLabel(mapLabels(s.id).find((l) => l.text === 'N')!)))).toBe(false)
    }
  })

  it('fits each shore normal to its own stretch of beach', () => {
    expect(b90!.shoreNormalDeg).toBeCloseTo(163.9, 1) // as process_osm.py found for the B90 frame
    expect(b67!.shoreNormalDeg).toBeCloseTo(165.6, 1)
    for (const s of spots) expect(s.shoreNormalDeg - s.shorelineBearingDeg).toBeCloseTo(90, 5)
  })

  it('falls back to b90 for a missing or unknown id', () => {
    expect(mapSpot(undefined).id).toBe('b90')
    expect(mapSpot('b67').id).toBe('b67')
    expect(mapSpot('pipeline').id).toBe('b90')
  })
})

describe('spot pins', () => {
  const pin = (id: 'b90' | 'b67') => pinCentre(mapSpot(id))
  const activeRect = (id: 'b90' | 'b67') => {
    const [x, y] = pin(id)
    return `<rect x="${x - 7}" y="${y - 7}" width="14" height="14" fill="${INK.red}" stroke="${INK.paper}" stroke-width="2"/>`
  }

  it.each([
    [undefined, 'b90'],
    ['b90', 'b90'],
    ['b67', 'b67'],
    ['nope', 'b90'],
  ] as const)('spot.id %s → the solid red pin is at %s', (id, active) => {
    const svg = mapCanvasSvg(p.map, spotAs(id))
    const other = active === 'b90' ? 'b67' : 'b90'
    expect(svg).toContain(activeRect(active))
    expect(svg).not.toContain(activeRect(other))
    expect(svg.match(/<g id="spot-pins">/g)).toHaveLength(1)
  })

  it('draws the active pin solid red and the inactive one as a red frame round a red/paper checker', () => {
    for (const active of SPOT_IDS) {
      const img = snapToInks(rasterize(mapCanvasSvg(p.map, spotAs(active))))
      for (const s of mapSpots()) {
        const [x, y] = pinCentre(s)
        const core = inks(img, x - 4, y - 4, 8, 8)
        const ring = inks(img, x - 8, y - 8, 16, 16)
        if (s.id === active) {
          expect(inks(img, x - 6, y - 6, 12, 12)).toEqual({ [INK.red]: 144 })
        } else {
          expect(core[INK.red]).toBe(32)
          expect(core[INK.paper]).toBe(32)
          expect(inks(img, x - 6, y - 6, 12, 2)).toEqual({ [INK.red]: 24 }) // top edge of the 2 px frame
        }
        // both sit in the same 16 px paper footprint
        expect(ring[INK.paper]! + ring[INK.red]!).toBe(256)
      }
    }
  })

  it('keeps the pins in night mode: the halo and checker turn black, the red stays', () => {
    const img = snapToInks(rasterize(mapCanvasSvg(p.map, spotAs('b67'), { inks: NIGHT_CANVAS })))
    const [ax, ay] = pin('b67')
    const [ix, iy] = pin('b90')
    expect(inks(img, ax - 6, ay - 6, 12, 12)).toEqual({ [INK.red]: 144 })
    expect(inks(img, ix - 4, iy - 4, 8, 8)).toEqual({ [INK.red]: 32, [INK.black]: 32 })
    expect(pixel(img, ax - 8, ay)).toBe(INK.black)
  })
})

describe('spot and road labels', () => {
  it('tags the active jetty in black and the other in paper, both along the local shoreline', () => {
    for (const active of SPOT_IDS) {
      const tags = spotLabels(active).filter((l) => l.text.endsWith('JETTY'))
      expect(tags.map((t) => t.text)).toEqual(['B90 JETTY', 'B67 JETTY'])
      for (const t of tags) {
        const on = t.text.startsWith(active.toUpperCase())
        expect([t.bg, t.ink]).toEqual(on ? ['black', 'paper'] : ['paper', 'black'])
        expect(t.angle).toBeCloseTo(90 - mapSpot(t.text.slice(0, 3).toLowerCase()).shorelineBearingDeg, 1)
      }
      const svg = mapCanvasSvg(p.map, spotAs(active))
      const fill = (text: string) => new RegExp(`<text[^>]*fill="(#[0-9A-F]{6})"[^>]*>${text}</text>`).exec(svg)?.[1]
      expect(fill(`${active.toUpperCase()} JETTY`)).toBe(INK.paper)
      expect(fill(`${active === 'b90' ? 'B67' : 'B90'} JETTY`)).toBe(INK.black)
    }
  })

  it('keeps every drawn label on the canvas, apart from the others, off both pins and clear of the legend', () => {
    for (const active of SPOT_IDS) {
      const placed = placedMapLabels(p.map, active)
      const legend = legendLayout(p.map)
      const legendPoly: Poly = [[legend.x, legend.y], [legend.x + legend.w, legend.y], [legend.x + legend.w, legend.y + legend.h], [legend.x, legend.y + legend.h]]
      for (const [i, a] of placed.entries()) {
        const b = labelBounds(a)
        expect(b.x).toBeGreaterThanOrEqual(0)
        expect(b.y).toBeGreaterThanOrEqual(0)
        expect(b.x + b.w).toBeLessThanOrEqual(MAP_W)
        expect(b.y + b.h).toBeLessThanOrEqual(MAP_H)
        expect(intersects(corners(a), legendPoly)).toBe(false)
        for (const s of mapSpots()) expect(intersects(corners(a), square(...pinCentre(s), 8)), `${a.label.text} over ${s.id} pin`).toBe(false)
        for (const c of placed.slice(i + 1)) expect(intersects(corners(a), corners(c)), `${a.label.text} × ${c.label.text}`).toBe(false)
      }
    }
  })

  it('labels the visible A/S station and leaves out the one under the legend', () => {
    const texts = placedMapLabels(p.map, 'b90').map((l) => l.label.text)
    expect(texts).toContain('B90 ST')
    expect(texts).not.toContain('B67 ST') // B67's station sits under the key, top-right
    for (const t of ['ROCKAWAY BEACH BLVD', 'SHORE FRONT PKWY', 'A/S LINE', 'JAMAICA BAY', 'ATLANTIC OCEAN', 'N', 'B90 JETTY', 'B67 JETTY'])
      expect(texts).toContain(t)
  })

  it('keeps every street label for the legends the payload builder writes up to a 9.9 ft swell', () => {
    // whole degrees (src/payload/format.ts mapDegText); "ESE 112.5°" used to drop ROCKAWAY BEACH BLVD and A/S LINE
    for (const [swell_label, wind_label] of [
      ['1.6FT 11s ESE 113°', '11MPH WSW 240°'],
      ['9.9FT 16s ESE 113°', '25MPH WSW 248°'],
      ['3.2FT 9s SSE 158°', '18MPH NNW 338°'],
    ]) {
      const texts = placedMapLabels({ ...p.map, swell_label, wind_label }, 'b90').map((l) => l.label.text)
      for (const t of ['ROCKAWAY BEACH BLVD', 'A/S LINE']) expect(texts, `${swell_label} | ${wind_label}`).toContain(t)
    }
  })

  it('drops a road label rather than let a wider legend half cover it', () => {
    const wide = { ...p.map, swell_label: '12.5FT 16s SSE 157.5° + 3FT 8s E', wind_label: '25MPH G35 NNE 22.5°' }
    const lg = legendLayout(wide)
    expect(lg.x).toBeLessThan(400)
    const placed = placedMapLabels(wide, 'b90')
    expect(placed.map((l) => l.label.text)).not.toContain('A/S LINE')
    expect(placed.map((l) => l.label.text)).toContain('B90 JETTY')
    const svg = mapCanvasSvg(wide, p.spot)
    expect(svg).not.toContain('>A/S LINE</text>')
  })
})
