// Swell refraction profile for the map's swell arrows (port of build_sample.py → vector_field.refraction_profile).
// Snell's law with linear dispersion: sin(α)/c is constant along a ray, so crests turn toward the shore normal as
// the phase speed c drops in shallower water.

import { roundTo } from './num'
import { SHORE_NORMAL_DEG, normDeg, signedAngle } from './wind'

export interface RefractionStep {
  depth_m: number
  /** angle between the local wave direction and the shore normal; negative = east of the normal */
  angle_off_normal_deg: number
  /** the direction the swell comes FROM at this depth, rounded to whole degrees */
  arrow_from_deg: number
}

export const DEFAULT_DEPTHS_M = [30, 15, 8, 4, 2] as const

const G = 9.81

/** Wavenumber k (rad/m) solving ω² = g·k·tanh(k·d), by Newton's method. */
export function wavenumber(periodS: number, depthM: number): number {
  const w = (2 * Math.PI) / periodS
  const k0 = (w * w) / G
  let k = k0 / Math.sqrt(Math.tanh(k0 * depthM)) // shallow/deep blend, a good start
  for (let i = 0; i < 50; i++) {
    const th = Math.tanh(k * depthM)
    const f = G * k * th - w * w
    const fp = G * th + G * k * depthM * (1 - th * th)
    const step = f / fp
    k -= step
    if (Math.abs(step) < 1e-12 * k) break
  }
  return k
}

/**
 * The reference script's fixed-point iteration (k ← ω²/(g·tanh(k·d)), 50 rounds). It does not converge in shallow
 * water for long periods (it settles into a 2-cycle), so it is only kept to reproduce contract/sample-payload.json.
 */
function wavenumberLegacy(periodS: number, depthM: number): number {
  const w = (2 * Math.PI) / periodS
  let k = (w * w) / G
  for (let i = 0; i < 50; i++) k = (w * w) / (G * Math.tanh(k * depthM))
  return k
}

/** Wave angle off the shore normal at `depthM`, given the deep-water angle `alpha0Deg`. */
export function refractAngle(alpha0Deg: number, periodS: number, depthM: number, legacy = false): number {
  const k = legacy ? wavenumberLegacy(periodS, depthM) : wavenumber(periodS, depthM)
  const w = (2 * Math.PI) / periodS
  const c = w / k
  const c0 = (G * periodS) / (2 * Math.PI)
  const s = Math.max(-1, Math.min(1, Math.sin((alpha0Deg * Math.PI) / 180) * (c / c0)))
  return (Math.asin(s) * 180) / Math.PI
}

/**
 * map.refraction_profile for the payload. Pass the unrounded buoy period (10.8 s, not the displayed 11 s): the
 * sample payload was computed from 10.8 s with a 162° normal. The default solver converges; `legacy: true`
 * reproduces the reference script's non-converged shallow-water numbers, and so contract/sample-payload.json,
 * exactly. At the sample conditions they differ only at 4 m (arrow 153° vs 152°) and 2 m (angle -6.8° vs -7.4°).
 */
export function refractionProfile(
  swellFromDeg: number,
  periodS: number,
  shoreNormalDeg: number = SHORE_NORMAL_DEG,
  opts: { depthsM?: readonly number[]; legacy?: boolean } = {},
): RefractionStep[] {
  const alpha0 = signedAngle(swellFromDeg, shoreNormalDeg)
  return (opts.depthsM ?? DEFAULT_DEPTHS_M).map((depth) => {
    const a = refractAngle(alpha0, periodS, depth, opts.legacy)
    return {
      depth_m: depth,
      angle_off_normal_deg: roundTo(a, 1),
      arrow_from_deg: roundTo(normDeg(shoreNormalDeg + a)) % 360,
    }
  })
}
