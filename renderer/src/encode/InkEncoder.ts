// InkEncoder: snaps a rendered dashboard to the six Spectra 6 inks.
//
// Pipeline: DashboardTemplate RGBA 1600x1200 --snap()--> ink indices --> driverRgb() (exact panel RGB per pixel).
//
// Ink index order (the value stored per pixel in every Uint8Array this class returns or accepts) is the order of the
// Pimoroni inky_el133uf1 DESATURATED_PALETTE and of make_inky_png.py:
//
//   0 black   1 paper (white)   2 yellow   3 red   4 blue   5 green
//
// Snapping is done against each ink's "sim" colour (how it looks on paper, from assets/tokens.json), so the template
// can be designed in those colours; the output is then written in each ink's "driver" RGB, the pure primaries the
// display firmware maps 1:1 to panel colours.
//
// Pillow src/libImaging/AlphaComposite.c is ported in compositeChannel() so snapping matches make_inky_png.py's
// Image.alpha_composite(paper, im) bit for bit.

import tokensJson from '../../assets/tokens.json'

export type InkName = 'black' | 'paper' | 'yellow' | 'red' | 'blue' | 'green'

/** Ink index -> name. Index order = device palette order (black, white, yellow, red, blue, green). */
export const INK_ORDER: readonly InkName[] = ['black', 'paper', 'yellow', 'red', 'blue', 'green']

/** Ink name -> index, for building or inspecting index buffers. */
export const INK: Readonly<Record<InkName, number>> = { black: 0, paper: 1, yellow: 2, red: 3, blue: 4, green: 5 }

export const PANEL_WIDTH = 1600
export const PANEL_HEIGHT = 1200

export interface InkSpec {
  /** "#RRGGBB" as the ink looks on paper; snapping and previews use it. */
  sim: string
  /** RGB the driver expects for this ink (pure primaries). */
  driver_rgb: readonly number[]
}

export type InkTokens = Record<InkName, InkSpec>

/**
 * How snap() picks an ink for a pixel that is not exactly one:
 *   - 'blend' (default): pair-aware. A pixel that lies on the line between two inks (at least twice as close to that
 *     line as to any ink) snaps to whichever of those two inks it is nearer along the line, so an anti-aliased edge
 *     between black and paper only ever becomes black or paper: no green or yellow fringes on black text, no red on
 *     black-on-yellow. Exact inks and colours far from every ink pair are snapped as in 'nearest'.
 *   - 'nearest': nearest ink by squared sim-RGB distance, exactly as make_inky_png.py does (HANDOFF 5.4). Kept for
 *     parity checks against the Pillow reference: anti-aliased edges are blends of two inks, and those blends are
 *     often nearer a THIRD ink (black on paper edges snap to green or yellow, black on yellow to red, paper on black
 *     to green; visible in test/golden/v04-model-run-inky-P-mode-2026-12-19.png).
 */
export type SnapMode = 'nearest' | 'blend'

export const SNAP_MODES: readonly SnapMode[] = ['blend', 'nearest']

/** The snap mode used when none is given. */
export const DEFAULT_SNAP_MODE: SnapMode = 'blend'

/** An INK_SNAP-style setting → SnapMode: 'nearest' or 'blend' (any case, trimmed); anything else is the default. */
export function parseSnapMode(value: string | undefined | null): SnapMode {
  const v = value?.trim().toLowerCase()
  return SNAP_MODES.includes(v as SnapMode) ? (v as SnapMode) : DEFAULT_SNAP_MODE
}

export interface InkEncoderOptions {
  /** Image size. Defaults to the template's 1600x1200; smaller sizes are for tests. */
  width?: number
  height?: number
  /** See SnapMode. Default 'blend'. */
  snap?: SnapMode
}

export interface SnapOptions {
  /**
   * Set when the RGBA is premultiplied by alpha, as @resvg/resvg-js `render().pixels` is (tiny-skia stores
   * premultiplied colour). Partially transparent pixels are demultiplied before compositing. Default false
   * (straight alpha, as decoded PNGs and Pillow images are).
   */
  premultiplied?: boolean
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) throw new Error(`ink colour must be #RRGGBB, got ${JSON.stringify(hex)}`)
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}

function parseRgb(rgb: readonly number[], name: string): [number, number, number] {
  if (rgb.length !== 3 || rgb.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) {
    throw new Error(`ink ${name}: driver_rgb must be three integers 0..255, got ${JSON.stringify(rgb)}`)
  }
  return [rgb[0], rgb[1], rgb[2]]
}

/**
 * One channel of Pillow's ImagingAlphaComposite (src/libImaging/AlphaComposite.c, PRECISION_BITS 7) for straight-alpha
 * `src` with coverage `a` over an opaque `dst`. With dst alpha 255 Pillow's coef1 is exactly a * 128; the result is
 * round(src * a / 255 + dst * (255 - a) / 255) up to Pillow's own integer rounding, which this reproduces bit for bit.
 * a = 255 returns src and a = 0 returns dst.
 */
export function compositeChannel(src: number, dst: number, a: number): number {
  const c1 = a << 7
  const t = src * c1 + dst * ((255 << 7) - c1) + (0x80 << 7)
  return ((((t >>> 8) + t) >>> 8) >>> 7) // SHIFTFORDIV255(t) >> PRECISION_BITS
}

export class InkEncoder {
  readonly width: number
  readonly height: number
  readonly snapMode: SnapMode
  /** 18 bytes: sim RGB per ink, in index order. */
  readonly simPalette: Uint8Array
  /** 18 bytes: driver RGB per ink, in index order (the exact colours the panel firmware accepts). */
  readonly driverPalette: Uint8Array
  private readonly paper: readonly [number, number, number]

  constructor(inks: InkTokens, options: InkEncoderOptions = {}) {
    this.width = options.width ?? PANEL_WIDTH
    this.height = options.height ?? PANEL_HEIGHT
    this.snapMode = options.snap ?? DEFAULT_SNAP_MODE
    if (!SNAP_MODES.includes(this.snapMode)) throw new Error(`unknown snap mode ${JSON.stringify(options.snap)}`)
    if (!Number.isInteger(this.width) || !Number.isInteger(this.height) || this.width < 1 || this.height < 1) {
      throw new RangeError(`bad encoder size ${this.width}x${this.height}`)
    }
    this.simPalette = new Uint8Array(18)
    this.driverPalette = new Uint8Array(18)
    INK_ORDER.forEach((name, i) => {
      const spec = inks[name]
      if (!spec) throw new Error(`tokens are missing ink "${name}"`)
      this.simPalette.set(parseHex(spec.sim), i * 3)
      this.driverPalette.set(parseRgb(spec.driver_rgb, name), i * 3)
    })
    this.paper = [this.simPalette[3], this.simPalette[4], this.simPalette[5]]
  }

  /** Build from a parsed assets/tokens.json (or anything with the same `inks` block). */
  static fromTokens(tokens: { inks: InkTokens }, options?: InkEncoderOptions): InkEncoder {
    return new InkEncoder(tokens.inks, options)
  }

  /** Build from the repo's assets/tokens.json (bundled at build time). */
  static fromDefaultTokens(options?: InkEncoderOptions): InkEncoder {
    return new InkEncoder(tokensJson.inks as InkTokens, options)
  }

  /**
   * Snap RGBA pixels to ink indices: composite anything with alpha < 255 over paper (sim colour), then take the
   * nearest ink by squared distance in sim RGB, lowest index on a tie. No dithering or error diffusion, so text and
   * one-pixel strokes stay crisp. With snap mode 'nearest' this matches make_inky_png.py exactly; the default 'blend'
   * differs only on anti-aliased edges (see SnapMode).
   */
  snap(rgba: Uint8Array, width: number, height: number, opts: SnapOptions = {}): Uint8Array {
    this.assertSize(width, height)
    const n = width * height
    if (rgba.length !== n * 4) throw new RangeError(`expected ${n * 4} RGBA bytes for ${width}x${height}, got ${rgba.length}`)
    const pal = this.simPalette
    const [pr, pg, pb] = this.paper
    const out = new Uint8Array(n)
    let lastKey = -1
    let lastIdx = 0
    const blend = this.snapMode === 'blend'
    const blendCache = new Map<number, number>()
    for (let p = 0, o = 0; p < n; p++, o += 4) {
      let r = rgba[o]
      let g = rgba[o + 1]
      let b = rgba[o + 2]
      const a = rgba[o + 3]
      if (a === 0) {
        r = pr
        g = pg
        b = pb
      } else if (a < 255) {
        if (opts.premultiplied) {
          r = Math.min(255, Math.round((r * 255) / a))
          g = Math.min(255, Math.round((g * 255) / a))
          b = Math.min(255, Math.round((b * 255) / a))
        }
        r = compositeChannel(r, pr, a)
        g = compositeChannel(g, pg, a)
        b = compositeChannel(b, pb, a)
      }
      const key = (r << 16) | (g << 8) | b
      if (key !== lastKey) {
        let best = 0
        let bestD = Infinity
        for (let i = 0; i < 6; i++) {
          const dr = r - pal[i * 3]
          const dg = g - pal[i * 3 + 1]
          const db = b - pal[i * 3 + 2]
          const d = dr * dr + dg * dg + db * db
          if (d < bestD) {
            bestD = d
            best = i
          }
        }
        if (blend && bestD > 0) {
          const cached = blendCache.get(key)
          best = cached ?? this.blendInk(r, g, b, best, bestD)
          if (cached === undefined) blendCache.set(key, best)
        }
        lastKey = key
        lastIdx = best
      }
      out[p] = lastIdx
    }
    return out
  }

  /**
   * 'blend' snapping for one colour that is not an ink: if it lies close to the segment between two inks (squared
   * distance at most a quarter of the squared distance to the nearest ink), the nearer end of that segment; otherwise
   * `nearest`.
   */
  private blendInk(r: number, g: number, b: number, nearest: number, nearestD: number): number {
    const pal = this.simPalette
    let segD = Infinity
    let pick = nearest
    for (let i = 0; i < 6; i++) {
      const ar = pal[i * 3]
      const ag = pal[i * 3 + 1]
      const ab = pal[i * 3 + 2]
      for (let j = i + 1; j < 6; j++) {
        const vr = pal[j * 3] - ar
        const vg = pal[j * 3 + 1] - ag
        const vb = pal[j * 3 + 2] - ab
        const len2 = vr * vr + vg * vg + vb * vb
        if (len2 === 0) continue
        const t = Math.min(1, Math.max(0, ((r - ar) * vr + (g - ag) * vg + (b - ab) * vb) / len2))
        const dr = r - (ar + t * vr)
        const dg = g - (ag + t * vg)
        const db = b - (ab + t * vb)
        const d = dr * dr + dg * dg + db * db
        if (d < segD) {
          segD = d
          pick = t <= 0.5 ? i : j // a tie goes to the lower index, as in 'nearest'
        }
      }
    }
    return segD * 4 <= nearestD ? pick : nearest
  }

  /** The snapped image as RGBA in the sim palette (alpha 255), e.g. for pixelmatch against a golden image. */
  simRgba(indices: Uint8Array): Uint8Array {
    this.assertIndices(indices)
    const out = new Uint8Array(indices.length * 4)
    for (let p = 0; p < indices.length; p++) {
      const s = indices[p] * 3
      out[p * 4] = this.simPalette[s]
      out[p * 4 + 1] = this.simPalette[s + 1]
      out[p * 4 + 2] = this.simPalette[s + 2]
      out[p * 4 + 3] = 255
    }
    return out
  }

  /**
   * The snapped image as packed RGB in the driver palette: every pixel is exactly one ink's driver colour, which is
   * what the display firmware requires.
   */
  driverRgb(indices: Uint8Array): Uint8Array {
    this.assertIndices(indices)
    const pal = this.driverPalette
    const out = new Uint8Array(indices.length * 3)
    for (let p = 0, o = 0; p < indices.length; p++, o += 3) {
      const s = indices[p] * 3
      out[o] = pal[s]
      out[o + 1] = pal[s + 1]
      out[o + 2] = pal[s + 2]
    }
    return out
  }

  /** Fraction of pixels per ink, for logs and metrics. */
  coverage(indices: Uint8Array): Record<InkName, number> {
    const counts = new Array<number>(6).fill(0)
    for (let p = 0; p < indices.length; p++) counts[indices[p]]++
    const out = {} as Record<InkName, number>
    INK_ORDER.forEach((name, i) => (out[name] = indices.length ? counts[i] / indices.length : 0))
    return out
  }

  private assertSize(width: number, height: number): void {
    if (width !== this.width || height !== this.height) {
      throw new RangeError(`expected a ${this.width}x${this.height} image, got ${width}x${height}`)
    }
  }

  private assertIndices(indices: Uint8Array): void {
    if (indices.length !== this.width * this.height) {
      throw new RangeError(`expected ${this.width * this.height} ink indices, got ${indices.length}`)
    }
    for (let p = 0; p < indices.length; p++) {
      if (indices[p] > 5) throw new RangeError(`ink index ${indices[p]} at pixel ${p} is not 0..5`)
    }
  }
}
