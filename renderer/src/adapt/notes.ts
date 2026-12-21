// Short generated texts: the State Tile's call note (≤ 28 chars) and the Conditions panel's buoy check line.

import type { Call } from '../contract/payload'
import { compass16, formatClock, toDate, TZ, type Instant, type WindRelation } from '../derive'
import { ft1, truncateChars } from './format'

export const CALL_NOTE_MAX = 28

export interface CallNoteInput {
  call: Call
  now: Instant
  /** today's civil twilight */
  firstLight?: Instant | null
  lastLight?: Instant | null
  /** the best window chosen for the tile, if any */
  window?: { start: Instant; end: Instant } | null
  surfHiFt: number
  windMph: number
  windRelation: WindRelation
  /** zone for clock times in the note (default America/New_York) */
  tz?: string
}

const HOUR = 3_600_000

/**
 * Rule-based call note in the dashboard's voice ("QUICK ONE BEFORE DARK"). First match wins:
 *   dark → wait for first light; a surfable window that runs out at last light within 90 min → quick one;
 *   a surfable window starting 1 h+ from now → "BETTER AT 2P"; then one line per call, refined by size and wind.
 */
export function callNote(i: CallNoteInput): string {
  const now = toDate(i.now).getTime()
  const first = i.firstLight ? toDate(i.firstLight).getTime() : null
  const last = i.lastLight ? toDate(i.lastLight).getTime() : null
  const surfable = i.call !== "DON'T BOTHER"

  if (first !== null && last !== null && (now < first || now >= last)) {
    return now < first ? 'WAIT FOR FIRST LIGHT' : 'DARK — CHECK BACK AT DAWN'
  }
  if (surfable && i.window && last !== null) {
    const start = toDate(i.window.start).getTime()
    const end = toDate(i.window.end).getTime()
    if (start <= now + 15 * 60_000 && end >= last && last - now <= 1.5 * HOUR) return 'QUICK ONE BEFORE DARK'
    if (start - now >= HOUR) return `BETTER AT ${formatClock(start, { compact: true, tz: i.tz ?? TZ })}`
  }
  const offshore = i.windRelation === 'offshore'
  const onshore = i.windRelation === 'onshore'
  switch (i.call) {
    case "DON'T BOTHER":
      if (i.surfHiFt < 1) return 'FLAT — GO FOR A RUN'
      if (i.windMph >= 25) return 'WAY TOO WINDY'
      if (onshore && i.windMph >= 12) return 'BLOWN OUT ONSHORE'
      if (i.surfHiFt < 2) return 'TOO SMALL TO BOTHER'
      return 'NOT WORTH THE WETSUIT'
    case 'WORTH A LOOK':
      if (offshore) return 'SMALL BUT CLEAN'
      if (i.surfHiFt < 2) return 'LONGBOARD WEATHER'
      return 'CHECK THE CAM FIRST'
    case 'GO SURF':
      return offshore ? 'CLEAN — PADDLE OUT' : 'GET IN THE WATER'
    case 'FIRING':
      return 'DROP EVERYTHING'
    case 'ALL-TIME':
      return 'CALL IN SICK'
  }
}

export interface BuoyCheckInput {
  station: string
  waveHeightFt?: { value: number; time: Instant } | null
  dominantPeriodS?: { value: number } | null
  meanWaveFromDeg?: { value: number } | null
  /** model significant wave height at the buoy time (Open-Meteo), for the model-vs-buoy comment */
  modelWaveFt?: number | null
  /** fallback comment, e.g. NYC Surf Co's own "Buoy check" line */
  fallbackComment?: string | null
  /** characters that fit after the BUOY CHECK label (Data/XS is monospace: 581 px / 8.4 px) */
  maxChars?: number
  /** zone for the reading's clock time (default America/New_York) */
  tz?: string
}

export const BUOY_CHECK_MAX = 69

/**
 * "44065 · 1.6FT 10s SE 126° · 4:10P — model ~0.5ft low; trust the buoy." (the sample's wording, exactly 69
 * characters). Longer readings drop the advice ("model ~1.3ft low."), then the comment, so the line never needs
 * the panel's ellipsis.
 */
export function buoyCheck(i: BuoyCheckInput): string {
  const wv = i.waveHeightFt
  if (!wv) return truncateChars(`${i.station} · NO RECENT DATA${i.fallbackComment ? ` — ${i.fallbackComment}` : ''}`, i.maxChars ?? BUOY_CHECK_MAX)
  const parts = [`${ft1(wv.value)}FT`]
  if (i.dominantPeriodS) parts.push(`${Math.round(i.dominantPeriodS.value)}s`)
  if (i.meanWaveFromDeg) {
    const d = Math.round(i.meanWaveFromDeg.value) % 360
    parts.push(`${compass16(d)} ${d}°`)
  }
  const head = `${i.station} · ${parts.join(' ')} · ${formatClock(wv.time, { tz: i.tz ?? TZ })}`
  const max = i.maxChars ?? BUOY_CHECK_MAX
  const fits = (s: string) => [...s].length <= max
  const options: string[] = []
  if (typeof i.modelWaveFt === 'number' && Number.isFinite(i.modelWaveFt)) {
    const diff = i.modelWaveFt - wv.value
    if (Math.abs(diff) < 0.3) options.push('model agrees with the buoy.', 'model agrees.')
    else {
      const gap = `model ~${ft1(Math.abs(diff))}ft ${diff < 0 ? 'low' : 'high'}`
      options.push(`${gap}; trust the buoy.`, `${gap}.`)
    }
  }
  for (const c of options) if (fits(`${head} — ${c}`)) return `${head} — ${c}`
  // a long fallback (NYC Surf Co's line) is cut with an ellipsis rather than dropped
  if (!options.length && i.fallbackComment) return truncateChars(`${head} — ${i.fallbackComment}`, max)
  return head
}
