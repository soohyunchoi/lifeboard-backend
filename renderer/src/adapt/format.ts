// Display formatting for the render payload: the payload's strings are display-ready (uppercase, units glued on),
// following contract/sample-payload.json: "1-2+FT", "14MPH NNW", "1.3FT 11s SE 135°", "7:49P", "3.6FT WED".

import { compass16, formatClock, formatDow, normDeg, roundTo, TZ, type Instant } from '../derive'

/** Payload degrees: [0, 360), whole degrees, except half-degree 16-point centres such as 202.5 stay as they are. */
export function payloadDeg(deg: number): number {
  const d = normDeg(deg)
  const out = Number.isInteger(d * 2) ? d : Math.round(d)
  return out >= 360 ? out - 360 : out
}

/** One decimal, never "-0.0": 3.599 → "3.6", -0.044 → "0.0". */
export function ft1(x: number): string {
  return roundTo(x, 1).toFixed(1)
}

/** "14MPH NNW" (Week Ahead wind cell). */
export function windCellLabel(mph: number, fromDeg: number): string {
  return `${Math.round(mph)}MPH ${compass16(fromDeg)}`
}

/**
 * Whole degrees for the map legend, 0..359: "112.5" → "113". The legend sizes to its text and the map drops street
 * labels it would cover, so NDBC's 16-point directions (ESE = 112.5°) must not widen it by two characters.
 */
export function mapDegText(deg: number): string {
  return String(((Math.round(deg) % 360) + 360) % 360)
}

/** "7MPH SW 230°" (map legend). */
export function mapWindLabel(mph: number, fromDeg: number): string {
  return `${Math.round(mph)}MPH ${compass16(fromDeg)} ${mapDegText(fromDeg)}°`
}

/** "1.3FT 11s SE 135°" (map legend). */
export function mapSwellLabel(heightFt: number, periodS: number, fromDeg: number): string {
  return `${ft1(heightFt)}FT ${Math.round(periodS)}s ${compass16(fromDeg)} ${mapDegText(fromDeg)}°`
}

/** Tide chart label: "HI 3.6\n7:49P", "LO 0.3\n1A". */
export function tideExtremeLabel(type: 'HI' | 'LO', ft: number, t: Instant, tz: string = TZ): string {
  return `${type} ${ft1(ft)}\n${formatClock(t, { compact: true, tz })}`
}

/** Next Tides cell detail: "3.6FT WED". */
export function tideNextDetail(ft: number, t: Instant, tz: string = TZ): string {
  return `${ft1(ft)}FT ${formatDow(t, tz)}`
}

/** Cut to `max` code points with a trailing ellipsis (the schema counts code points). */
export function truncateChars(s: string, max: number): string {
  const chars = [...s]
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

/**
 * Sky pill budget: the AIR stat cell's Outline pill (Label/M, 8 px padding, 2 px border) starts 20 px into a
 * 187 px cell, so the text gets at most 143 px. Every mapped word below fits; free text passes through only up to
 * SKY_MAX characters (10 of the widest Silkscreen capitals are 149 px, real words are well under).
 */
export const SKY_MAX = 10
export const SKY_MAX_PX = 143

const SKY_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/THUNDER|T-STORM|TSTORM/, 'T-STORMS'],
  [/BLIZZARD/, 'BLIZZARD'],
  [/FREEZING RAIN|FREEZING DRIZZLE|SLEET|ICE PELLETS|WINTRY MIX|RAIN AND SNOW|SNOW AND RAIN/, 'WINTRY MIX'],
  [/SNOW|FLURRIES/, 'SNOW'],
  [/DRIZZLE/, 'DRIZZLE'],
  [/HEAVY RAIN/, 'HEAVY RAIN'],
  [/LIGHT RAIN/, 'LIGHT RAIN'],
  [/SHOWERS/, 'SHOWERS'],
  [/RAIN/, 'RAIN'],
  [/FOG|MIST/, 'FOG'],
  [/HAZE|SMOKE/, 'HAZY'],
  [/MOSTLY CLOUDY|CONSIDERABLE CLOUD|OVERCAST/, 'CLOUDY'],
  [/PARTLY CLOUDY|FEW CLOUDS|SCATTERED CLOUDS/, 'PART CLOUDY'],
  [/PARTLY SUNNY/, 'PART SUNNY'],
  [/MOSTLY SUNNY/, 'MOSTLY SUN'],
  [/MOSTLY CLEAR/, 'CLEAR'],
  [/CLOUDY|CLOUDS/, 'CLOUDY'],
  [/SUNNY/, 'SUNNY'],
  [/CLEAR|FAIR/, 'CLEAR'],
  [/WINDY|BREEZY/, 'WINDY'],
]

/** Every word skyLabel can produce from the table (for fit tests). */
export const SKY_LABELS: readonly string[] = [...new Set(SKY_WORDS.map(([, w]) => w))]

/** Words that take the "?" for chance / isolated / scattered (weather that may or may not happen). */
export const CHANCE_LABELS: ReadonlySet<string> = new Set([
  'T-STORMS', 'BLIZZARD', 'WINTRY MIX', 'SNOW', 'DRIZZLE', 'HEAVY RAIN', 'LIGHT RAIN', 'SHOWERS', 'RAIN', 'FOG',
])

/**
 * NWS shortForecast / textDescription → a pill-sized uppercase word: "Sunny" → "SUNNY", "Mostly Cloudy" →
 * "CLOUDY", "Chance Light Rain then Patchy Fog" → "LIGHT RAIN?" (a "?" marks chance / isolated / scattered).
 * Only the first clause counts ("X then Y" describes later hours).
 */
export function skyLabel(text: string | null | undefined): string | null {
  if (!text?.trim()) return null
  const first = text.toUpperCase().split(/\s+THEN\s+/)[0].replace(/\s+/g, ' ').trim()
  const maybe = /CHANCE|ISOLATED|SCATTERED/.test(first) ? '?' : ''
  const bare = first.replace(/\b(SLIGHT CHANCE|CHANCE|LIKELY|ISOLATED|SCATTERED|PATCHY|AREAS OF)\b/g, ' ').replace(/\s+/g, ' ').trim()
  const word = SKY_WORDS.find(([re]) => re.test(first))?.[1] ?? (bare.length <= SKY_MAX ? bare : truncateChars(bare, SKY_MAX))
  if (!word) return null
  return CHANCE_LABELS.has(word) ? `${word}${maybe}` : word
}

/** Stat cell sub lines are Data/XS (monospace, 8.4 px) in a 187 px cell with 20 px padding: 19 characters. */
export const STAT_SUB_MAX = 19

/** "+ BOOTS + GLOVES + HOOD" (23) → "+ BOOTS GLOVES HOOD" (19); then truncated if still too long. */
export function fitStatSub(text: string, max = STAT_SUB_MAX): string {
  if ([...text].length <= max) return text
  const compact = text.replace(/\s\+\s/g, ' ')
  return truncateChars(compact, max)
}

/**
 * Footer row geometry (FooterPanel): a 1536 px space-between row holding "SRC" + sources, the button legend (up to
 * 260 px with plates) and "UPDATED" + status. Data/XS is monospace at 8.4 px, so the sources line gets whatever the
 * status line leaves, in characters.
 */
const FOOTER = { row: 1536, legend: 260, srcLabel: 38, updatedLabel: 86, labelGap: 10, minGap: 12, mono: 8.4 } as const

/** The status line FooterPanel prints after UPDATED. */
export function footerStatusText(updated: string, next: string): string {
  return `${updated} · NEXT ${next} · INKY IMPRESSION 13.3 · SPECTRA 6`
}

/** Characters of sources that fit beside the legend and the status line. */
export function footerSourcesMax(updated: string, next: string): number {
  const status = FOOTER.updatedLabel + FOOTER.labelGap + FOOTER.mono * [...footerStatusText(updated, next)].length
  const free = FOOTER.row - FOOTER.legend - status - FOOTER.srcLabel - FOOTER.labelGap - 2 * FOOTER.minGap
  return Math.max(0, Math.floor(free / FOOTER.mono))
}

/** The first variant (longest first) that fits `max` characters; the last one is truncated if none does. */
export function firstThatFits(variants: readonly string[], max: number): string {
  for (const v of variants) if ([...v].length <= max) return v
  return truncateChars(variants[variants.length - 1] ?? '', max)
}
