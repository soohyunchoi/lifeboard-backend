/** Compass-bearing helpers for a north-up screen (x right, y down). Bearings are degrees clockwise from north. */

export function norm360(deg: number): number {
  return ((deg % 360) + 360) % 360
}

/** Unit vector pointing toward `bearing` in screen coordinates. */
export function vec(bearing: number): [number, number] {
  const r = (bearing * Math.PI) / 180
  return [Math.sin(r), -Math.cos(r)]
}

/** Screen bearing of a displacement (dx, dy). Inverse of `vec`. */
export function bearingOf(dx: number, dy: number): number {
  return norm360((Math.atan2(dx, -dy) * 180) / Math.PI)
}

/** Signed smallest difference b − a in (−180, 180]. */
export function angleDiff(a: number, b: number): number {
  const d = norm360(b - a)
  return d > 180 ? d - 360 : d
}

export interface Arrow {
  tail: [number, number]
  tip: [number, number]
  /** Where the head's back edge crosses the shaft. */
  base: [number, number]
  /** Unit travel direction and its left-hand perpendicular. */
  u: [number, number]
  p: [number, number]
}

/** Arrow of `length` centred on (cx, cy) travelling toward `travelDeg` (port of build_map_layers.py arrow_path). */
export function arrowGeometry(cx: number, cy: number, travelDeg: number, length: number, headLen: number): Arrow {
  const [ux, uy] = vec(travelDeg)
  const tail: [number, number] = [cx - (ux * length) / 2, cy - (uy * length) / 2]
  const tip: [number, number] = [cx + (ux * length) / 2, cy + (uy * length) / 2]
  return { tail, tip, base: [tip[0] - ux * headLen, tip[1] - uy * headLen], u: [ux, uy], p: [-uy, ux] }
}
