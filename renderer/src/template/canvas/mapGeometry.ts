import type { SpotId } from '../../contract/variants'
import { assetJson } from './assets'

/**
 * Map projection, spots and ocean mask, ported from design-source/scripts/build_map_frame.py. Geometry is
 * assets/map/geometry.json (OSM, metres about the frame centre, x east, y north); one frame shows both spots.
 */
export const MAP_W = 754
export const MAP_H = 505
export const METRES_PER_PX = 3

export type Pt = readonly [number, number]

interface Feature {
  name?: string | null
  kind?: string
  coords: unknown
}

interface GeoSpot {
  id: SpotId
  name: string
  short: string
  boardwalk: { lat: number; lon: number; px: Pt }
  pin: { lat: number; lon: number; px: Pt }
  jetty: { root_px: Pt }
  station: { name: string; px: Pt }
  orientation: { shoreline_bearing_deg_true: number; shore_normal_to_ocean_deg_true: number }
}

interface Geometry {
  frame: { width_px: number; height_px: number; metres_per_px: number; origin_px: Pt }
  spots: GeoSpot[]
  layers: Record<string, Feature[]>
}

function geometry(): Geometry {
  const g = assetJson<Geometry>('map/geometry.json')
  const f = g.frame
  if (f?.width_px !== MAP_W || f.height_px !== MAP_H || f.metres_per_px !== METRES_PER_PX)
    throw new Error('assets/map/geometry.json is not a 754x505 frame at 3 m/px (rebuild it with build_map_frame.py)')
  return g
}

/** Canvas position of the geometry origin (the frame centre). */
export function originPx(): Pt {
  return geometry().frame.origin_px
}

/** One surf spot as the map draws it. Positions are canvas px (754x505, top-left origin). */
export interface MapSpot {
  id: SpotId
  /** "Beach 90th" */
  name: string
  /** "B90": the code the map tags use */
  short: string
  /** pin centre: on the sand at the spot's jetty */
  pin: Pt
  lat: number
  lon: number
  /** nearest boardwalk point to the south end of the spot's street */
  boardwalk: Pt
  /** landward end of the spot's jetty */
  jettyRoot: Pt
  /** the spot's A/S train station */
  station: Pt
  /** shore normal pointing out to sea, from a line fit to the local shoreline (degrees true) */
  shoreNormalDeg: number
  /** shoreline bearing, 0..180 (degrees true); map tags along the beach rotate by 90 − this */
  shorelineBearingDeg: number
}

/** Both spots, west to east (b90, b67), as built into assets/map/geometry.json. */
export function mapSpots(): readonly MapSpot[] {
  return geometry().spots.map((s) => ({
    id: s.id,
    name: s.name,
    short: s.short,
    pin: s.pin.px,
    lat: s.pin.lat,
    lon: s.pin.lon,
    boardwalk: s.boardwalk.px,
    jettyRoot: s.jetty.root_px,
    station: s.station.px,
    shoreNormalDeg: s.orientation.shore_normal_to_ocean_deg_true,
    shorelineBearingDeg: s.orientation.shoreline_bearing_deg_true,
  }))
}

/** The spot with this id; unknown or missing ids fall back to b90 (the payload's default). */
export function mapSpot(id: string | undefined): MapSpot {
  const all = mapSpots()
  return all.find((s) => s.id === id) ?? all.find((s) => s.id === 'b90')!
}

/** Geometry metres → canvas px. */
export function toScreen(p: Pt): Pt {
  const [ox, oy] = originPx()
  return [ox + p[0] / METRES_PER_PX, oy - p[1] / METRES_PER_PX]
}

/** Flattens a GeoJSON-ish coordinate nest into rings/lines of points. */
function flatRings(c: unknown): Pt[][] {
  if (!Array.isArray(c) || c.length === 0) return []
  if (typeof c[0] === 'number') return [[c as unknown as Pt]]
  if (Array.isArray(c[0]) && typeof c[0][0] === 'number') return [c as Pt[]]
  return c.flatMap((r) => flatRings(r))
}

function screenRings(layer: string, pred: (f: Feature) => boolean = () => true): Pt[][] {
  return (geometry().layers[layer] ?? []).filter(pred).flatMap((f) => flatRings(f.coords).map((r) => r.map(toScreen)))
}

type Interval = readonly [number, number]

function intervalsAt(y: number, polys: Pt[][]): Interval[] {
  const xs: number[] = []
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i]!
      const [x2, y2] = poly[(i + 1) % poly.length]!
      if ((y1 <= y && y < y2) || (y2 <= y && y < y1)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1))
    }
  }
  xs.sort((a, b) => a - b)
  const out: Interval[] = []
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i]!, xs[i + 1]!])
  return out
}

function union(iv: Interval[]): Interval[] {
  const sorted = [...iv].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out: [number, number][] = []
  for (const [s, e] of sorted) {
    const last = out[out.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

function subtract(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = []
  for (const seg of a) {
    let segs: Interval[] = [seg]
    for (const [bs, be] of b) {
      const next: Interval[] = []
      for (const [cs, ce] of segs) {
        if (be <= cs || bs >= ce) next.push([cs, ce])
        else {
          if (bs > cs) next.push([cs, bs])
          if (be < ce) next.push([be, ce])
        }
      }
      segs = next
    }
    out.push(...segs)
  }
  return out
}

interface Mask {
  ocean: Pt[][]
  landAndBeach: Pt[][]
  coast: Pt[]
}

let mask: Mask | undefined

function oceanMask(): Mask {
  if (!mask) {
    const coast = screenRings('coastline', (f) => f.name === 'Atlantic shoreline')[0]
    if (!coast) throw new Error('geometry.json has no "Atlantic shoreline" coastline')
    mask = {
      ocean: screenRings('water', (f) => f.name === 'Atlantic Ocean'),
      landAndBeach: [...screenRings('land'), ...screenRings('beach')],
      coast,
    }
  }
  return mask
}

/** True when canvas pixel (x, y) is open Atlantic (not land, beach or Jamaica Bay). Sampled on the row centre. */
export function inOcean(x: number, y: number): boolean {
  const m = oceanMask()
  const yc = y + 0.5
  const iv = subtract(union(intervalsAt(yc, m.ocean)), union(intervalsAt(yc, m.landAndBeach)))
  return iv.some(([s, e]) => s <= x && x <= e)
}

/** Distance in px from (x, y) to the Atlantic shoreline polyline. */
export function distToCoastPx(x: number, y: number): number {
  const c = oceanMask().coast
  let best = Infinity
  for (let i = 0; i + 1 < c.length; i++) {
    const [x1, y1] = c[i]!
    const [x2, y2] = c[i + 1]!
    const dx = x2 - x1
    const dy = y2 - y1
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)))
  }
  return best
}
