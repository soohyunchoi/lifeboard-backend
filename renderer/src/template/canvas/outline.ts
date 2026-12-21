import { Resvg } from '@resvg/resvg-js'
import { canvasFontPaths } from './assets'

/**
 * Converts every `<text>` in an SVG document to outline paths (resvg's usvg tree, re-serialized), using the repo
 * fonts. Use it before nesting a canvas SVG as an image (Satori `<img>`, an SVG `<image>`, a data URI): resvg-js
 * does not pass fonts to nested SVG images, so their text would otherwise render blank.
 */
export function outlineText(svg: string): string {
  return new Resvg(svg, { font: { fontFiles: canvasFontPaths(), loadSystemFonts: false } }).toString()
}
