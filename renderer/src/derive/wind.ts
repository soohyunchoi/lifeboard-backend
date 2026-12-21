// Directions, compass points and the wind relation at B90. Every direction is degrees true the wind or swell
// comes FROM.

import type { Compass } from '../contract/payload'

export type { Compass }
export type WindRelation = 'offshore' | 'cross-shore' | 'onshore'

/** Shore normal at Beach 90th St (degrees true, pointing out to sea), from assets/map/geometry.json. */
export const SHORE_NORMAL_DEG = 164

export const COMPASS_16: readonly Compass[] = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
]

/** Normalize to [0, 360). */
export function normDeg(deg: number): number {
  return (((deg % 360) + 360) % 360) + 0
}

/** Smallest angle between two bearings, 0..180. */
export function angleDiff(a: number, b: number): number {
  const d = Math.abs(normDeg(a) - normDeg(b))
  return d > 180 ? 360 - d : d
}

/** Signed angle from `ref` to `deg`, in (-180, 180]. Positive is clockwise. */
export function signedAngle(deg: number, ref: number): number {
  const d = normDeg(deg - ref)
  return d > 180 ? d - 360 : d
}

/** 16-point compass name for a bearing (sector centered on each point, 22.5° wide). */
export function compass16(deg: number): Compass {
  return COMPASS_16[Math.floor(normDeg(deg) / 22.5 + 0.5) % 16]
}

/** Center bearing of a 16-point compass name (NDBC writes SwD/WWD this way), or null for anything else. */
export function compassToDeg(name: string): number | null {
  const i = COMPASS_16.indexOf(name.trim().toUpperCase() as Compass)
  return i < 0 ? null : i * 22.5
}

/**
 * Wind relation per HANDOFF section 4: onshore is within ±45° of the shore normal and offshore within ±45° of the
 * landward normal, both edges inclusive; the two 90° sectors between are cross-shore. At the default normal of 164°
 * this gives offshore 299–29, onshore 119–209 (clockwise), cross-shore otherwise.
 * (sources.md's older five-band scheme around 162° is superseded.)
 */
export function windRelation(windFromDeg: number, shoreNormalDeg: number = SHORE_NORMAL_DEG): WindRelation {
  const d = angleDiff(windFromDeg, shoreNormalDeg)
  if (d <= 45) return 'onshore'
  if (d >= 135) return 'offshore'
  return 'cross-shore'
}
