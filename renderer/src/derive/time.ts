// Time helpers for the render payload. Everything is DST-safe: wall-clock parts come from
// Intl.DateTimeFormat with an IANA zone (default America/New_York), never from a fixed UTC offset.

export const TZ = 'America/New_York'

/** A Date, an epoch-ms number, or an ISO 8601 string with an offset or Z. */
export type Instant = Date | number | string

export function toDate(t: Instant): Date {
  const d = t instanceof Date ? t : new Date(t)
  if (Number.isNaN(d.getTime())) throw new RangeError(`invalid instant: ${String(t)}`)
  return d
}

export interface ZonedParts {
  year: number
  month: number // 1-12
  day: number
  hour: number // 0-23
  minute: number
  second: number
  /** 0 = Sunday */
  weekday: number
  /** minutes east of UTC, e.g. -300 for EST, -240 for EDT */
  offsetMinutes: number
  /** "EST" / "EDT" */
  zoneAbbr: string
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
const fmtCache = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
      timeZoneName: 'short',
    })
    fmtCache.set(tz, f)
  }
  return f
}

export function zonedParts(t: Instant, tz: string = TZ): ZonedParts {
  const d = toDate(t)
  const p: Record<string, string> = {}
  for (const part of formatter(tz).formatToParts(d)) p[part.type] = part.value
  const year = Number(p.year)
  const month = Number(p.month)
  const day = Number(p.day)
  const hour = Number(p.hour) % 24
  const minute = Number(p.minute)
  const second = Number(p.second)
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second)
  const offsetMinutes = Math.round((wallAsUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000)
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: WEEKDAYS[p.weekday] ?? 0,
    offsetMinutes,
    zoneAbbr: p.timeZoneName ?? '',
  }
}

export function tzOffsetMinutes(t: Instant, tz: string = TZ): number {
  return zonedParts(t, tz).offsetMinutes
}

/**
 * The instant at which the wall clock in `tz` reads the given time.
 * - Ambiguous times (the repeated hour when DST ends) resolve to the earlier instant unless prefer = 'later'.
 * - Times that don't exist (the skipped hour when DST starts) shift forward by the gap, e.g. 02:30 → 03:30 EDT.
 */
export function zonedToInstant(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  tz: string = TZ,
  prefer: 'earlier' | 'later' = 'earlier',
): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const offsets = [...new Set([tzOffsetMinutes(wall - 86_400_000, tz), tzOffsetMinutes(wall + 86_400_000, tz)])]
  const matches: number[] = []
  for (const off of offsets) {
    const t = wall - off * 60_000
    const p = zonedParts(t, tz)
    if (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) === wall) matches.push(t)
  }
  matches.sort((a, b) => a - b)
  if (matches.length) return new Date(prefer === 'later' ? matches[matches.length - 1] : matches[0])
  // In a gap: use the offset in force before the transition, which lands after the gap.
  return new Date(wall - tzOffsetMinutes(wall - 86_400_000, tz) * 60_000)
}

const pad = (n: number, w = 2) => String(Math.trunc(Math.abs(n))).padStart(w, '0')

/** "2026-12-11T16:30:00-05:00" */
export function toIsoLocal(t: Instant, tz: string = TZ): string {
  const p = zonedParts(t, tz)
  const sign = p.offsetMinutes < 0 ? '-' : '+'
  const off = Math.abs(p.offsetMinutes)
  return (
    `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}` +
    `${sign}${pad(Math.floor(off / 60))}:${pad(off % 60)}`
  )
}

/** Local calendar date "YYYY-MM-DD". */
export function localDate(t: Instant, tz: string = TZ): string {
  const p = zonedParts(t, tz)
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`
}

function splitYmd(ymd: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) throw new RangeError(`not a YYYY-MM-DD date: ${ymd}`)
  return [+m[1], +m[2], +m[3]]
}

/** Calendar arithmetic on "YYYY-MM-DD" (no time zone involved). */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = splitYmd(ymd)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

/** Whole calendar days from ymd a to ymd b. */
export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = splitYmd(a)
  const [y2, m2, d2] = splitYmd(b)
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)
}

/** The instant of local midnight starting the given calendar day (or the day containing an instant). */
export function startOfLocalDay(day: string | Date | number, tz: string = TZ): Date {
  const ymd = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : localDate(day, tz)
  const [y, m, d] = splitYmd(ymd)
  return zonedToInstant(y, m, d, 0, 0, 0, tz)
}

/**
 * Wall-clock hours of `t` measured from local midnight of `day` (default: t's own day): 19:49 → 19.8167.
 * This is the tide chart's x axis, so on DST days it follows the clock face, not elapsed time.
 * Times on later days count past 24, earlier days go negative.
 */
export function localHourOfDay(t: Instant, day?: string, tz: string = TZ): number {
  const p = zonedParts(t, tz)
  const own = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`
  const dayShift = day ? daysBetween(day, own) : 0
  return dayShift * 24 + p.hour + p.minute / 60 + p.second / 3600
}

// ---------- display formatting (all uppercase, matching the payload's display-ready strings) ----------

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

function h12(hour: number): number {
  return hour % 12 === 0 ? 12 : hour % 12
}

/**
 * Compact clock: "7:49P", "6:36A". With compact = true a time on the hour drops ":00" ("7A", "2P"),
 * as the tide chart labels and window labels do. Seconds are truncated, not rounded.
 */
export function formatClock(t: Instant, opts: { compact?: boolean; tz?: string } = {}): string {
  const p = zonedParts(t, opts.tz ?? TZ)
  const suffix = p.hour < 12 ? 'A' : 'P'
  if (opts.compact && p.minute === 0) return `${h12(p.hour)}${suffix}`
  return `${h12(p.hour)}:${pad(p.minute)}${suffix}`
}

/** "4:45" (no AM/PM), as header.next_refresh uses. */
export function formatClockBare(t: Instant, tz: string = TZ): string {
  const p = zonedParts(t, tz)
  return `${h12(p.hour)}:${pad(p.minute)}`
}

/** "4:30 PM", as now.as_of uses. */
export function formatClockAmPm(t: Instant, tz: string = TZ): string {
  const p = zonedParts(t, tz)
  return `${h12(p.hour)}:${pad(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'}`
}

/** "4:30 PM EST" / "4:30 PM EDT", as header.time_label uses. */
export function formatTimeLabel(t: Instant, tz: string = TZ): string {
  const p = zonedParts(t, tz)
  return `${formatClockAmPm(t, tz)} ${p.zoneAbbr}`
}

/** "FRI 11 DEC 2026", as header.date_label uses. */
export function formatDateLabel(t: Instant, tz: string = TZ): string {
  const p = zonedParts(t, tz)
  return `${DOW[p.weekday]} ${p.day} ${MON[p.month - 1]} ${p.year}`
}

/** "FRI" */
export function formatDow(t: Instant, tz: string = TZ): string {
  return DOW[zonedParts(t, tz).weekday]
}

/** Day-of-week for a "YYYY-MM-DD" calendar date ("FRI"). */
export function dowOfYmd(ymd: string): string {
  const [y, m, d] = splitYmd(ymd)
  return DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
}

/** "DEC 12" for a "YYYY-MM-DD" calendar date. */
export function monthDayOfYmd(ymd: string): string {
  const [, m, d] = splitYmd(ymd)
  return `${MON[m - 1]} ${d}`
}
