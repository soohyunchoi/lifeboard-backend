// resvg helpers: rasterize an SVG string (optionally with the template fonts for <text>), and wrap RGBA pixels as
// a PNG data URI so a pre-rendered canvas (map, tide chart) can sit inside the Satori tree as an <img>.

import { Resvg, type ResvgRenderOptions } from '@resvg/resvg-js'
import { PNG } from 'pngjs'
import { templateFonts, type SatoriFont } from './assets'

export interface Raster {
  width: number
  height: number
  /** RGBA, row-major, 4 bytes per pixel */
  rgba: Uint8Array
  /** the same pixels encoded as PNG */
  png: Buffer
}

export interface RasterizeOptions {
  /** force the output width in px (scales the SVG); default: the SVG's own width */
  width?: number
  /** fill behind the SVG; default transparent */
  background?: string
  /**
   * Shape rendering hint passed to resvg (0 optimizeSpeed = no anti-aliasing, 1 crispEdges, 2 geometricPrecision).
   * Default 2, matching a Figma export. Text always renders with anti-aliasing.
   */
  shapeRendering?: 0 | 1 | 2
}

/**
 * Rasterize an SVG document with resvg. <text> elements (map labels, tide chart axis labels) use the template
 * fonts: `fonts` defaults to the ones DashboardTemplate.load() loaded. resvg loads them by path and never loads
 * system fonts, so the result is the same on a laptop and in Lambda. Families: "Jersey 10", "JetBrains Mono"
 * (400/500/700), "Silkscreen" (400/700). SVG coordinates map 1:1 to pixels unless `opts.width` is set.
 */
export function rasterizeSvg(svg: string, fonts: readonly SatoriFont[] = templateFonts(), opts: RasterizeOptions = {}): Raster {
  const options: ResvgRenderOptions = {
    font: {
      loadSystemFonts: false,
      fontFiles: fonts.map((f) => f.path),
      defaultFontFamily: fonts[0]?.name ?? 'JetBrains Mono',
    },
    shapeRendering: opts.shapeRendering ?? 2,
    textRendering: 1,
    imageRendering: 1,
    ...(opts.width ? { fitTo: { mode: 'width' as const, value: opts.width } } : {}),
    ...(opts.background ? { background: opts.background } : {}),
  }
  const img = new Resvg(svg, options).render()
  const rgba = new Uint8Array(img.pixels.buffer, img.pixels.byteOffset, img.pixels.byteLength)
  return { width: img.width, height: img.height, rgba, png: img.asPng() }
}

/** Encode RGBA pixels as a PNG buffer. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const png = new PNG({ width, height })
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  return PNG.sync.write(png)
}

/** Decode a PNG buffer to RGBA. */
export function decodePng(buf: Buffer): { width: number; height: number; rgba: Uint8Array } {
  const png = PNG.sync.read(buf)
  return { width: png.width, height: png.height, rgba: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) }
}

export function pngDataUri(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`
}

/** Rasterize an SVG and return it as a PNG data URI, ready for `<img src>` in the Satori tree. */
export function svgToPngDataUri(svg: string, fonts: readonly SatoriFont[] = templateFonts(), opts: RasterizeOptions = {}): string {
  return pngDataUri(rasterizeSvg(svg, fonts, opts).png)
}
