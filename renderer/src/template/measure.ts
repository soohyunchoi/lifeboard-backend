// Text measurement from the TTFs' own advance widths, so components can size text boxes the way Figma does.
//
// Figma's auto-width text boxes are sum of advances + letter spacing between glyphs (not after the last one),
// rounded up to a whole pixel for letter-spaced styles. Checked on the golden export: "HI" pill 35 px, LIVE chip
// 73 px, NEXT chip 130 px, "ROCKAWAY 90TH" 227 px, the right-aligned map meta. Satori lays text out at its exact
// fractional width with trailing spacing, so Text sets these widths explicitly once fonts are registered.
// (Satori applies no kerning for these fonts; neither does this, and the totals match Satori's to the 1/64 px.)

import { TS, type TextStyleName } from './tokens'

interface FontAdvances {
  unitsPerEm: number
  /** advance width (font units) by code point */
  advance: Map<number, number>
  /** advance of .notdef / missing glyphs */
  fallback: number
}

const registry = new Map<string, FontAdvances>()
const keyOf = (family: string, weight: number) => `${family}|${weight}`

/** Parse the cmap (format 4) and hmtx tables of a TrueType font into a code point → advance map. */
export function parseAdvances(buf: Buffer): FontAdvances {
  const numTables = buf.readUInt16BE(4)
  const tables: Record<string, number> = {}
  for (let i = 0; i < numTables; i++) {
    const o = 12 + 16 * i
    tables[buf.toString('ascii', o, o + 4)] = buf.readUInt32BE(o + 8)
  }
  for (const t of ['head', 'hhea', 'hmtx', 'cmap']) if (tables[t] === undefined) throw new Error(`font has no ${t} table`)
  const unitsPerEm = buf.readUInt16BE(tables.head + 18)
  const numHMetrics = buf.readUInt16BE(tables.hhea + 34)
  const adv = (gid: number) => buf.readUInt16BE(tables.hmtx + 4 * Math.min(gid, numHMetrics - 1))
  const advance = new Map<number, number>()
  const cmap = tables.cmap
  const n = buf.readUInt16BE(cmap + 2)
  for (let i = 0; i < n; i++) {
    const platform = buf.readUInt16BE(cmap + 4 + i * 8)
    const encoding = buf.readUInt16BE(cmap + 6 + i * 8)
    const sub = cmap + buf.readUInt32BE(cmap + 8 + i * 8)
    if (buf.readUInt16BE(sub) !== 4 || !((platform === 3 && encoding === 1) || platform === 0)) continue
    const segX2 = buf.readUInt16BE(sub + 6)
    const ends = sub + 14
    const starts = ends + segX2 + 2
    const deltas = starts + segX2
    const ranges = deltas + segX2
    for (let s = 0; s < segX2 / 2; s++) {
      const end = buf.readUInt16BE(ends + 2 * s)
      const start = buf.readUInt16BE(starts + 2 * s)
      const delta = buf.readInt16BE(deltas + 2 * s)
      const ro = buf.readUInt16BE(ranges + 2 * s)
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let gid: number
        if (ro === 0) gid = (c + delta) & 0xffff
        else {
          const g = buf.readUInt16BE(ranges + 2 * s + ro + 2 * (c - start))
          gid = g ? (g + delta) & 0xffff : 0
        }
        if (gid) advance.set(c, adv(gid))
      }
    }
    break
  }
  return { unitsPerEm, advance, fallback: adv(0) }
}

/** Register fonts (the Satori font list) for measurement. DashboardTemplate.load() does this. */
export function registerFonts(fonts: ReadonlyArray<{ name: string; weight: number; data: Buffer }>): void {
  for (const f of fonts) registry.set(keyOf(f.name, f.weight), parseAdvances(f.data))
}

export function fontsRegistered(): boolean {
  return registry.size > 0
}

/**
 * Exact laid-out width of `text` in a text style: advances + letter spacing between glyphs (not after the last).
 * Returns undefined when the style's font isn't registered.
 */
export function textWidth(style: TextStyleName, text: string): number | undefined {
  const t = TS[style]
  const f = registry.get(keyOf(t.fontFamily, t.fontWeight))
  if (!f) return undefined
  const chars = [...(t.textTransform === 'uppercase' ? text.toUpperCase() : text)]
  if (!chars.length) return 0
  let units = 0
  for (const ch of chars) units += f.advance.get(ch.codePointAt(0)!) ?? f.fallback
  return (units / f.unitsPerEm) * t.fontSize + t.letterSpacing * (chars.length - 1)
}

/**
 * Figma's auto-width box for `text`: textWidth, rounded up to a whole pixel when the style has letter spacing
 * (the untracked JetBrains Mono styles keep their exact fractional width, e.g. 53 × 8.4 = 445.2 in the footer).
 * Undefined when fonts aren't registered.
 */
export function figmaTextWidth(style: TextStyleName, text: string): number | undefined {
  const w = textWidth(style, text)
  if (w === undefined) return undefined
  return TS[style].letterSpacing ? Math.ceil(w - 1e-6) : w
}

/**
 * `text` cut to fit `maxWidth` px in a style, with `ellipsis` appended when cut (e.g. the buoy line at 714 px).
 * Returns the text unchanged when it fits or when fonts aren't registered.
 */
export function truncateToWidth(style: TextStyleName, text: string, maxWidth: number, ellipsis = '…'): string {
  const full = textWidth(style, text)
  if (full === undefined || full <= maxWidth) return text
  const chars = [...text]
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const w = textWidth(style, chars.slice(0, mid).join('').trimEnd() + ellipsis) ?? 0
    if (w <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return chars.slice(0, lo).join('').trimEnd() + ellipsis
}
