// Text primitive shared by every component: one Figma text style, one ink, Figma's text box geometry.
//
// Two Figma/Satori differences are corrected here so ported layouts land on the same pixels:
// - Figma's auto-width text box is ceil(advances + spacing between glyphs) (see measure.ts); CSS and Satori use
//   the exact width plus the spacing after the last glyph. Text sets the Figma width explicitly when the fonts
//   are registered, else falls back to a negative right margin of one letter-spacing.
// - Figma and Satori place the baseline differently inside the line box (see BASELINE_FIX); a relative `top`
//   nudge moves the glyphs without moving the box.

import type { CSSProperties, ReactNode } from 'react'
import { figmaTextWidth } from '../measure'
import { BASELINE_FIX, TS, type TextStyleName } from '../tokens'

export interface TextProps {
  /** Figma text style name, e.g. "Label/M" */
  s: TextStyleName
  color: string
  children: ReactNode
  /**
   * Absolute placement (panel- or parent-relative), like a Figma text node with x/y. Omit both for a flex item.
   */
  x?: number
  y?: number
  /**
   * Fixed-size text box (Figma textAutoResize NONE): width/height in px, with horizontal and vertical alignment.
   * Text never wraps and is not clipped (Figma doesn't clip text either).
   */
  box?: { w?: number; h?: number; align?: 'left' | 'center' | 'right'; valign?: 'top' | 'center' | 'bottom' }
  style?: CSSProperties
}

const JUSTIFY = { left: 'flex-start', center: 'center', right: 'flex-end' } as const

/** Plain text content of children, if it is all strings/numbers. */
function plainText(children: ReactNode): string | undefined {
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children) && children.every((c) => typeof c === 'string' || typeof c === 'number')) return children.join('')
  return undefined
}

/**
 * The CSS for a text style: baseline nudge (relative `top`) and Figma's box width. Pass the text to get the
 * explicit Figma width; without it (or before fonts are registered) the trailing spacing is cancelled by a margin.
 */
export function textCss(s: TextStyleName, color: string, text?: string): CSSProperties {
  const t = TS[s]
  const w = text === undefined ? undefined : figmaTextWidth(s, text)
  return {
    display: 'flex',
    flexShrink: 0,
    whiteSpace: 'pre',
    fontFamily: t.fontFamily,
    fontWeight: t.fontWeight,
    fontSize: t.fontSize,
    lineHeight: t.lineHeight,
    letterSpacing: t.letterSpacing,
    color,
    position: 'relative',
    top: BASELINE_FIX[s],
    ...(w !== undefined ? { width: w } : t.letterSpacing ? { marginRight: -t.letterSpacing } : {}),
    ...(t.textDecoration ? { textDecoration: t.textDecoration, textDecorationColor: color } : {}),
    ...(t.textTransform ? { textTransform: t.textTransform } : {}),
  }
}

export function Text({ s, color, children, x, y, box, style }: TextProps) {
  const css = textCss(s, color, plainText(children))
  const placed: CSSProperties =
    x !== undefined || y !== undefined ? { position: 'absolute', left: x ?? 0, top: y ?? 0 } : {}
  if (!box) {
    if (placed.position) {
      // the nudge must add to the absolute top, so wrap: outer box placed, inner glyphs nudged
      return (
        <div style={{ display: 'flex', ...placed, ...style }}>
          <div style={css}>{children}</div>
        </div>
      )
    }
    return <div style={{ ...css, ...style }}>{children}</div>
  }
  // Figma's textAlignVertical shifts the line box by a whole pixel (CENTER of a 20.8 px line in a 22 px box lands
  // 1 px down on the golden export), so vertical alignment is an explicit rounded offset rather than flex centering.
  const lh = parseFloat(TS[s].lineHeight)
  const valign = box.valign ?? 'top'
  const dy =
    box.h === undefined || valign === 'top' ? 0 : Math.round(valign === 'center' ? (box.h - lh) / 2 : box.h - lh)
  return (
    <div
      style={{
        display: 'flex',
        flexShrink: 0,
        ...(box.w !== undefined ? { width: box.w } : {}),
        ...(box.h !== undefined ? { height: box.h } : {}),
        justifyContent: JUSTIFY[box.align ?? 'left'],
        alignItems: 'flex-start',
        ...placed,
        ...style,
      }}
    >
      <div style={{ ...css, marginTop: dy }}>{children}</div>
    </div>
  )
}
