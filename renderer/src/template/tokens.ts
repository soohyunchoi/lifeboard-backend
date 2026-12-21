// Design tokens from assets/tokens.json (inlined at build time), resolved into values the JSX components use
// directly: the six inks, the Figma text styles as px values, panel boxes and layout rules.

import tokensJson from '../../assets/tokens.json' with { type: 'json' }

// ---------------------------------------------------------------------------------------------------------------
// Inks

/** The six Spectra 6 inks in their simulated ("Panel sim") colors. Every fill and stroke uses one of these. */
export const INK = {
  black: '#141414',
  paper: '#F3F0E7',
  red: '#C3352B',
  yellow: '#EDC531',
  green: '#2E7A4B',
  blue: '#284C9E',
} as const
export type InkName = keyof typeof INK
export type InkHex = (typeof INK)[InkName]
export const INK_NAMES = Object.keys(INK) as InkName[]

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

/** The six inks as RGB triples. */
export const INK_RGB = Object.fromEntries(INK_NAMES.map((k) => [k, hexToRgb(INK[k])])) as Record<
  InkName,
  [number, number, number]
>

/**
 * A theme's inks, as the Figma concepts remap the six ink variables (figma-history 014 swap()):
 * - DAY: the plain design.
 * - NIGHT (concept 8): every non-text paint swaps paper and black; then every text takes the contrast ink of the
 *   fill behind it (016): black on paper or yellow, paper on everything else.
 * - CYANOTYPE (concept 4): every paint bound to black, text included, becomes blue; status colors stay.
 *
 * Components use `paper` / `black` for structure (panel fill; text, borders, dividers, header bars), `ink[...]` for
 * fixed-color fills, and textOn() for text on a filled ink.
 */
export interface Palette {
  mode: 'day' | 'night'
  /** structural paper: page and panel fill, text on header bars */
  paper: string
  /** structural black: text, borders, dividers, header bars */
  black: string
  /** every ink after the theme's remap */
  ink: Readonly<Record<InkName, string>>
  /** text ink on a light fill (paper, yellow) and on a dark one (black, red, green, blue) */
  onLight: string
  onDark: string
}
export const DAY: Palette = { mode: 'day', paper: INK.paper, black: INK.black, ink: INK, onLight: INK.black, onDark: INK.paper }
export const NIGHT: Palette = {
  mode: 'night',
  paper: INK.black,
  black: INK.paper,
  ink: { ...INK, paper: INK.black, black: INK.paper },
  onLight: INK.black,
  onDark: INK.paper,
}
export const CYANOTYPE: Palette = {
  mode: 'day',
  paper: INK.paper,
  black: INK.blue,
  ink: { ...INK, black: INK.blue },
  onLight: INK.blue,
  onDark: INK.paper,
}
export function paletteFor(mode: 'day' | 'night' | undefined): Palette {
  return mode === 'night' ? NIGHT : DAY
}

/** True for the light inks (paper, yellow): text on them is dark. */
export function isLightInk(hex: string): boolean {
  const h = hex.toUpperCase()
  return h === INK.paper || h === INK.yellow
}

/** The text ink for a filled background (a hex from `pal`): figma-history 016's contrast rule. */
export function textOn(pal: Palette, fill: string): string {
  return isLightInk(fill) ? pal.onLight : pal.onDark
}

// ---------------------------------------------------------------------------------------------------------------
// Fonts and text styles

export const FONT = {
  display: 'Jersey 10',
  mono: 'JetBrains Mono',
  pixel: 'Silkscreen',
} as const

export type FontWeight = 400 | 500 | 700

/** Font files in assets/fonts and the Satori family/weight each one registers as. */
export const FONT_FILES: ReadonlyArray<{ file: string; family: string; weight: FontWeight }> = [
  { file: 'Jersey10-Regular.ttf', family: FONT.display, weight: 400 },
  { file: 'JetBrainsMono-Regular.ttf', family: FONT.mono, weight: 400 },
  { file: 'JetBrainsMono-Medium.ttf', family: FONT.mono, weight: 500 },
  { file: 'JetBrainsMono-Bold.ttf', family: FONT.mono, weight: 700 },
  { file: 'Silkscreen-Regular.ttf', family: FONT.pixel, weight: 400 },
  { file: 'Silkscreen-Bold.ttf', family: FONT.pixel, weight: 700 },
]

export type TextStyleName =
  | 'Display/Hero'
  | 'Display/XL'
  | 'Display/L'
  | 'Display/M'
  | 'Data/L'
  | 'Data/M'
  | 'Data/S'
  | 'Data/S Done'
  | 'Data/XS'
  | 'Label/M'
  | 'Label/L'
  | 'Label/XS'

/** A Figma text style as CSS values for Satori (all px). Spread it into a `style`. */
export interface TextStyle {
  fontFamily: string
  fontWeight: FontWeight
  fontSize: number
  /** px: Figma PERCENT line height × size */
  lineHeight: string
  /** px: Figma PERCENT tracking × size */
  letterSpacing: number
  textDecoration?: 'line-through'
  textTransform?: 'uppercase'
}

type RawStyle = readonly [string, number, number, number, string?] | (string | number)[]

function resolveStyle(raw: RawStyle): TextStyle {
  const [file, size, lh, ls, deco] = raw as [string, number, number, number, string?]
  const font = FONT_FILES.find((f) => f.file === file)
  if (!font) throw new Error(`tokens.json: unknown font file ${file}`)
  return {
    fontFamily: font.family,
    fontWeight: font.weight,
    fontSize: size,
    lineHeight: `${Math.round(size * lh * 100) / 100}px`,
    letterSpacing: Math.round(size * ls * 1000) / 1000,
    ...(deco === 'line-through' ? { textDecoration: 'line-through' as const } : {}),
  }
}

const rawStyles = tokensJson.text_styles as unknown as Record<string, RawStyle>

/**
 * Text styles by Figma name. Label/XS is not in tokens.json (added in figma-history 021): Silkscreen at its native
 * 8 px, 8 px line height (the probe's pick), no tracking, uppercase.
 */
export const TS: Record<TextStyleName, TextStyle> = {
  ...(Object.fromEntries(Object.entries(rawStyles).map(([k, v]) => [k, resolveStyle(v)])) as Record<
    Exclude<TextStyleName, 'Label/XS'>,
    TextStyle
  >),
  'Label/XS': {
    fontFamily: FONT.pixel,
    fontWeight: 400,
    fontSize: 8,
    lineHeight: '8px',
    letterSpacing: 0,
    textTransform: 'uppercase',
  },
}

/**
 * Vertical font metrics (ascender, descender as fractions of the em) from each TTF's hhea/OS2 tables
 * (USE_TYPO_METRICS is set in all three, and typo == hhea).
 */
const FONT_METRICS: Record<string, { ascent: number; descent: number }> = {
  [FONT.display]: { ascent: 1125 / 1400, descent: 375 / 1400 },
  [FONT.mono]: { ascent: 1020 / 1000, descent: 300 / 1000 },
  [FONT.pixel]: { ascent: 1030 / 1000, descent: 250 / 1000 },
}

/**
 * Where Figma puts the baseline below the top of a text line box: the CSS half-leading position
 * (lineHeight − (ascent + descent)) / 2 + ascent, rounded to a whole pixel. Figma doesn't snap the line box itself,
 * so a half-pixel top keeps a half-pixel baseline. Fitted to the golden export: Jersey 10/40 +31, Silkscreen/16
 * +14 (on a half-pixel top in the footer), JetBrains Mono/32 +29, /16 +16, /14 +14.
 */
export function figmaBaseline(style: TextStyleName): number {
  const t = TS[style]
  const m = FONT_METRICS[t.fontFamily]
  const lh = parseFloat(t.lineHeight)
  return Math.round((lh - (m.ascent + m.descent) * t.fontSize) / 2 + m.ascent * t.fontSize)
}

/**
 * Where Satori 0.67 puts it: round(ascent) + floor((lineHeight − round(ascent + descent)) / 2), i.e. whole pixels
 * from rounded metrics (measured from its SVG glyph paths for every style).
 */
export function satoriBaseline(style: TextStyleName): number {
  const t = TS[style]
  const m = FONT_METRICS[t.fontFamily]
  const lh = parseFloat(t.lineHeight)
  return Math.round(m.ascent * t.fontSize) + Math.floor((lh - Math.round((m.ascent + m.descent) * t.fontSize)) / 2)
}

/**
 * Per-style vertical nudge (px) that moves Satori's glyphs onto Figma's baseline without changing layout (+1 for
 * Display/M, Data/S, Data/M; 0 or ±1 elsewhere). Render with pointScaleFactor 0 so fractional tops stay fractional
 * like Figma's.
 */
export const BASELINE_FIX = Object.fromEntries(
  (Object.keys(TS) as TextStyleName[]).map((k) => [k, Math.round((figmaBaseline(k) - satoriBaseline(k)) * 1000) / 1000]),
) as Record<TextStyleName, number>

/** Pixel height of one line of a text style (its Figma line height). */
export function lineHeightPx(style: TextStyleName): number {
  return parseFloat(TS[style].lineHeight)
}

// ---------------------------------------------------------------------------------------------------------------
// Layout tokens

export type PanelName = 'Header' | 'Map' | 'Conditions' | 'Tide' | 'Week' | 'Slot (Todos)' | 'Footer'
/** [x, y, w, h] in dashboard px */
export type Box = readonly [number, number, number, number]

export const CANVAS = { width: 1600, height: 1200 } as const
export const PANELS = tokensJson.panels as unknown as Record<PanelName, Box>
export const RULES = tokensJson.rules
export const MAP_TOKENS = {
  viewport: tokensJson.map.viewport as unknown as readonly [number, number],
  offsetInPanel: tokensJson.map.offset_in_panel as unknown as readonly [number, number],
  legendBox: tokensJson.map.legend_box as unknown as Box,
}
export const TIDE_TOKENS = {
  frameInPanel: tokensJson.tide_chart.frame_in_panel as unknown as Box,
}
/** The five boxed panels (they get borders, headers and, on themed variants, hard shadows). */
export const BOXED_PANELS: ReadonlyArray<Exclude<PanelName, 'Header' | 'Footer'>> = [
  'Map',
  'Conditions',
  'Tide',
  'Week',
  'Slot (Todos)',
]
