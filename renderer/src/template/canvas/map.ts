import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import type { SpotId } from '../../contract/variants'
import { assetText } from './assets'
import { arrowGeometry, norm360, vec } from './bearing'
import { INK, type InkName } from './ink'
import { MAP_H, MAP_W, distToCoastPx, inOcean, mapSpot, mapSpots, METRES_PER_PX, type MapSpot } from './mapGeometry'
import { parseRefractionProfile, snellProfile, swellFromAtDepth, type RefractionStep } from './refraction'
import { STYLE, type StyleName } from './fontMetrics'
import { recolorSvg, type CanvasInks } from './recolor'
import { fitText, measure, n, rect, rectPath, svgDocument, textLine } from './svg'

type MapData = RenderPayload['map']
type Spot = RenderPayload['spot']

/*
 * Map canvas, 754×505, origin at the canvas top-left (Map panel 32,88 + canvas offset 3,44 = absolute 35,132).
 *
 * One frame shows both surf spots, Beach 90th (b90) and Beach 67th (b67), ~1.3 km apart along the boardwalk
 * (design-source/scripts/build_map_frame.py framed it). The payload's spot.id picks the active spot: it gets the
 * solid red pin and the black tag, the other a dithered ("faded") red pin and a plain paper tag.
 *
 * Layer order is the Figma "Map Canvas" (4:12) child order after figma-history 012/014:
 *   paper, base layers (assets/map/map-base-layers.svg, HANDOFF 5.2 order), wind arrows, swell arrows, stations,
 *   spot pins, labels, legend, compass.
 * The arrow grids, compass and legend are ports of design-source/scripts/build_map_layers.py; the label style and
 * the legend's top-right placement come from figma-history 006, 007, 012, 013 and 014.
 */

/** Compass ring: centre and radius in canvas px (build_map_layers.py COMPASS_C / COMPASS_R). */
export const COMPASS = { cx: 668, cy: 412, r: 70 } as const
/** Arrow grid pitch in px. Rows are staggered by half a pitch. */
export const GRID_PX = 58

const BASE_LAYERS = [
  'water-scanlines', 'parks', 'beach', 'shoreline', 'streets-minor', 'streets-major', 'subway', 'subway-ties',
  'boardwalk', 'jetties',
] as const

/** Inner markup of one `<g id>` layer of the base SVG. */
export function baseLayer(id: string): string {
  const svg = assetText('map/map-base-layers.svg')
  const open = `<g id="${id}">`
  const start = svg.indexOf(open)
  if (start < 0) throw new Error(`map-base-layers.svg has no layer ${id}`)
  const end = svg.indexOf('</g>', start)
  return svg.slice(start + open.length, end)
}

// ---------------------------------------------------------------- legend

const LEGEND_MARGIN = 8
/** Auto-layout legend (figma 006/007): 10 px padding inside a 2 px stroke that counts toward layout, rows 6 px apart. */
const LEGEND_INSET = 12
const LEGEND_GAP = 6
const ROW_GAP = 8
const GLYPH_W = 30
const GLYPH_H = 14
const SCALE_HOLDER: readonly [number, number] = [102, 8]
const SCALE_TEXT = '300 M'
/** SWELL / WIND row height: the tallest child (Data/XS line, 18 px). */
const ROW_H = Math.max(GLYPH_H, STYLE['Label/M'].lineHeight, STYLE['Data/XS'].lineHeight)
/** Widest the legend may grow (the sample's is 270 px); longer swell / wind values are cut with an ellipsis. */
export const LEGEND_MAX_W = 420

export interface LegendLayout {
  x: number
  y: number
  w: number
  h: number
}

function legendRowWidth(label: string, value: string): number {
  return GLYPH_W + ROW_GAP + measure('Label/M', label) + ROW_GAP + measure('Data/XS', value)
}

/** The legend's SWELL and WIND values, each cut to fit LEGEND_MAX_W. */
export function legendValues(map: MapData): { swell: string; wind: string } {
  const fit = (label: string, value: string) =>
    fitText('Data/XS', value, LEGEND_MAX_W - 2 * LEGEND_INSET - (GLYPH_W + ROW_GAP + measure('Label/M', label) + ROW_GAP))
  return { swell: fit('SWELL', map.swell_label), wind: fit('WIND', map.wind_label) }
}

/** Legend box, pinned top-right: x = 754 − 8 − round(width), as figma-history 014 placed it. */
export function legendLayout(map: MapData): LegendLayout {
  const v = legendValues(map)
  const content = Math.max(
    legendRowWidth('SWELL', v.swell),
    legendRowWidth('WIND', v.wind),
    SCALE_HOLDER[0] + ROW_GAP + measure('Label/M', SCALE_TEXT),
  )
  const w = content + 2 * LEGEND_INSET
  const h = 2 * LEGEND_INSET + 2 * ROW_H + 2 * LEGEND_GAP + STYLE['Label/M'].lineHeight
  return { x: MAP_W - LEGEND_MARGIN - Math.round(w), y: LEGEND_MARGIN, w, h }
}

const SWELL_GLYPH = `<path d="M2 7L18 7" stroke="${INK.blue}" stroke-width="4" fill="none"/><path d="M29 7L17 1L17 13Z" fill="${INK.blue}"/>`
const WIND_GLYPH = `<path d="M2 7L27 7M20 2L27 7L20 12M2 7L6 1M7 7L11 1" stroke="${INK.red}" stroke-width="2" fill="none"/>`

function legendSvg(map: MapData, box: LegendLayout): string {
  const x0 = box.x + LEGEND_INSET
  const centre = (top: number, h: number) => top + (ROW_H - h) / 2
  const parts = [rect(box.x + 1, box.y + 1, box.w - 2, box.h - 2, 'paper', `stroke="${INK.black}" stroke-width="2"`)]
  const v = legendValues(map)
  const rows: [string, string, string][] = [
    [SWELL_GLYPH, 'SWELL', v.swell],
    [WIND_GLYPH, 'WIND', v.wind],
  ]
  let top = box.y + LEGEND_INSET
  for (const [glyph, label, value] of rows) {
    parts.push(`<g transform="translate(${n(x0)} ${n(centre(top, GLYPH_H))})">${glyph}</g>`)
    const lx = x0 + GLYPH_W + ROW_GAP
    parts.push(textLine('Label/M', 'black', label, { left: lx, top: centre(top, STYLE['Label/M'].lineHeight) }))
    const vx = lx + measure('Label/M', label) + ROW_GAP
    parts.push(textLine('Data/XS', 'black', value, { left: vx, top: centre(top, STYLE['Data/XS'].lineHeight) }))
    top += ROW_H + LEGEND_GAP
  }
  // Scale row (figma 007): the 300 m bar in a 102×8 holder at (1, 1), then the caption; row height = caption.
  const capH = STYLE['Label/M'].lineHeight
  const holderTop = top + (capH - SCALE_HOLDER[1]) / 2
  parts.push(scaleBar(x0 + 1, holderTop + 1))
  parts.push(textLine('Label/M', 'black', SCALE_TEXT, { left: x0 + SCALE_HOLDER[0] + ROW_GAP, top }))
  return parts.join('')
}

/** 300 m bar: six 50 m blocks alternating black / paper with a 1 px black outline (build_map_layers.py scale-bar). */
export function scaleBar(x: number, y: number): string {
  const blk = 50 / METRES_PER_PX
  let out = ''
  for (let i = 0; i < 6; i++) {
    const fill: InkName = i % 2 === 0 ? 'black' : 'paper'
    out += rect(x + Math.round(i * blk * 10) / 10, y, Math.round(blk * 10) / 10, 6, fill, `stroke="${INK.black}" stroke-width="1"`)
  }
  return out
}

// ---------------------------------------------------------------- arrow fields

export interface ArrowCell {
  x: number
  y: number
  /** Direction the swell or wind comes from, degrees true. */
  fromDeg: number
  /** Direction of travel (fromDeg + 180): arrows point this way. */
  travelDeg: number
}

/** Swell arrows: 40 px long (at 10 s; see swellArrowLength) with a 13 × 13 px head. Wind arrows: 28 px, 8 px chevron. */
const SWELL_LEN = 40
const SWELL_HEAD = 13
const WIND_LEN = 28
const WIND_HEAD = 8

/**
 * Depths the arrows are drawn at. The real nearshore (≈ 1:85, 2–10 m across the whole frame) refracts every swell
 * to within a few degrees of the shore normal, so the field would look the same for any swell. Instead each arrow's
 * offshore rank (by distance to the shoreline) maps geometrically onto NEAR_DEPTH_M … the deep-water depth: the
 * nearest arrows show the 2 m direction, and the outermost quarter shows the open-ocean direction itself.
 */
export const NEAR_DEPTH_M = 2
/** Depth that counts as deep water for the drawing: at least 40 m, and past the profile's deepest row. */
export const DEEP_DEPTH_M = 40
/** Share of arrows, the farthest offshore, drawn at the open-ocean direction. */
export const OUTER_FRAC = 0.25

/** No wind arrows or compass needle under 1 mph: calm air has no direction worth drawing. */
function isCalm(map: MapData): boolean {
  return map.wind_mph !== undefined && map.wind_mph < 1
}

function blocked(x: number, y: number, pad: number, legend: LegendLayout): boolean {
  if (Math.hypot(x - COMPASS.cx, y - COMPASS.cy) < COMPASS.r + 26 + pad) return true
  return legend.x - pad < x && x < legend.x + legend.w + pad && legend.y - pad < y && y < legend.y + legend.h + pad
}

/** The refraction profile to draw with: the payload's, else a Snell profile from the swell period (default 10 s). */
export function effectiveProfile(map: MapData, spot: Spot): RefractionStep[] {
  const given = parseRefractionProfile(map.refraction_profile)
  if (given.length) return given
  return snellProfile(map.swell_from_deg, map.swell_period_s && map.swell_period_s > 0 ? map.swell_period_s : 10, spot.shore_normal_deg)
}

/**
 * `profile` closed off with the open-ocean direction one step past its deepest row, so arrows blend smoothly from
 * the last refracted row into deep water. Returns the profile and the depth that row sits at.
 */
export function drawingProfile(profile: readonly RefractionStep[], deepFromDeg: number): { rows: RefractionStep[]; deepM: number } {
  const last = profile.length ? profile[profile.length - 1]!.depth_m : 0
  const deepM = Math.max(DEEP_DEPTH_M, last + 10)
  return { rows: [...profile, { depth_m: deepM, arrow_from_deg: norm360(deepFromDeg) }], deepM }
}

/** Drawing depth for offshore rank `f` (0 = nearest the beach, 1 = farthest out). */
export function depthForRank(f: number, deepM: number): number {
  const t = Math.max(0, Math.min(1, f / (1 - OUTER_FRAC)))
  return NEAR_DEPTH_M * (deepM / NEAR_DEPTH_M) ** t
}

/** Swell arrow length: 40 px for a 10 s swell, a little longer for groundswell and shorter for windswell (34–46). */
export function swellArrowLength(map: MapData): number {
  const t = map.swell_period_s && map.swell_period_s > 0 ? map.swell_period_s : 10
  return Math.round(Math.max(34, Math.min(46, SWELL_LEN + 1.25 * (t - 10))))
}

export interface SwellCell extends ArrowCell {
  /** distance to the Atlantic shoreline, px */
  offshorePx: number
  /** offshore rank in [0, 1]: 0 nearest the beach, 1 farthest out (ties share a rank) */
  rank: number
  /** depth the direction was read at, m */
  depthM: number
}

/**
 * Swell grid (build_map_layers.py): 58 px staggered lattice, open ocean only, at least 16 px off the shoreline, clear
 * of the compass and legend. Directions come from the refraction profile at each arrow's drawing depth
 * (depthForRank), so the outer rows show the open-ocean swell and the rows nearest the beach bend toward the normal.
 */
export function swellArrowCells(map: MapData, spot: Spot): SwellCell[] {
  const legend = legendLayout(map)
  const { rows, deepM } = drawingProfile(effectiveProfile(map, spot), map.swell_from_deg)
  const sites: { x: number; y: number; d: number }[] = []
  for (let j = 0, y = 30; y < MAP_H - 10; j++, y += GRID_PX) {
    const off = j % 2 ? GRID_PX / 2 : 0
    for (let x = 24 + off; x < MAP_W - 16; x += GRID_PX) {
      if (!inOcean(x, y) || blocked(x, y, 14, legend)) continue
      const d = distToCoastPx(x, y)
      if (d >= 16) sites.push({ x, y, d })
    }
  }
  const sorted = sites.map((s) => s.d).sort((a, b) => a - b)
  const rankOf = (d: number) => {
    if (sorted.length < 2) return 1
    const lo = sorted.indexOf(d)
    const hi = sorted.lastIndexOf(d)
    return (lo + hi) / 2 / (sorted.length - 1)
  }
  return sites.map(({ x, y, d }) => {
    const rank = rankOf(d)
    const depthM = depthForRank(rank, deepM)
    const fromDeg = swellFromAtDepth(rows, map.swell_from_deg, depthM)
    return { x, y, fromDeg, travelDeg: norm360(fromDeg + 180), offshorePx: d, rank, depthM }
  })
}

/** Wind grid: offset half a pitch from the swell grid, every other cell, uniform direction (no refraction). */
export function windArrowCells(map: MapData): ArrowCell[] {
  if (isCalm(map)) return []
  const legend = legendLayout(map)
  const cells: ArrowCell[] = []
  for (let j = 0, y = 30 + GRID_PX / 2; y < MAP_H - 10; j++, y += GRID_PX) {
    const off = j % 2 ? 0 : GRID_PX / 2
    for (let i = 0, x = 24 + off + GRID_PX / 2; x < MAP_W - 16; i++, x += GRID_PX) {
      if ((i + j) % 2 || !inOcean(x, y) || blocked(x, y, 8, legend) || distToCoastPx(x, y) < 14) continue
      cells.push({ x, y, fromDeg: norm360(map.wind_from_deg), travelDeg: norm360(map.wind_from_deg + 180) })
    }
  }
  return cells
}

const P = (x: number, y: number) => `${n(x)} ${n(y)}`

/** Blue swell arrows: 9 px paper halo (5 px around the head) under a 4 px shaft and solid head. */
export function swellArrowsSvg(cells: readonly ArrowCell[], length = SWELL_LEN): string {
  if (!cells.length) return ''
  const shafts: string[] = []
  const heads: string[] = []
  for (const c of cells) {
    const a = arrowGeometry(c.x, c.y, c.travelDeg, length, SWELL_HEAD)
    const [px, py] = a.p
    const hw = SWELL_HEAD / 2
    shafts.push(`M${P(...a.tail)}L${P(...a.base)}`)
    heads.push(`M${P(...a.tip)}L${P(a.base[0] + px * hw, a.base[1] + py * hw)}L${P(a.base[0] - px * hw, a.base[1] - py * hw)}Z`)
  }
  const s = shafts.join('')
  const h = heads.join('')
  return (
    `<path d="${s}" fill="none" stroke="${INK.paper}" stroke-width="9" stroke-linecap="square"/>` +
    `<path d="${h}" fill="${INK.paper}" stroke="${INK.paper}" stroke-width="5" stroke-linejoin="miter"/>` +
    `<path d="${s}" fill="none" stroke="${INK.blue}" stroke-width="4" stroke-linecap="butt"/>` +
    `<path d="${h}" fill="${INK.blue}"/>`
  )
}

/** Red wind arrows: shaft, open chevron head, two feather ticks at the tail; 2 px red over a 6 px paper halo. */
export function windArrowsSvg(cells: readonly ArrowCell[]): string {
  if (!cells.length) return ''
  const d: string[] = []
  for (const c of cells) {
    const a = arrowGeometry(c.x, c.y, c.travelDeg, WIND_LEN, WIND_HEAD)
    const [ux, uy] = a.u
    const [px, py] = a.p
    const { tip } = a
    d.push(`M${P(...a.tail)}L${P(...tip)}`)
    d.push(`M${P(a.base[0] + px * 6, a.base[1] + py * 6)}L${P(...tip)}L${P(a.base[0] - px * 6, a.base[1] - py * 6)}`)
    for (const k of [0, 5]) {
      const bx = a.tail[0] + ux * k
      const by = a.tail[1] + uy * k
      d.push(`M${P(bx, by)}L${P(bx - ux * 5 + px * 6, by - uy * 5 + py * 6)}`)
    }
  }
  const path = d.join('')
  const common = 'fill="none" stroke-linecap="square" stroke-linejoin="miter"'
  return (
    `<path d="${path}" ${common} stroke="${INK.paper}" stroke-width="6"/>` +
    `<path d="${path}" ${common} stroke="${INK.red}" stroke-width="2"/>`
  )
}

// ---------------------------------------------------------------- compass

/** Point at `bearing` and radius `r` from the compass centre. Negative r goes through to the far side. */
export function compassPoint(bearing: number, r: number): [number, number] {
  const [ux, uy] = vec(bearing)
  return [COMPASS.cx + ux * r, COMPASS.cy + uy * r]
}

/** Wind sectors (from-directions, clockwise ranges) fixed by the shore normal: offshore/onshore are ±45° windows. */
export function windSectors(shoreNormalDeg: number): Record<'offshore' | 'onshore' | 'crossA' | 'crossB', [number, number]> {
  const nrm = norm360(shoreNormalDeg)
  return {
    offshore: [norm360(nrm + 135), norm360(nrm + 225)],
    crossA: [norm360(nrm + 225), norm360(nrm - 45)],
    onshore: [norm360(nrm - 45), norm360(nrm + 45)],
    crossB: [norm360(nrm + 45), norm360(nrm + 135)],
  }
}

function sectorPath(b0: number, b1: number, r0: number, r1: number): string {
  const span = norm360(b1 - b0)
  const steps = Math.max(2, Math.floor(span / 3))
  const pts: [number, number][] = []
  for (let i = 0; i <= steps; i++) pts.push(compassPoint(b0 + (span * i) / steps, r1))
  for (let i = steps; i >= 0; i--) pts.push(compassPoint(b0 + (span * i) / steps, r0))
  return 'M' + pts.map((p) => P(...p)).join('L') + 'Z'
}

/** Geometry of a compass needle: from the rim at the from-direction, through the centre, tip at 0.42 r beyond. */
export function compassNeedle(fromDeg: number): { tail: [number, number]; tip: [number, number]; base: [number, number]; travelDeg: number } {
  const R = COMPASS.r
  const tail = compassPoint(fromDeg, R - 8)
  const tip = compassPoint(fromDeg, -R * 0.42)
  const travelDeg = norm360(fromDeg + 180)
  const [ux, uy] = vec(travelDeg)
  return { tail, tip, base: [tip[0] - ux * 14, tip[1] - uy * 14], travelDeg }
}

function needleSvg(fromDeg: number, ink: InkName, w: number): string {
  const { tail, tip, base, travelDeg } = compassNeedle(fromDeg)
  const [ux, uy] = vec(travelDeg)
  const [px, py] = [-uy, ux]
  const line = `M${P(...tail)}L${P(...base)}`
  return (
    `<path d="${line}" stroke="${INK.paper}" stroke-width="${w + 4}" fill="none"/>` +
    `<path d="${line}" stroke="${INK[ink]}" stroke-width="${w}" fill="none"/>` +
    `<path d="M${P(...tip)}L${P(base[0] + px * 8, base[1] + py * 8)}L${P(base[0] - px * 8, base[1] - py * 8)}Z" fill="${INK[ink]}" stroke="${INK.paper}" stroke-width="2"/>`
  )
}

export function compassSvg(map: MapData, spot: Spot): string {
  const { cx, cy, r: R } = COMPASS
  const nrm = norm360(spot.shore_normal_deg)
  const sec = windSectors(nrm)
  const out: string[] = [
    `<circle cx="${cx}" cy="${cy}" r="${R + 4}" fill="${INK.paper}" stroke="${INK.black}" stroke-width="3"/>`,
    `<path d="${sectorPath(...sec.offshore, R - 10, R)}" fill="${INK.green}"/>`,
    `<path d="${sectorPath(...sec.onshore, R - 10, R)}" fill="${INK.red}"/>`,
    `<path d="${sectorPath(...sec.crossA, R - 10, R)}" fill="${INK.yellow}"/>`,
    `<path d="${sectorPath(...sec.crossB, R - 10, R)}" fill="${INK.yellow}"/>`,
  ]
  const ticks: string[] = []
  for (let i = 0; i < 16; i++) {
    const b = i * 22.5
    ticks.push(`M${P(...compassPoint(b, i % 4 === 0 ? R - 22 : R - 16))}L${P(...compassPoint(b, R - 11))}`)
  }
  out.push(`<path d="${ticks.join('')}" stroke="${INK.black}" stroke-width="2" fill="none"/>`)
  out.push(`<circle cx="${cx}" cy="${cy}" r="${R - 10}" fill="none" stroke="${INK.black}" stroke-width="1"/>`)
  // Beach: a sand bar along the shoreline bearing, sand on the land side of the centre line.
  const shore = nrm - 90
  const a0 = compassPoint(shore, R - 26)
  const a1 = compassPoint(shore + 180, R - 26)
  const [nx, ny] = vec(nrm)
  out.push(
    `<path d="M${P(...a0)}L${P(...a1)}L${P(a1[0] - nx * 7, a1[1] - ny * 7)}L${P(a0[0] - nx * 7, a0[1] - ny * 7)}Z" fill="${INK.yellow}" stroke="${INK.black}" stroke-width="2"/>`,
  )
  out.push(`<path d="M${P(...compassPoint(nrm, 4))}L${P(...compassPoint(nrm, R - 26))}" stroke="${INK.black}" stroke-width="2" stroke-dasharray="3 3" fill="none"/>`)
  out.push(needleSvg(map.swell_from_deg, 'blue', 5))
  if (!isCalm(map)) out.push(needleSvg(map.wind_from_deg, 'red', 3))
  out.push(rect(cx - 3, cy - 3, 6, 6, 'black'))
  return out.join('')
}

// ---------------------------------------------------------------- spots

/**
 * Active pin: the Figma B90 marker, a 14 px red square under a 2 px paper stroke (12 px of solid red in a 16 px
 * footprint), centred on the whole pixel nearest the spot.
 */
function activePinSvg(cx: number, cy: number): string {
  return rect(cx - 7, cy - 7, 14, 14, 'red', `stroke="${INK.paper}" stroke-width="2"`)
}

/**
 * Inactive pin, "faded red" on a panel with no tints: the same 16 px paper footprint, a 2 px red frame round a 2 px
 * red/paper checker, which reads as a lighter, secondary red on e-paper and stays a crisp square.
 */
function inactivePinSvg(cx: number, cy: number): string {
  const x0 = cx - 8
  const y0 = cy - 8
  let checker = ''
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if ((i + j) % 2 === 0) checker += rectPath(x0 + 4 + 2 * i, y0 + 4 + 2 * j, 2, 2)
  return (
    rect(x0, y0, 16, 16, 'paper') +
    `<path d="${rectPath(x0 + 2, y0 + 2, 12, 12)}${rectPath(x0 + 4, y0 + 4, 8, 8)}${checker}" fill="${INK.red}" fill-rule="evenodd"/>`
  )
}

/** Canvas pixel the pin of `spot` is centred on. */
export function pinCentre(spot: MapSpot): [number, number] {
  return [Math.round(spot.pin[0]), Math.round(spot.pin[1])]
}

/** Both pins, the inactive one first so the active one is never drawn under it. */
export function spotPinsSvg(activeId: SpotId): string {
  const spots = mapSpots()
  const inactive = spots.filter((s) => s.id !== activeId).map((s) => inactivePinSvg(...pinCentre(s)))
  const active = spots.filter((s) => s.id === activeId).map((s) => activePinSvg(...pinCentre(s)))
  return [...inactive, ...active].join('')
}

// ---------------------------------------------------------------- labels

export interface MapLabel {
  text: string
  style: Extract<StyleName, 'Label/M' | 'Label/L'>
  ink: InkName
  bg: InkName
  /** Rotation in degrees counter-clockwise (Figma's convention). */
  angle: number
  /** Figma place(node, ax, ay, angle, halign) arguments, or the tag's top-left when Figma set x/y directly. */
  pos: { anchor: readonly [number, number]; halign: 'left' | 'center' } | { topLeft: readonly [number, number] }
}

const at = (x: number, y: number, halign: 'left' | 'center' = 'center') => ({ anchor: [x, y] as const, halign })

/**
 * Road, water and compass labels for the two-spot frame, in the design's paper-backed rotated Silkscreen tags
 * (figma-history 006/007/014 style). Anchors sit on or beside the named line; angles follow it.
 */
export const MAP_LABELS: readonly MapLabel[] = [
  { text: 'ROCKAWAY BEACH BLVD', style: 'Label/M', ink: 'black', bg: 'paper', angle: 11, pos: at(330, 118) },
  { text: 'SHORE FRONT PKWY', style: 'Label/M', ink: 'black', bg: 'paper', angle: 5.8, pos: at(355, 190) },
  { text: 'A/S LINE', style: 'Label/M', ink: 'black', bg: 'paper', angle: 5, pos: at(410, 42) },
  { text: 'JAMAICA BAY', style: 'Label/M', ink: 'blue', bg: 'paper', angle: 0, pos: { topLeft: [6, 8] } },
  { text: 'ATLANTIC OCEAN', style: 'Label/L', ink: 'blue', bg: 'paper', angle: 0, pos: at(330, 489) },
  { text: 'N', style: 'Label/L', ink: 'black', bg: 'paper', angle: 0, pos: at(668, 324) },
]

/** Jetty tag: left end this far west of the pin along the beach, as the Figma B90 JETTY tag sat (006). */
const JETTY_TAG_DX = -98

/**
 * The tags each spot adds: its jetty (black tag, paper text when active; a plain paper tag when not), turned to the
 * local shoreline, and its A/S station ("B90 ST" beside the station square, as 006 placed it).
 */
export function spotLabels(activeId: SpotId): MapLabel[] {
  return mapSpots().flatMap((s): MapLabel[] => {
    const [px, py] = pinCentre(s)
    const on = s.id === activeId
    return [
      {
        text: `${s.short} JETTY`, style: 'Label/M', ink: on ? 'paper' : 'black', bg: on ? 'black' : 'paper',
        angle: Math.round((90 - s.shorelineBearingDeg) * 10) / 10, pos: at(px + JETTY_TAG_DX, py, 'left'),
      },
      { text: `${s.short} ST`, style: 'Label/M', ink: 'black', bg: 'paper', angle: 0, pos: at(Math.round(s.station[0]) + 12, Math.round(s.station[1]) - 1, 'left') },
    ]
  })
}

/** Every label on the canvas for this active spot: roads and water first, then the spot tags on top. */
export function mapLabels(activeId: SpotId): MapLabel[] {
  return [...MAP_LABELS, ...spotLabels(activeId)]
}

/** Tag padding: 4 px left/right, 2 px top/bottom around one line of text. */
const TAG_PAD_X = 4
const TAG_PAD_Y = 2

export interface PlacedLabel {
  label: MapLabel
  /** Unrotated top-left; the tag rotates about this corner. */
  x: number
  y: number
  w: number
  h: number
}

/** Figma's place(): positions the top-left so the anchor lands on (ax, ay) after rotation, rounded to px. */
export function placeLabel(label: MapLabel): PlacedLabel {
  const w = measure(label.style, label.text) + 2 * TAG_PAD_X
  const h = STYLE[label.style].lineHeight + 2 * TAG_PAD_Y
  if ('topLeft' in label.pos) return { label, x: label.pos.topLeft[0], y: label.pos.topLeft[1], w, h }
  const [ax, ay] = label.pos.anchor
  const th = (label.angle * Math.PI) / 180
  const ox = label.pos.halign === 'left' ? 0 : w / 2
  const x = Math.round(ax - (ox * Math.cos(th) + (h / 2) * Math.sin(th)))
  const y = Math.round(ay - (-ox * Math.sin(th) + (h / 2) * Math.cos(th)))
  return { label, x, y, w, h }
}

/** Axis-aligned bounds of a placed tag after its rotation about the top-left corner. */
export function labelBounds(p: PlacedLabel): LegendLayout {
  const th = (p.label.angle * Math.PI) / 180
  const c = Math.cos(th)
  const sn = Math.sin(th)
  const pts = [[0, 0], [p.w, 0], [0, p.h], [p.w, p.h]].map(([u, v]) => [p.x + u! * c + v! * sn, p.y - u! * sn + v! * c] as const)
  const xs = pts.map((q) => q[0])
  const ys = pts.map((q) => q[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

const overlaps = (a: LegendLayout, b: LegendLayout, pad = 0) =>
  a.x < b.x + b.w + pad && b.x - pad < a.x + a.w && a.y < b.y + b.h + pad && b.y - pad < a.y + a.h

/**
 * The labels to draw for this payload and active spot: every label that keeps clear of the legend box. The legend
 * grows leftward with long swell/wind values and hides B67's station; a tag it would half cover is left out.
 */
export function placedMapLabels(map: MapData, activeId: SpotId): PlacedLabel[] {
  const legend = legendLayout(map)
  return mapLabels(activeId).map(placeLabel).filter((p) => !overlaps(labelBounds(p), legend, 2))
}

function labelSvg(p: PlacedLabel): string {
  const { label, x, y, w, h } = p
  const body = (ox: number, oy: number, snap: boolean) =>
    rect(ox, oy, w, h, label.bg) + textLine(label.style, label.ink, label.text, { left: ox + TAG_PAD_X, top: oy + TAG_PAD_Y, snap })
  if (!label.angle) return body(x, y, true)
  return `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(-label.angle)})">${body(0, 0, false)}</g>`
}

// ---------------------------------------------------------------- document

export interface MapCanvasOptions {
  /** the theme's ink remap (cyanotype, night mode); default: the plain inks */
  inks?: CanvasInks
}

/**
 * Map canvas as a complete SVG document string, 754×505, origin at the map canvas top-left (absolute 35,132). Both
 * spots are on it; `spot.id` (default b90) is the active one.
 */
export function mapCanvasSvg(map: RenderPayload['map'], spot: RenderPayload['spot'], opts: MapCanvasOptions = {}): string {
  const legend = legendLayout(map)
  const active = mapSpot(spot.id).id
  const body = [
    rect(0, 0, MAP_W, MAP_H, 'paper'),
    ...BASE_LAYERS.map((id) => `<g id="${id}">${baseLayer(id)}</g>`),
    `<g id="wind-arrows">${windArrowsSvg(windArrowCells(map))}</g>`,
    `<g id="swell-arrows">${swellArrowsSvg(swellArrowCells(map, spot), swellArrowLength(map))}</g>`,
    `<g id="station">${baseLayer('station')}</g>`,
    `<g id="spot-pins">${spotPinsSvg(active)}</g>`,
    `<g id="labels">${placedMapLabels(map, active).map(labelSvg).join('')}</g>`,
    `<g id="legend">${legendSvg(map, legend)}</g>`,
    `<g id="compass">${compassSvg(map, spot)}</g>`,
  ]
  return recolorSvg(svgDocument(MAP_W, MAP_H, body.join('')), opts.inks)
}
