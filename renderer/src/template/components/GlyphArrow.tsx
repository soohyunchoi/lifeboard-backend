// Figma component set "Glyph/Arrow" (8:39): a solid direction arrow in a 24×24 box, rotated about its center to
// point the way the swell or wind is travelling. Prop Toward = compass bearing in degrees (0 = up/north, clockwise).
// The fonts have no arrow glyphs, so this is always a vector. Geometry measured from the golden export (the TIDE
// arrow): head 18 wide × 11 tall, shaft 6 wide.

import type { CSSProperties } from 'react'
import { DAY, type Palette } from '../tokens'

/** Up-pointing arrow polygon in the 24×24 box. */
const ARROW_UP: ReadonlyArray<readonly [number, number]> = [
  [12, 0],
  [21, 11],
  [15, 11],
  [15, 24],
  [9, 24],
  [9, 11],
  [3, 11],
]

/** The arrow as an SVG path `d` in a size×size box, rotated to `toward` degrees. */
export function arrowPath(toward: number, size = 24): string {
  const th = (toward * Math.PI) / 180
  const c = Math.cos(th)
  const s = Math.sin(th)
  const k = size / 24
  const pts = ARROW_UP.map(([x, y]) => {
    const dx = (x - 12) * k
    const dy = (y - 12) * k
    // screen coords (y down): rotate clockwise by th
    const rx = dx * c - dy * s
    const ry = dx * s + dy * c
    return `${(size / 2 + rx).toFixed(2)} ${(size / 2 + ry).toFixed(2)}`
  })
  return `M${pts.join('L')}Z`
}

/** Bearing an arrow should point for a "from" direction: the opposite way. */
export function towardFrom(fromDeg: number): number {
  return (((fromDeg + 180) % 360) + 360) % 360
}

export interface GlyphArrowProps {
  /** bearing the arrow points to, degrees true (direction of travel) */
  toward: number
  /** box size in px (default 24) */
  size?: number
  color?: string
  pal?: Palette
  style?: CSSProperties
}

export function GlyphArrow({ toward, size = 24, color, pal = DAY, style }: GlyphArrowProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      xmlns="http://www.w3.org/2000/svg"
      style={{ flexShrink: 0, ...style }}
    >
      <path d={arrowPath(toward, size)} fill={color ?? pal.black} />
    </svg>
  )
}
