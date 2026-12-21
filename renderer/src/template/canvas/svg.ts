import { INK, type InkName } from './ink'
import { STYLE, baselineOffset, glyphOffsets, textWidth, type StyleName } from './fontMetrics'

/** Compact number for path data: at most 2 decimals, no trailing zeros, no "-0". */
export function n(v: number): string {
  const r = Math.round(v * 100) / 100
  return Object.is(r, -0) ? '0' : String(r)
}

/**
 * Characters XML 1.0 can't carry at all (C0 controls other than tab/LF/CR, U+FFFE/U+FFFF, lone surrogates): resvg
 * rejects the whole document if one slips into a payload string, so they are dropped rather than escaped.
 */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** `s` without the characters XML can't carry. */
export function xmlSafe(s: string): string {
  return String(s).replace(XML_INVALID, '')
}

/** Escape a string for SVG text content or a double- or single-quoted attribute; drops XML-invalid characters. */
export function esc(s: string): string {
  return xmlSafe(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function svgDocument(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`
}

export function rect(x: number, y: number, w: number, h: number, ink: InkName, extra = ''): string {
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${INK[ink]}"${extra ? ' ' + extra : ''}/>`
}

/** Axis-aligned pixel rectangle as path data (for batching many rects into one <path>). */
export function rectPath(x: number, y: number, w: number, h: number): string {
  return `M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}z`
}

export interface TextOpts {
  /** Line box top (Figma text node y). */
  top: number
  /** Left edge of the line (Figma text node x, or line start for centred multi-line text). */
  left: number
  /**
   * Snap to whole pixels like Figma's export of unrotated text: the baseline always, glyph origins too for the pixel
   * font (Silkscreen stays crisp in the golden; JetBrains Mono matches best unsnapped). Rotated text passes false.
   */
  snap?: boolean
  /**
   * The text sits on a colored fill (e.g. the red NOW tag) and keeps its contrast ink when a theme remaps the canvas
   * inks (recolorSvg); other text is on paper or black and follows the theme's text map.
   */
  fixed?: boolean
}

/**
 * One line of text placed like a Figma text node (line box top-left), in one of the canvas text styles. Glyphs get
 * explicit x positions (advance + letter spacing, then rounded when snapping), so the result doesn't depend on how
 * the rasterizer accumulates letter-spacing.
 */
export function textLine(style: StyleName, ink: InkName, content: string, o: TextOpts): string {
  const s = STYLE[style]
  const snap = o.snap !== false
  const base = o.top + baselineOffset(s)
  const y = snap ? Math.round(base) : base
  const chars = xmlSafe(content)
  const offs = glyphOffsets(s, chars).slice(0, -1)
  const snapX = snap && s.family === 'Silkscreen'
  const xs = offs.map((d) => n(snapX ? Math.round(o.left + d) : o.left + d)).join(' ')
  return (
    `<text x="${xs}" y="${n(y)}" font-family="${s.family}" font-weight="${s.weight}" font-size="${s.size}" ` +
    `fill="${INK[ink]}"${o.fixed ? ' data-ink="fixed"' : ''} xml:space="preserve">${esc(chars)}</text>`
  )
}

export function measure(style: StyleName, content: string): number {
  return textWidth(STYLE[style], content)
}

/**
 * `content` cut to at most `maxWidth` px in a canvas style, with an ellipsis when cut. Payload strings in the
 * canvases (legend values, tide labels) go through this so a runaway string can't push a box off the canvas.
 */
export function fitText(style: StyleName, content: string, maxWidth: number, ellipsis = '…'): string {
  if (measure(style, content) <= maxWidth) return content
  const chars = [...content]
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(style, chars.slice(0, mid).join('').trimEnd() + ellipsis) <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return chars.slice(0, lo).join('').trimEnd() + ellipsis
}
