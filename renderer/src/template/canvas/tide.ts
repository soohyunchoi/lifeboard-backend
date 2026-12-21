import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { INK } from './ink'
import { STYLE, baselineOffset } from './fontMetrics'
import { recolorSvg, type CanvasInks } from './recolor'
import { fitText, measure, n, rect, rectPath, svgDocument, textLine } from './svg'

type Tide = RenderPayload['tide']

/*
 * Tide chart, ported from the Figma build (figma-history 009, "Tide Chart" frame in the Tide panel). Every chart
 * child was placed in the chart frame's own coordinates, so HANDOFF 5.3's formulas are chart-frame formulas:
 *
 *   x = 12 + 18·hour      y = 190 − 30·ft      (origin = chart frame top-left)
 *
 * The frame sits at (12, 52) in the Tide panel (32, 664), so on the dashboard x_abs = 56 + 18·hour and
 * y_abs = 906 − 30·ft. Hour 0 is local midnight, hour 24 the next midnight (x 12 … 444); 0 ft MLLW is y 190 and
 * the feet axis is labelled 0 … 5 ft (y 190 … 40).
 */
export const TIDE_W = 468
export const TIDE_H = 236
/** Plot origin and scale (chart-frame px). */
export const X0 = 12
export const PX_PER_HOUR = 18
export const Y0 = 190
export const PX_PER_FT = 30
/** Width of one stepped curve segment. */
export const STEP_PX = 6
/** 24 h / 6 px = 72 steps. */
export const STEPS = (24 * PX_PER_HOUR) / STEP_PX
const X_END = X0 + 24 * PX_PER_HOUR // 444

const AXIS_Y = 198
const BAR_Y = 202
const BAR_H = 8
const FEET_AXIS_X = 446
/** Curve rows are clamped so the 3 px stroke stays between the chart top and the time axis. */
const CURVE_MIN_Y = 1
const CURVE_MAX_Y = 195

export const hourToX = (hour: number): number => X0 + PX_PER_HOUR * hour
export const ftToY = (ft: number): number => Y0 - PX_PER_FT * ft

/** Catmull-Rom through the 25 hourly points (end points repeated), evaluated at fractional hour `t` in [0, 24]. */
export function catmullRom(curve: readonly number[], t: number): number {
  const last = curve.length - 1
  const tt = Math.max(0, Math.min(last, t))
  const i = Math.min(Math.floor(tt), last - 1)
  const u = tt - i
  const p0 = curve[Math.max(i - 1, 0)]!
  const p1 = curve[i]!
  const p2 = curve[i + 1]!
  const p3 = curve[Math.min(i + 2, last)]!
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u)
}

/** Hour at the centre of step column c (x = 12 + 6c + 3). */
export const columnHour = (c: number): number => (STEP_PX * c + STEP_PX / 2) / PX_PER_HOUR

/** Pixel row of each of the 72 curve steps: the spline sampled at the column centre, rounded, clamped. */
export function curveRows(curve: readonly number[]): number[] {
  const rows: number[] = []
  for (let c = 0; c < STEPS; c++) {
    const y = Math.round(ftToY(catmullRom(curve, columnHour(c))))
    rows.push(Math.max(CURVE_MIN_Y, Math.min(CURVE_MAX_Y, y)))
  }
  return rows
}

/**
 * Stepped curve path: horizontal runs at y + 0.5 joined by vertical risers at x + 0.5 on step boundaries, so a 3 px
 * stroke covers whole pixel rows y−1 … y+1 and columns b−1 … b+1.
 */
export function curvePath(rows: readonly number[]): string {
  let d = `M${X0} ${n(rows[0]! + 0.5)}`
  for (let c = 0; c + 1 < rows.length; c++) {
    if (rows[c + 1] !== rows[c]) {
      const b = X0 + STEP_PX * (c + 1)
      d += `H${n(b + 0.5)}V${n(rows[c + 1]! + 0.5)}`
    }
  }
  return d + `H${X_END}`
}

/**
 * Per-column top and bottom (exclusive) pixel extent of the stroked curve. `riserPad` is how far a riser counts on
 * each side of its step boundary: figma 009 used ±3 px (a margin) for the water fill and night dots; the stroke
 * itself covers ±1 px.
 */
function strokeExtent(rows: readonly number[], riserPad = 3): { top: number[]; bot: number[] } {
  const top = new Array<number>(TIDE_W).fill(9999)
  const bot = new Array<number>(TIDE_W).fill(-9999)
  for (let x = X0; x < X_END; x++) {
    const c = Math.floor((x - X0) / STEP_PX)
    top[x] = rows[c]! - 1
    bot[x] = rows[c]! + 2
  }
  for (let k = 1; k < rows.length; k++) {
    const b = X0 + STEP_PX * k
    const lo = Math.min(rows[k - 1]!, rows[k]!) - 1
    const hi = Math.max(rows[k - 1]!, rows[k]!) + 2
    for (let x = b - riserPad; x < b + riserPad + 1; x++) {
      top[x] = Math.min(top[x]!, lo)
      bot[x] = Math.max(bot[x]!, hi)
    }
  }
  return { top, bot }
}

/** Parses "6:36A", "4:28P", "12:05A", "6:36 AM" or 24 h "16:28" into fractional hours; undefined if unparseable. */
export function parseClock(s: string): number | undefined {
  const m = /^\s*(\d{1,2}):(\d{2})\s*([AaPp])?\.?\s*[Mm]?\.?\s*$/.exec(s)
  if (!m) return undefined
  let h = Number(m[1])
  const min = Number(m[2])
  if (min > 59 || h > 23) return undefined
  const ap = m[3]?.toUpperCase()
  if (ap) {
    if (h < 1 || h > 12) return undefined
    h = (h % 12) + (ap === 'P' ? 12 : 0)
  }
  return h + min / 60
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface ExtremeLabel {
  lines: string[]
  box: Box
  column: number
}

const DATA_XS_LINE = STYLE['Data/XS'].lineHeight

/** Minimum gap between a label line's baseline and the curve stroke beside it. */
const LABEL_CLEAR_PX = 2
/** Widest a HI/LO label line may be ("HI 4.8" is 50 px); longer payload labels are cut with an ellipsis. */
export const EXTREME_LABEL_MAX_W = 140
/** HI/LO labels stay over the plot: right of x 0 and 4 px clear of the feet axis (x 446) and its numbers. */
export const LABEL_X_MAX = X_END - 2
/** Clear space kept between a label and the NOW tag, the now line or another label. */
const LABEL_PAD = 4
/** Farthest a label's centre may slide from its extreme to get clear of the NOW tag or another label. */
export const LABEL_MAX_SHIFT = 160
/** Placement costs, in px of sideways slide: collapsing a two-line label to one line, and each px it is pushed up. */
const COST_ONE_LINE = 20
const COST_PER_PX_UP = 6

const hits = (a: Box, b: Box, pad: number) => a.x < b.x + b.w + pad && b.x - pad < a.x + a.w && a.y < b.y + b.h + pad && b.y - pad < a.y + a.h

/**
 * HI/LO labels over the curve's own extreme near each `extremes[].hour` (±1.5 h). Placement follows figma 009 — HI
 * labels end 5 px above the stroke row, LO labels 10 px above it, boxes ceil-sized like its txt() helper
 * (resize(ceil w, ceil h)), centred on the extreme — and every line's baseline clears the stroke under it, so a label
 * rises on the steep flanks of a big-range tide.
 *
 * When that spot is taken (`avoid`: the NOW tag and now line; labels placed before), the label takes the cheapest
 * free spot: sideways by up to LABEL_MAX_SHIFT px, pushed up against the chart top, or collapsed to one line, in
 * that order of preference (one line also wins when two would not fit above a tall high). Labels stay between x 0
 * and the feet axis. Labels whose own spot is free are placed first; the result keeps the extremes' order.
 * Extremes outside 0–24 h are skipped.
 */
export function extremeLabels(tide: Tide, rows: readonly number[], avoid?: Box | readonly Box[]): ExtremeLabel[] {
  const { top } = strokeExtent(rows, 1)
  const fixed: readonly Box[] = avoid === undefined ? [] : 'x' in avoid ? [avoid as Box] : (avoid as readonly Box[])
  const fit = (ls: string[]) => ls.map((l) => fitText('Data/XS', l, EXTREME_LABEL_MAX_W))

  interface Want {
    index: number
    hi: boolean
    best: number
    cx: number
    variants: string[][]
  }
  const wants: Want[] = []
  tide.extremes.forEach((e, index) => {
    if (!(e.hour >= 0 && e.hour <= 24)) return
    const hi = e.type === 'HI'
    let best = -1
    for (let c = 0; c < rows.length; c++) {
      if (Math.abs(columnHour(c) - e.hour) > 1.5) continue
      if (best < 0 || (hi ? rows[c]! < rows[best]! : rows[c]! > rows[best]!)) best = c
    }
    if (best < 0) best = Math.max(0, Math.min(STEPS - 1, Math.round((hourToX(e.hour) - X0 - STEP_PX / 2) / STEP_PX)))
    const lines = fit(e.label.split('\n').slice(0, 3))
    const variants = lines.length > 1 ? [lines, fit([e.label.split('\n').join(' ')])] : [lines]
    wants.push({ index, hi, best, cx: X0 + STEP_PX * best + STEP_PX / 2, variants })
  })

  /** Lowest top (y) at which `lines` at x clear the stroke; -Infinity when the label is wider than the plot. */
  const clearTop = (lines: string[], x: number, w: number): number => {
    let y = Infinity
    lines.forEach((l, i) => {
      const lw = measure('Data/XS', l)
      const x0 = Math.max(X0, Math.floor(x + (w - lw) / 2))
      const x1 = Math.min(X_END, Math.ceil(x + (w + lw) / 2))
      let minTop = Infinity
      for (let px = x0; px < x1; px++) minTop = Math.min(minTop, top[px]!)
      // Caps and digits sit on the baseline, so the line's ink ends there, not at the bottom of its line box.
      y = Math.min(y, Math.floor(minTop - LABEL_CLEAR_PX - i * DATA_XS_LINE - baselineOffset(STYLE['Data/XS'])))
    })
    return y
  }

  interface Spot {
    lines: string[]
    box: Box
    cost: number
  }
  /** Every placement of one label, cheapest first; `strict` drops those that overlap `taken`. */
  const spots = (wt: Want, taken: readonly Box[], strict: boolean): Spot[] => {
    const out: Spot[] = []
    wt.variants.forEach((lines, vi) => {
      const w = Math.ceil(Math.max(...lines.map((l) => measure('Data/XS', l))))
      const h = Math.ceil(DATA_XS_LINE * lines.length)
      const want = Math.max(0, Math.min(LABEL_X_MAX - w, Math.round(wt.cx - w / 2)))
      const yPref = rows[wt.best]! - (wt.hi ? 5 : 10) - h
      for (let x = 0; x + w <= LABEL_X_MAX; x++) {
        const shift = Math.abs(x - want)
        if (shift > LABEL_MAX_SHIFT && x !== want) continue
        const yMax = clearTop(lines, x, w)
        if (yMax < 0) continue
        const y = Math.max(0, Math.min(yPref, yMax))
        const box = { x, y, w, h }
        if (strict && taken.some((b) => hits(box, b, LABEL_PAD))) continue
        out.push({ lines, box, cost: shift + (vi > 0 ? COST_ONE_LINE : 0) + COST_PER_PX_UP * Math.max(0, y - Math.min(yPref, yMax)) })
      }
    })
    return out.sort((a, b) => a.cost - b.cost)
  }

  // Labels whose own (centred) spot is free go first, so a displaced label never pushes a free one off its extreme.
  const free = new Map(wants.map((wt) => [wt.index, spots(wt, fixed, true)[0]?.cost === 0]))
  const order = [...wants].sort((a, b) => Number(free.get(b.index)) - Number(free.get(a.index)) || a.index - b.index)
  const placed = new Map<number, ExtremeLabel>()
  const taken: Box[] = [...fixed]
  for (const wt of order) {
    const pick = spots(wt, taken, true)[0] ?? spots(wt, taken, false)[0]
    if (!pick) {
      // Wider than the plot or no room above the stroke anywhere: centred at the top, as figma 009 would have it.
      const lines = wt.variants[wt.variants.length - 1]!
      const w = Math.ceil(Math.max(...lines.map((l) => measure('Data/XS', l))))
      const box = { x: Math.max(0, Math.min(TIDE_W - w, Math.round(wt.cx - w / 2))), y: 0, w, h: Math.ceil(DATA_XS_LINE * lines.length) }
      placed.set(wt.index, { lines, box, column: wt.best })
      continue
    }
    taken.push(pick.box)
    placed.set(wt.index, { lines: pick.lines, box: pick.box, column: wt.best })
  }
  return wants.map((wt) => placed.get(wt.index)!)
}

/** Rising arrow as a 10×12 pixel vector (fonts have no ↑); the falling one is its vertical mirror. */
export const ARROW_UP = 'M4 0H6V2H8V4H10V6H7V12H3V6H0V4H2V2H4Z'
export const ARROW_DOWN = 'M4 12H6V10H8V8H10V6H7V0H3V6H0V8H2V10H4Z'

/** Rising when the spline climbs through now (±15 min). */
export function tideRising(tide: Tide): boolean {
  return catmullRom(tide.curve_ft, tide.now_hour + 0.25) >= catmullRom(tide.curve_ft, tide.now_hour - 0.25)
}

export interface NowTag {
  text: string
  rising: boolean
  box: Box
  textW: number
}

/** Column of the 2 px now line's centre: x(now_hour) rounded, now_hour clamped to the day. */
export function nowX(tide: Tide): number {
  return Math.round(hourToX(Math.max(0, Math.min(24, tide.now_hour))))
}

/**
 * Red "NOW 1.5FT ↑" tag centred on the now line at the top of the chart (figma 009): 4/6 px padding, the label box
 * ceil-sized, 6 px gap, the 10×12 arrow. Near midnight it is clamped between the chart's left edge and the feet axis.
 */
export function nowTag(tide: Tide): NowTag {
  const text = `NOW ${tide.now_ft.toFixed(1)}FT`
  const textW = Math.ceil(measure('Label/M', text))
  const w = 6 + textW + 6 + 10 + 6
  const h = 4 + STYLE['Label/M'].lineHeight + 4
  const x = Math.max(0, Math.min(FEET_AXIS_X - w, Math.round(nowX(tide) - w / 2)))
  return { text, rising: tideRising(tide), box: { x, y: 0, w, h }, textW }
}

export interface SunX {
  first: number
  rise: number
  set: number
  last: number
}

/** Light/dark boundaries on the x axis, ordered and clamped to the plot. Undefined if any time is unparseable. */
export function sunColumns(sun: Tide['sun']): SunX | undefined {
  const t = [sun.first_light, sun.sunrise, sun.sunset, sun.last_light].map(parseClock)
  if (t.some((v) => v === undefined)) return undefined
  const xs = (t as number[]).map((h) => Math.max(X0, Math.min(X_END, Math.round(hourToX(h)))))
  for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i]!, xs[i - 1]!)
  return { first: xs[0]!, rise: xs[1]!, set: xs[2]!, last: xs[3]! }
}

function overlaps(x: number, y: number, boxes: readonly Box[]): boolean {
  return boxes.some((b) => x + 2 > b.x - 4 && x < b.x + b.w + 4 && y + 2 > b.y - 4 && y < b.y + b.h + 4)
}

export interface TideChartOptions {
  /** the theme's ink remap (cyanotype, night mode); default: the plain inks */
  inks?: CanvasInks
  /**
   * Leave out the paper ground so the panel behind shows through. The Figma chart frame has no fill (009); the
   * ground stands in for the panel's paper, which graph paper (concept 5) removes.
   */
  transparent?: boolean
}

/** Tide chart as a complete SVG document string, 468×236, origin at the chart frame top-left (panel-relative 12,52). */
export function tideChartSvg(tide: RenderPayload['tide'], opts: TideChartOptions = {}): string {
  const rows = curveRows(tide.curve_ft)
  const { top, bot } = strokeExtent(rows)
  const xNow = nowX(tide)
  const sun = sunColumns(tide.sun)
  const tag = nowTag(tide)
  const extremes = extremeLabels(tide, rows, [tag.box, { x: xNow - 1, y: 24, w: 2, h: AXIS_Y - 24 }])

  // Water: 1 px blue rules every 4 px, from 2 px under the stroke down to the axis, broken around the now line.
  let water = ''
  for (let r = 196; r >= 30; r -= 4) {
    let run = -1
    for (let x = X0; x <= X_END; x++) {
      const wet = x < X_END && r >= bot[x]! + 2 && !(x >= xNow - 4 && x < xNow + 4)
      if (wet && run < 0) run = x
      if (!wet && run >= 0) {
        water += rectPath(run, r, x - run, 1)
        run = -1
      }
    }
  }

  // Night sky: 2 px dots on a staggered 12 px lattice above the curve, before first light and after last light.
  let dots = ''
  if (sun) {
    const boxes = [...extremes.map((e) => e.box), tag.box]
    for (let j = 0, y = 30; y < 196; j++, y += 12) {
      for (let x = 14 + (j % 2 ? 6 : 0); x < X_END; x += 12) {
        if (!(x + 2 <= sun.first || (x >= sun.last && x + 2 <= X_END))) continue
        if (Math.min(top[x]!, top[x + 1]!) < y + 8) continue
        if (overlaps(x, y, boxes)) continue
        dots += rectPath(x, y, 2, 2)
      }
    }
  }

  // Day/night bar: solid black night, a 2 px checker through each twilight.
  let night = ''
  let twilight = ''
  if (sun) {
    if (sun.first > X0) night += rectPath(X0, BAR_Y, sun.first - X0, BAR_H)
    if (sun.last < X_END) night += rectPath(sun.last, BAR_Y, X_END - sun.last, BAR_H)
    for (const [a, b] of [[sun.first, sun.rise], [sun.set, sun.last]] as const) {
      for (let x = a; x < b; x += 2)
        for (let y = BAR_Y; y < BAR_Y + BAR_H; y += 2)
          if (((x - a) / 2 + (y - BAR_Y) / 2) % 2 === 0) twilight += rectPath(x, y, Math.min(2, b - x), 2)
    }
  }

  let ticks = ''
  for (let h = 0; h <= 24; h++) {
    const x = hourToX(h)
    ticks += h % 6 === 0 ? rectPath(x - 1, 212, 2, 6) : rectPath(x, 212, 1, 3)
  }
  for (let f = 0; f <= 5; f++) ticks += rectPath(FEET_AXIS_X + 2, ftToY(f), 4, 1)

  const parts: string[] = [
    opts.transparent ? '' : rect(0, 0, TIDE_W, TIDE_H, 'paper'),
    water && `<path d="${water}" fill="${INK.blue}"/>`,
    dots && `<path d="${dots}" fill="${INK.black}"/>`,
    night && `<path d="${night}" fill="${INK.black}"/>`,
    twilight && `<path d="${twilight}" fill="${INK.black}"/>`,
    rect(X0, AXIS_Y, X_END - X0 + 4, 2, 'black'),
    rect(FEET_AXIS_X, 40, 2, 160, 'black'),
    `<path d="${ticks}" fill="${INK.black}"/>`,
  ]
  // Feet labels: one-line boxes centred on each tick (figma 009: y = round(Y(f) + 0.5 − h/2)).
  for (let f = 0; f <= 5; f++) {
    parts.push(textLine('Data/XS', 'black', String(f), { left: 455, top: Math.round(ftToY(f) + 0.5 - DATA_XS_LINE / 2) }))
  }
  parts.push(textLine('Label/M', 'black', 'FT', { left: 449, top: 12 }))
  for (const h of [0, 6, 12, 18, 24]) {
    const s = String(h).padStart(2, '0')
    parts.push(textLine('Label/M', 'black', s, { left: Math.round(hourToX(h) - Math.ceil(measure('Label/M', s)) / 2), top: 220 }))
  }
  parts.push(`<path d="${curvePath(rows)}" fill="none" stroke="${INK.blue}" stroke-width="3" stroke-linejoin="miter" stroke-linecap="butt"/>`)
  // Multi-line labels: each line centred in the (ceil-width) box, as Figma's CENTER alignment does.
  for (const e of extremes) {
    e.lines.forEach((line, i) => {
      const left = e.box.x + (e.box.w - measure('Data/XS', line)) / 2
      parts.push(textLine('Data/XS', 'black', line, { left, top: e.box.y + i * DATA_XS_LINE }))
    })
  }
  // Now: 2 px red line, 12 px red square (2 px paper outline) at now_ft, then the tag on top.
  parts.push(rect(xNow - 1, 24, 2, AXIS_Y - 24, 'red'))
  const py = Math.max(6, Math.min(AXIS_Y - 6, Math.round(ftToY(tide.now_ft))))
  parts.push(rect(xNow - 8, py - 8, 16, 16, 'paper'), rect(xNow - 6, py - 6, 12, 12, 'red'))
  const b = tag.box
  parts.push(rect(b.x, b.y, b.w, b.h, 'red'))
  parts.push(textLine('Label/M', 'paper', tag.text, { left: b.x + 6, top: b.y + 4, fixed: true }))
  parts.push(`<path d="${tag.rising ? ARROW_UP : ARROW_DOWN}" transform="translate(${b.x + 6 + tag.textW + 6} ${b.y + 6})" fill="${INK.paper}"/>`)
  return recolorSvg(svgDocument(TIDE_W, TIDE_H, parts.filter(Boolean).join('')), opts.inks)
}
