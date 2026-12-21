// Display formatting of surf heights and the size descriptor.

import { roundTo } from './num'

/** [lo, hi] face height in feet, half-foot steps. */
export type FtRange = [number, number]

/** Feet for display: 1 → "1", 1.5 → "1.5", 2.25 → "2.3" (one decimal at most, no trailing ".0"). */
export function formatFt(ft: number): string {
  return roundTo(ft, 1).toString()
}

/** "1-1.5FT", "2-3+FT"; a single value when lo == hi ("1FT"). */
export function formatSurfRange(range: readonly [number, number], opts: { plus?: boolean; unit?: string } = {}): string {
  const [lo, hi] = range
  const unit = opts.unit ?? 'FT'
  const plus = opts.plus ? '+' : ''
  return lo === hi ? `${formatFt(hi)}${plus}${unit}` : `${formatFt(lo)}-${formatFt(hi)}${plus}${unit}`
}

export type Descriptor = 'ANKLE' | 'SHIN TO KNEE' | 'KNEE TO WAIST' | 'WAIST TO CHEST' | 'HEAD HIGH' | 'OVERHEAD+'

/** HANDOFF section 4 descriptor bands, from the top of the surf range. */
export function descriptor(surfHiFt: number): Descriptor {
  if (surfHiFt < 1) return 'ANKLE'
  if (surfHiFt < 1.6) return 'SHIN TO KNEE'
  if (surfHiFt < 2.6) return 'KNEE TO WAIST'
  if (surfHiFt < 3.6) return 'WAIST TO CHEST'
  if (surfHiFt < 5) return 'HEAD HIGH'
  return 'OVERHEAD+'
}
