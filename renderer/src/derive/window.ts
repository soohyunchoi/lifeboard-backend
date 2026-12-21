// Best-window label (HANDOFF section 4): the window itself is chosen upstream; this formats it for the State Tile,
// e.g. "NOW–4:58P" or "6A–1P", at most 12 characters.

import { formatClock, toDate, TZ, type Instant } from './time'

export const LABEL_MAX = 12
const HOUR = 3_600_000
/** a block starting within this long after now reads "NOW" */
const NOW_SLACK = 5 * 60_000

function nearestHour(t: number): number {
  return Math.round(t / HOUR) * HOUR
}

/**
 * Best-window label, at most LABEL_MAX characters: "NOW–4:58P", "6A–1P", "10:30A–12P". A window starting within five
 * minutes of `now` reads NOW; times that make the label too long are rounded to the hour, end first.
 */
export function windowLabel(start: Instant, end: Instant, now: Instant, tz: string = TZ): string {
  return makeLabel(toDate(start).getTime(), toDate(end).getTime(), toDate(now).getTime(), tz)
}

function makeLabel(start: number, end: number, now: number, tz: string): string {
  const clock = (t: number) => formatClock(t, { compact: true, tz })
  const s = start <= now + NOW_SLACK ? 'NOW' : clock(start)
  const sHour = s === 'NOW' ? s : clock(nearestHour(start))
  const e = clock(end)
  const eHour = clock(nearestHour(end))
  // e.g. "10:30A–12:45P" is 13 chars: round the end to the hour, then the start, until it fits.
  for (const label of [`${s}–${e}`, `${s}–${eHour}`, `${sHour}–${e}`, `${sHour}–${eHour}`]) {
    if (label.length <= LABEL_MAX) return label
  }
  return `${sHour}–${eHour}`.slice(0, LABEL_MAX)
}

