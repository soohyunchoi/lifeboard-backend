// The vector page patterns of figma-history 014, as complete 1600×1200 SVG documents (ground ink included):
//   graph-grid  (concept 5): a blue 16 px engineering grid on paper, every 4th line 2 px
//   swell-lines (concept 6): stepped pixel swell lines, 2 px paper strokes every 20 px on blue
// Same loops as the Figma calls, so the pixels line up with the frames on the Color concepts board.

import { INK, type InkName } from '../tokens'
import type { PatternName } from './registry'

const W = 1600
const H = 1200

/** The ink the pattern is drawn on (the frame fill under it in Figma). */
export const PATTERN_GROUND: Record<PatternName, InkName> = { 'graph-grid': 'paper', 'swell-lines': 'blue' }

/** 014 C5: vertical then horizontal grid lines as filled 1 or 2 px strips. */
export function graphGridPath(): string {
  let d = ''
  for (let x = 0; x <= W; x += 16) {
    const w = x % 64 === 0 ? 2 : 1
    d += `M${x} 0h${w}v${H}h-${w}z`
  }
  for (let y = 0; y <= H; y += 16) {
    const h = y % 64 === 0 ? 2 : 1
    d += `M0 ${y}h${W}v${h}h-${W}z`
  }
  return d
}

/**
 * 014 C6: one stepped sine per 20 px row (period 112 px, ±4 px in 2 px steps, phase 0.9 rad per row), 8 px steps,
 * stroked 2 px. Drawn here as the filled pixels that stroke covers (butt ends, square miter corners): an 8×2 run per
 * step centred on its row, a 2 px riser per step change spanning both rows. resvg strokes the one-path version of
 * this (1600 risers with miter joins) in minutes; the rects rasterize in milliseconds to the same pixels.
 */
export function swellLinesPath(): string {
  let d = ''
  for (let y0 = 10, r = 0; y0 < H + 10; y0 += 20, r++) {
    const ph = r * 0.9
    let prev: number | null = null
    for (let x = 0; x < W; x += 8) {
      const y = y0 + 2 * Math.round(2 * Math.sin((2 * Math.PI * x) / 112 + ph))
      if (prev !== null && y !== prev) d += `M${x - 1} ${Math.min(y, prev) - 1}h2v${Math.abs(y - prev) + 2}h-2z`
      d += `M${x} ${y - 1}h8v2h-8z`
      prev = y
    }
  }
  return d
}

/** The pattern on its ground, as a standalone SVG document. */
export function patternSvg(name: PatternName): string {
  const ground = `<rect width="${W}" height="${H}" fill="${INK[PATTERN_GROUND[name]]}"/>`
  const body =
    name === 'graph-grid'
      ? `<path d="${graphGridPath()}" fill="${INK.blue}"/>`
      : `<path d="${swellLinesPath()}" fill="${INK.paper}"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${ground}${body}</svg>`
}
