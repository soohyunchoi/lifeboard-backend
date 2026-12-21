import { assetBytes } from './assets'

/**
 * Minimal TrueType reader: advance widths (cmap + hmtx) and vertical metrics (hhea). Enough to lay out labels the way
 * Figma does (tag widths, centring, auto-layout hugging) without a font library. No kerning: the bundled Silkscreen,
 * JetBrains Mono and Jersey 10 builds have no `kern` feature (their GPOS only carries mark/mkmk).
 */
export interface FontFace {
  unitsPerEm: number
  ascender: number
  descender: number
  advance(codePoint: number): number
}

function tableDirectory(buf: Buffer): Map<string, { offset: number; length: number }> {
  const n = buf.readUInt16BE(4)
  const out = new Map<string, { offset: number; length: number }>()
  for (let i = 0; i < n; i++) {
    const rec = 12 + 16 * i
    out.set(buf.toString('latin1', rec, rec + 4), { offset: buf.readUInt32BE(rec + 8), length: buf.readUInt32BE(rec + 12) })
  }
  return out
}

function parseCmap(buf: Buffer, base: number): Map<number, number> {
  const map = new Map<number, number>()
  const n = buf.readUInt16BE(base + 2)
  let best = -1
  let bestFormat = 0
  for (let i = 0; i < n; i++) {
    const rec = base + 4 + 8 * i
    const platform = buf.readUInt16BE(rec)
    const encoding = buf.readUInt16BE(rec + 2)
    const off = base + buf.readUInt32BE(rec + 4)
    const format = buf.readUInt16BE(off)
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))
    if (unicode && (format === 12 || (format === 4 && bestFormat !== 12))) {
      best = off
      bestFormat = format
    }
  }
  if (best < 0) return map
  if (bestFormat === 4) {
    const segX2 = buf.readUInt16BE(best + 6)
    const ends = best + 14
    const starts = ends + segX2 + 2
    const deltas = starts + segX2
    const ranges = deltas + segX2
    for (let s = 0; s < segX2 / 2; s++) {
      const end = buf.readUInt16BE(ends + 2 * s)
      const start = buf.readUInt16BE(starts + 2 * s)
      const delta = buf.readInt16BE(deltas + 2 * s)
      const rangeOffset = buf.readUInt16BE(ranges + 2 * s)
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g: number
        if (rangeOffset === 0) g = (c + delta) & 0xffff
        else {
          const at = ranges + 2 * s + rangeOffset + 2 * (c - start)
          g = buf.readUInt16BE(at)
          if (g !== 0) g = (g + delta) & 0xffff
        }
        if (g !== 0) map.set(c, g)
      }
    }
  } else {
    const groups = buf.readUInt32BE(best + 12)
    for (let i = 0; i < groups; i++) {
      const rec = best + 16 + 12 * i
      const start = buf.readUInt32BE(rec)
      const end = buf.readUInt32BE(rec + 4)
      const g0 = buf.readUInt32BE(rec + 8)
      for (let c = start; c <= end; c++) map.set(c, g0 + (c - start))
    }
  }
  return map
}

function parseFont(buf: Buffer): FontFace {
  const dir = tableDirectory(buf)
  const t = (tag: string) => {
    const e = dir.get(tag)
    if (!e) throw new Error(`font is missing table ${tag}`)
    return e.offset
  }
  const unitsPerEm = buf.readUInt16BE(t('head') + 18)
  const hhea = t('hhea')
  const ascender = buf.readInt16BE(hhea + 4)
  const descender = buf.readInt16BE(hhea + 6)
  const numHMetrics = buf.readUInt16BE(hhea + 34)
  const hmtx = t('hmtx')
  const cmap = parseCmap(buf, t('cmap'))
  return {
    unitsPerEm,
    ascender,
    descender,
    advance: (cp) => buf.readUInt16BE(hmtx + 4 * Math.min(cmap.get(cp) ?? 0, numHMetrics - 1)),
  }
}

const faces = new Map<string, FontFace>()

export function fontFace(file: string): FontFace {
  let f = faces.get(file)
  if (!f) {
    f = parseFont(assetBytes(`fonts/${file}`))
    faces.set(file, f)
  }
  return f
}

/** A Figma text style as used by the canvases (assets/tokens.json `text_styles`). */
export interface TextStyle {
  file: string
  family: 'Silkscreen' | 'JetBrains Mono' | 'Jersey 10'
  weight: 400 | 500 | 700
  size: number
  /**
   * Line height in px: Figma PERCENT line height × size, rounded to whole px the way Figma lays text out (Data/XS is
   * 130% of 14 = 18.2, but the golden's legend rows, legend height and two-line tide labels all use 18).
   */
  lineHeight: number
  /** Letter spacing in px (Figma PERCENT letter spacing × size). */
  letterSpacing: number
}

export const STYLE = {
  'Label/M': { file: 'Silkscreen-Regular.ttf', family: 'Silkscreen', weight: 400, size: 16, lineHeight: 16, letterSpacing: 0.96 },
  'Label/L': { file: 'Silkscreen-Bold.ttf', family: 'Silkscreen', weight: 700, size: 24, lineHeight: 24, letterSpacing: 0.96 },
  'Data/XS': { file: 'JetBrainsMono-Regular.ttf', family: 'JetBrains Mono', weight: 400, size: 14, lineHeight: 18, letterSpacing: 0 },
} as const satisfies Record<string, TextStyle>

export type StyleName = keyof typeof STYLE

/**
 * Width of one line the way Figma measures a hugging text box: advances plus letter spacing between characters.
 * Figma drops the trailing spacing (checked against the golden NOW tag and map legend widths).
 */
export function textWidth(style: TextStyle, text: string): number {
  const offs = glyphOffsets(style, text)
  return offs.length ? offs[offs.length - 1]! : 0
}

/**
 * Pen position of each character relative to the line start, followed by the line width (so length = chars + 1).
 * Positions include letter spacing; the width drops the trailing spacing like Figma does.
 */
export function glyphOffsets(style: TextStyle, text: string): number[] {
  const face = fontFace(style.file)
  const cps = [...text].map((c) => c.codePointAt(0) ?? 0)
  const scale = style.size / face.unitsPerEm
  const out: number[] = []
  let pen = 0
  for (let i = 0; i < cps.length; i++) {
    out.push(pen)
    pen += face.advance(cps[i]!) * scale
    if (i + 1 < cps.length) pen += style.letterSpacing
  }
  out.push(pen)
  return out
}

/**
 * Baseline offset from the top of a Figma text line box: Figma centres the font's ascender..descender extent inside
 * the line height, so baseline = (lineHeight − (asc − desc)·size/upm) / 2 + asc·size/upm.
 */
export function baselineOffset(style: TextStyle): number {
  const face = fontFace(style.file)
  const asc = (face.ascender * style.size) / face.unitsPerEm
  const desc = (face.descender * style.size) / face.unitsPerEm
  return (style.lineHeight - (asc - desc)) / 2 + asc
}
