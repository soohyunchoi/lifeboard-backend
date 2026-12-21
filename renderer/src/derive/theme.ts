// Background theme selection (HANDOFF section 4 theme table). One background per render; never animated.

import type { Call, Inky133SurfDashboardRenderPayloadV1 } from '../contract/payload'
import { toDate, type Instant } from './time'
import type { WindRelation } from './wind'

export type Theme = Inky133SurfDashboardRenderPayloadV1['theme']
export type Background = Theme['background']

export interface ThemeOptions {
  /** the default background: plain paper ("none", as the golden image) or "swell-lines" */
  defaultBackground?: 'none' | 'swell-lines'
  /** sunset → last light */
  duskBackground?: 'sun-rays' | 'outrun'
  /** after last light: the midnight art, or the ink-swapped night mode over paper */
  night?: 'midnight' | 'ink-swap'
}

export interface ThemeInputs {
  now: Instant
  /** today's civil twilight start / sunset / civil twilight end */
  firstLight: Instant
  sunset: Instant
  lastLight: Instant
  call?: Call | null
  windRelation?: WindRelation | null
  windMph?: number | null
  visibilityMi?: number | null
  options?: ThemeOptions
}

export const DAWN_MINUTES = 90

/**
 * Precedence, first match wins:
 *   1. night: before first light or after last light → midnight (or night mode)
 *   2. DON'T BOTHER with onshore wind ≥ 20 mph → noreaster
 *   3. visibility < 2 mi → marine-layer
 *   4. first light to +90 min → dithered-dawn
 *   5. sunset to last light → sun-rays (or outrun)
 *   6. default → none (or swell-lines)
 * Weather beats dawn/dusk because it says more about the session; night beats weather because the art would not
 * read as daytime anyway.
 */
export function selectTheme(input: ThemeInputs): Theme {
  const o = input.options ?? {}
  const now = toDate(input.now).getTime()
  const firstLight = toDate(input.firstLight).getTime()
  const sunset = toDate(input.sunset).getTime()
  const lastLight = toDate(input.lastLight).getTime()

  if (now < firstLight || now >= lastLight) {
    return o.night === 'ink-swap' ? { background: 'none', mode: 'night' } : { background: 'midnight', mode: 'day' }
  }
  const day = (background: Background): Theme => ({ background, mode: 'day' })
  if (input.call === "DON'T BOTHER" && input.windRelation === 'onshore' && (input.windMph ?? 0) >= 20) {
    return day('noreaster')
  }
  if (typeof input.visibilityMi === 'number' && input.visibilityMi < 2) return day('marine-layer')
  if (now < firstLight + DAWN_MINUTES * 60_000) return day('dithered-dawn')
  if (now >= sunset) return day(o.duskBackground ?? 'sun-rays')
  return day(o.defaultBackground ?? 'none')
}
