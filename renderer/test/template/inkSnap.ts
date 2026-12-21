// Nearest-ink snapping for golden comparisons: every pixel → the closest of the six sim inks (squared RGB
// distance, no dithering). Transparent pixels are composited over paper first. Both the Figma export (which has
// anti-aliasing) and our render are snapped before diffing, as HANDOFF §9 asks.

import { INK, INK_NAMES, hexToRgb } from '../../src/template/tokens'

export const SIM_PALETTE: ReadonlyArray<readonly [number, number, number]> = INK_NAMES.map((k) => hexToRgb(INK[k]))
const PAPER = hexToRgb(INK.paper)

/** Index into SIM_PALETTE (INK order: black, paper, red, yellow, green, blue) of the ink nearest an RGB color. */
export function nearestInk(r: number, g: number, b: number): number {
  let best = 0
  let bd = Infinity
  for (let i = 0; i < SIM_PALETTE.length; i++) {
    const [R, G, B] = SIM_PALETTE[i]
    const d = (r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2
    if (d < bd) {
      bd = d
      best = i
    }
  }
  return best
}

/** Snap RGBA pixels to the six inks; returns a new opaque RGBA buffer. */
export function snapToInks(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length)
  const cache = new Map<number, number>()
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255
    const r = Math.round(rgba[i] * a + PAPER[0] * (1 - a))
    const g = Math.round(rgba[i + 1] * a + PAPER[1] * (1 - a))
    const b = Math.round(rgba[i + 2] * a + PAPER[2] * (1 - a))
    const key = (r << 16) | (g << 8) | b
    let k = cache.get(key)
    if (k === undefined) {
      k = nearestInk(r, g, b)
      cache.set(key, k)
    }
    const [R, G, B] = SIM_PALETTE[k]
    out[i] = R
    out[i + 1] = G
    out[i + 2] = B
    out[i + 3] = 255
  }
  return out
}
