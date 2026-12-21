import { angleDiff, norm360 } from './bearing'

/** One row of `map.refraction_profile`: the swell's from-direction at a given depth. */
export interface RefractionStep {
  depth_m: number
  arrow_from_deg: number
}

/** Keeps the well-formed rows of an untyped profile, shallowest first. Returns [] when nothing usable is there. */
export function parseRefractionProfile(raw: unknown): RefractionStep[] {
  if (!Array.isArray(raw)) return []
  const rows: RefractionStep[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const { depth_m, arrow_from_deg } = r as Record<string, unknown>
    if (typeof depth_m === 'number' && typeof arrow_from_deg === 'number' && Number.isFinite(depth_m) && Number.isFinite(arrow_from_deg) && depth_m > 0)
      rows.push({ depth_m, arrow_from_deg })
  }
  return rows.sort((a, b) => a.depth_m - b.depth_m)
}

/**
 * Snell's law with linear dispersion (port of build_sample.py `refract`): the angle off the shore normal that a
 * swell of period `periodS` arriving at `alpha0Deg` in deep water has at `depthM`.
 */
export function refractedAngle(alpha0Deg: number, periodS: number, depthM: number): number {
  const g = 9.81
  const w = (2 * Math.PI) / periodS
  let k = (w * w) / g
  for (let i = 0; i < 50; i++) k = (w * w) / (g * Math.tanh(k * depthM))
  const c = w / k
  const c0 = (g * periodS) / (2 * Math.PI)
  const s = Math.max(-1, Math.min(1, Math.sin((alpha0Deg * Math.PI) / 180) * (c / c0)))
  return (Math.asin(s) * 180) / Math.PI
}

/**
 * Fallback profile when the payload has none: same depths as the data pipeline (30, 15, 8, 4, 2 m). Swell from
 * behind the beach (|angle off normal| ≥ 90°) can't refract onto it, so it gets a flat profile.
 */
export function snellProfile(swellFromDeg: number, periodS: number, shoreNormalDeg: number): RefractionStep[] {
  const alpha0 = angleDiff(shoreNormalDeg, swellFromDeg)
  return [2, 4, 8, 15, 30].map((depth_m) => ({
    depth_m,
    arrow_from_deg: Math.abs(alpha0) >= 90 ? norm360(swellFromDeg) : norm360(shoreNormalDeg + refractedAngle(alpha0, periodS, depth_m)),
  }))
}

/**
 * From-direction at `depth` (port of build_map_layers.py `swell_from_at`): shallower than the first row → that row;
 * between rows → linear (shortest way round the compass); deeper than the last row → the deep-water direction.
 */
export function swellFromAtDepth(profile: readonly RefractionStep[], deepFromDeg: number, depth: number): number {
  if (profile.length === 0) return norm360(deepFromDeg)
  const first = profile[0]!
  if (depth <= first.depth_m) return norm360(first.arrow_from_deg)
  for (let i = 0; i + 1 < profile.length; i++) {
    const a = profile[i]!
    const b = profile[i + 1]!
    if (a.depth_m <= depth && depth <= b.depth_m) {
      const t = (depth - a.depth_m) / (b.depth_m - a.depth_m)
      return norm360(a.arrow_from_deg + t * angleDiff(a.arrow_from_deg, b.arrow_from_deg))
    }
  }
  return norm360(deepFromDeg)
}
