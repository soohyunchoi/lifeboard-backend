// FrameRenderer: a render payload → the PNG the Lifeboard display shows.
//
//   DashboardTemplate (1600×1200 landscape, RGBA) → InkEncoder.snap (six inks) → driver RGB per pixel
//   → rotate 90° clockwise into the panel's native 1200×1600 portrait → truecolour PNG
//
// The board hangs landscape while the panel scans portrait, so the frame is turned a quarter clockwise, the same
// transform as PIL's Image.Transpose.ROTATE_270: landscape pixel (x, y) lands at portrait (1199 − y, x). Every
// output pixel is exactly one of SPECTRA6_RGB, which the firmware maps 1:1 to panel colours. Rendering is
// deterministic: the same payload always gives the same bytes.

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../contract/payload'
import { INK_ORDER, InkEncoder, type InkName, type SnapMode } from '../encode/InkEncoder'
import { encodeRgbPng } from '../encode/png'
import { DashboardTemplate } from '../template/DashboardTemplate'

/** The template's landscape canvas. */
export const LANDSCAPE_WIDTH = 1600
export const LANDSCAPE_HEIGHT = 1200

/** The published frame: the panel's native portrait geometry. */
export const FRAME_WIDTH = LANDSCAPE_HEIGHT
export const FRAME_HEIGHT = LANDSCAPE_WIDTH

/** The six colours a frame may contain, as the display contract names them ("spectra6"). */
export const SPECTRA6_RGB = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  yellow: [255, 255, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
} as const satisfies Record<string, readonly [number, number, number]>

/** Encoder ink → display-contract colour name. */
const CONTRACT_NAME: Readonly<Record<InkName, keyof typeof SPECTRA6_RGB>> = {
  black: 'black',
  paper: 'white',
  yellow: 'yellow',
  red: 'red',
  blue: 'blue',
  green: 'green',
}

export interface FrameRendererOptions {
  /** the assets folder, or a folder containing `assets/` (default: found next to the code; see template/assets.ts) */
  assetRoot?: string
  /** how anti-aliased edges snap to inks (default 'blend', as the surf dashboard publishes) */
  snap?: SnapMode
}

export class FrameRenderer {
  private constructor(
    private readonly template: DashboardTemplate,
    private readonly encoder: InkEncoder,
  ) {
    assertSpectra6(encoder.driverPalette)
  }

  /** Load fonts and assets once (per Lambda container) and reuse the renderer for every frame. */
  static async load(opts: FrameRendererOptions = {}): Promise<FrameRenderer> {
    const template = await DashboardTemplate.load({ assetRoot: opts.assetRoot })
    return new FrameRenderer(template, InkEncoder.fromDefaultTokens({ snap: opts.snap }))
  }

  /** The frame as a 1200×1600 RGB PNG containing only SPECTRA6_RGB colours. */
  async render(payload: RenderPayload): Promise<Buffer> {
    const indices = await this.renderInks(payload)
    return encodeRgbPng(rotateClockwise(this.encoder.driverRgb(indices), LANDSCAPE_WIDTH, LANDSCAPE_HEIGHT), FRAME_WIDTH, FRAME_HEIGHT)
  }

  /** The landscape frame as ink indices (InkEncoder order), before rotation; for tests and previews. */
  async renderInks(payload: RenderPayload): Promise<Uint8Array> {
    const img = await this.template.render(payload)
    // resvg's pixels are premultiplied; the dashboard is opaque, so this only matters if that ever changes
    return this.encoder.snap(img.rgba, img.width, img.height, { premultiplied: true })
  }
}

/** Packed RGB `width`×`height` turned 90° clockwise: the result is `height` wide and `width` tall. */
export function rotateClockwise(rgb: Uint8Array, width: number, height: number): Uint8Array {
  if (rgb.length !== width * height * 3) throw new RangeError(`expected ${width * height * 3} RGB bytes, got ${rgb.length}`)
  const out = new Uint8Array(rgb.length)
  // destination row r is source column r, read bottom to top
  for (let r = 0, o = 0; r < width; r++) {
    for (let c = 0; c < height; c++, o += 3) {
      const i = ((height - 1 - c) * width + r) * 3
      out[o] = rgb[i]
      out[o + 1] = rgb[i + 1]
      out[o + 2] = rgb[i + 2]
    }
  }
  return out
}

/** The encoder's driver palette must be exactly the contract's colours, or a frame could carry an off-palette pixel. */
function assertSpectra6(driverPalette: Uint8Array): void {
  INK_ORDER.forEach((ink, i) => {
    const want = SPECTRA6_RGB[CONTRACT_NAME[ink]]
    const got = [...driverPalette.subarray(i * 3, i * 3 + 3)]
    if (got.some((v, k) => v !== want[k])) {
      throw new Error(`assets/tokens.json ink ${ink} drives ${got.join(',')}, but the display contract needs ${want.join(',')}`)
    }
  })
}
