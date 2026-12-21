// Tide helpers for the payload: interpolation, trend, the 25-point chart curve and chart hour mapping.
// The chart's x axis is wall-clock hours 0..24 of the local day (x = 12 + 18·hour in the panel).

import { roundTo } from './num'
import { addDays, localDate, localHourOfDay, toDate, zonedToInstant, TZ, type Instant } from './time'

/** A predicted water level: an instant and feet above MLLW. */
export interface TidePoint {
  time: Instant
  ft: number
}

/** A high or low water. */
export interface TideExtreme extends TidePoint {
  type: 'HI' | 'LO'
}

type Pt = { t: number; ft: number }

function prepare(points: readonly TidePoint[]): Pt[] {
  return points.map((p) => ({ t: toDate(p.time).getTime(), ft: p.ft })).sort((a, b) => a.t - b.t)
}

/** Linear interpolation of tide height at `t`; null outside the covered span. */
export function tideAt(points: readonly TidePoint[], t: Instant): number | null {
  const pts = prepare(points)
  const x = toDate(t).getTime()
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    if (x === a.t) return a.ft
    if (x === b.t) return b.ft
    if (x > a.t && x < b.t) return a.ft + ((b.ft - a.ft) * (x - a.t)) / (b.t - a.t)
  }
  return pts.length === 1 && pts[0].t === x ? pts[0].ft : null
}

/** Rising or falling, comparing ±windowMin around `t` (the reference uses 30 min). */
export function tideTrend(points: readonly TidePoint[], t: Instant, windowMin = 30): 'rising' | 'falling' | null {
  const x = toDate(t).getTime()
  const before = tideAt(points, x - windowMin * 60_000) ?? tideAt(points, x)
  const after = tideAt(points, x + windowMin * 60_000) ?? tideAt(points, x)
  if (before === null || after === null || before === after) return null
  return after > before ? 'rising' : 'falling'
}

/**
 * tide.curve_ft: heights at wall-clock 00:00, 01:00 … 24:00 of `day` ("YYYY-MM-DD"), rounded to 0.01 ft.
 * On DST days the skipped 02:00 maps to 03:00 and the repeated 01:00 to its first occurrence, so the chart keeps
 * 25 evenly spaced columns. Returns null if the points don't cover the whole day.
 */
export function tideCurve24(points: readonly TidePoint[], day: string, tz: string = TZ): number[] | null {
  const [y, m, d] = day.split('-').map(Number)
  const next = addDays(day, 1).split('-').map(Number)
  const out: number[] = []
  for (let h = 0; h <= 24; h++) {
    const t = h < 24 ? zonedToInstant(y, m, d, h, 0, 0, tz) : zonedToInstant(next[0], next[1], next[2], 0, 0, 0, tz)
    const v = tideAt(points, t)
    if (v === null) return null
    out.push(roundTo(v, 2))
  }
  return out
}

/** Chart x for an instant: wall-clock hours since local midnight of `day` (19:49 → 19.82 after rounding). */
export function tideHour(t: Instant, day: string, tz: string = TZ): number {
  return localHourOfDay(t, day, tz)
}

/** Extremes strictly after `now`, soonest first. */
export function nextExtremes(extremes: readonly TideExtreme[], now: Instant, n = 4): TideExtreme[] {
  const x = toDate(now).getTime()
  return extremes
    .filter((e) => toDate(e.time).getTime() > x)
    .sort((a, b) => toDate(a.time).getTime() - toDate(b.time).getTime())
    .slice(0, n)
}

/** Extremes whose local date is `day` (for the chart's HI/LO labels). */
export function extremesOnDay(extremes: readonly TideExtreme[], day: string, tz: string = TZ): TideExtreme[] {
  return extremes.filter((e) => localDate(e.time, tz) === day)
}

/** Typical time between a high and the next low: half the principal lunar semidiurnal period (12.42 h). */
const HALF_TIDE_MS = 6.21 * 3_600_000

/**
 * Hourly water levels from highs and lows alone, by cosine interpolation between consecutive extremes (the usual
 * approximation of a semidiurnal tide), for when no prediction curve is available. Beyond the first and last
 * extreme the series is extended by one mirrored extreme half a tidal cycle away, so a day's curve can start before
 * its first low. Returns the points on every whole hour from `from` through `to` that the extremes cover; empty
 * with fewer than two extremes.
 */
export function tidePointsFromExtremes(extremes: readonly TideExtreme[], from: Instant, to: Instant): TidePoint[] {
  const ex = prepare(extremes)
  if (ex.length < 2) return []
  const knots: Pt[] = [
    { t: ex[0].t - HALF_TIDE_MS, ft: ex[1].ft },
    ...ex,
    { t: ex[ex.length - 1].t + HALF_TIDE_MS, ft: ex[ex.length - 2].ft },
  ]
  const hour = 3_600_000
  const out: TidePoint[] = []
  for (let x = Math.ceil(toDate(from).getTime() / hour) * hour; x <= toDate(to).getTime(); x += hour) {
    const i = knots.findIndex((k, j) => j > 0 && knots[j - 1].t <= x && x <= k.t)
    if (i < 0) continue
    const a = knots[i - 1]
    const b = knots[i]
    const phase = (Math.PI * (x - a.t)) / (b.t - a.t)
    out.push({ time: new Date(x), ft: (a.ft + b.ft) / 2 + ((a.ft - b.ft) / 2) * Math.cos(phase) })
  }
  return out
}
