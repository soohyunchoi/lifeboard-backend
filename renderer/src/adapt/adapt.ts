// adapt(): Lifeboard widget payloads → the dashboard's RenderPayload (contract/render-payload.schema.json).
//
// The surf widget (Python) publishes structured data: UTC instants, numbers, nulls for unknowns. The dashboard
// template draws display-ready strings ("7:49P", "1-2+FT", "14MPH NNW"). This module is the formatting step between
// them, written to produce exactly what the surf-dashboard PayloadBuilder produced from the same readings, with the
// same helpers (derive/ and adapt/format.ts, adapt/notes.ts).
//
// Frame stability. The display refreshes a full e-ink frame whenever the image changes, so every clock-derived string
// comes from the surf payload's generated_at rather than the render clock: header time and next refresh, the footer,
// the tide chart's "now" marker, the best-window label. The render clock decides only things that change a few times
// a day: day/night theme, the overnight dawn view, a best window that has closed, the STALE chip, and which todos
// are due today.
//
// One payload covers one spot (FrameInput.spot, default the surf payload's first): its name, conditions, map pin,
// best window and week ahead. Tide, sun, air and the buoy are shared by every spot.
//
// Overnight (from sunset until the next first light) the Conditions panel shows the spot's dawn forecast
// instead of current conditions: that is the session worth planning for. The map follows it, so the arrows match
// the numbers beside them.
//
// Unknown readings (null in the widget payload) become NaN in the render payload; the template draws them as a
// dash. Without a surf payload at all the frame still renders, as a clearly marked NO DATA dashboard.

import type { Call, Compass, Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../contract/payload'
import { DEFAULT_SPOT_ID, type SpotId } from '../contract/variants'
import {
  addDays,
  compass16,
  descriptor as sizeDescriptor,
  dowOfYmd,
  extremesOnDay,
  formatClock,
  formatClockAmPm,
  formatClockBare,
  formatDateLabel,
  formatDow,
  formatSurfRange,
  formatTimeLabel,
  localDate,
  monthDayOfYmd,
  nextExtremes,
  refractionProfile,
  roundTo,
  selectTheme,
  startOfLocalDay,
  tideAt,
  tideCurve24,
  tideHour,
  tidePointsFromExtremes,
  tideTrend,
  toIsoLocal,
  windowLabel,
  windRelation,
  type TideExtreme,
  type TidePoint,
  type WindRelation,
} from '../derive'
import {
  firstThatFits,
  fitStatSub,
  footerSourcesMax,
  mapSwellLabel,
  mapWindLabel,
  payloadDeg,
  skyLabel,
  tideExtremeLabel,
  tideNextDetail,
  truncateChars,
  windCellLabel,
} from './format'
import { buoyCheck, callNote, CALL_NOTE_MAX } from './notes'
import type {
  CallLabel,
  ConditionsData,
  DawnData,
  DayData,
  HalfDayData,
  SourceStatus,
  SpotData,
  SurfData,
  SurfRangeData,
  SwellData,
  TodosData,
  WidgetPayload,
  WindData,
  WindowData,
} from './widgets'

export interface FrameInput {
  /** the surf widget's envelope (widgets/surf.json), or null when there is none yet */
  surf: WidgetPayload | null
  /** the todos widget's envelope, already redacted for the frame's audience by the caller */
  todos: WidgetPayload | null
  /** the render clock */
  now: Date
  /** IANA zone the frame is drawn in, e.g. America/New_York */
  timeZone: string
  /**
   * The spot to draw. Default: the surf payload's first spot. A spot the payload doesn't cover draws as that spot's
   * NO DATA frame.
   */
  spot?: SpotId
}

/** How often the surf widget runs; the header's NEXT chip and the footer's NEXT time count from generated_at. */
export const SURF_REFRESH_MS = 3_600_000

/** Surf data older than this turns the header chip from LIVE to STALE. */
export const STALE_AFTER_MS = 2 * 3_600_000

/** A buoy reading older than this (before generated_at) is reported as no recent data. */
export const BUOY_MAX_AGE_MS = 6 * 3_600_000

/** Header and best-window texts for the NO DATA frame and for missing sections. */
export const NO_DATA = 'NO DATA'

const DASH = '—'

/**
 * Identity of the spots the map knows, for surf payloads that predate spot.lat / lon / shore_normal_deg. Positions
 * are the Rockaway Boardwalk points the map's pins are drawn at.
 */
const KNOWN_SPOTS: Readonly<Record<SpotId, { name: string; short: string; lat: number; lon: number; normal: number }>> = {
  b90: { name: 'ROCKAWAY 90TH', short: 'B90', lat: 40.5842, lon: -73.8122, normal: 164 },
  b67: { name: 'ROCKAWAY 67TH', short: 'B67', lat: 40.5873, lon: -73.7955, normal: 166 },
}

/** Week Ahead cell budgets (the widest real labels are "10-15FT+" and "42MPH SSE"). */
const WEEK_SURF_MAX = 10
const WEEK_WIND_MAX = 12

/** A half-day no source covers; the same placeholder the surf dashboard uses. */
const UNKNOWN_HALF: RenderPayload['week'][number]['am'] = { surf: 'N/A', wind: '', call: "DON'T BOTHER" }

/** Shown when no call is known; the tile needs one of the five, and the note says why. */
const FALLBACK_CALL: Call = "DON'T BOTHER"

const CALLS: ReadonlySet<string> = new Set<Call>(["DON'T BOTHER", 'WORTH A LOOK', 'GO SURF', 'FIRING', 'ALL-TIME'])

const TODO_TITLE_MAX = 34
const TODOS_LISTED = 4

type Now = RenderPayload['now']
type PayloadSwell = Now['swells'][number]

// ---------- untrusted JSON accessors ----------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const obj = <T extends object>(v: unknown): Partial<T> => (isObj(v) ? (v as Partial<T>) : {})
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v.filter(isObj) as T[]) : [])
/** A finite number, else null (a stray boolean is not a number). */
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const call = (v: unknown): Call | null => (typeof v === 'string' && CALLS.has(v) ? (v as Call) : null)
/** NaN marks a reading the template draws as a dash. */
const orNaN = (v: number | null): number => v ?? Number.NaN

function instant(v: unknown): Date | null {
  const s = text(v)
  if (!s) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

/** "YYYY-MM-DD", else null. */
function ymd(v: unknown): string | null {
  const s = text(v)
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}

function isSpotId(v: unknown): v is SpotId {
  return typeof v === 'string' && v in KNOWN_SPOTS
}

function surfRange(v: unknown): { lo: number; hi: number; plus: boolean } | null {
  const r = obj<SurfRangeData>(v)
  const lo = num(r.min_ft)
  const hi = num(r.max_ft)
  if (lo === null && hi === null) return null
  const a = lo ?? hi!
  const b = hi ?? lo!
  return { lo: Math.min(a, b), hi: Math.max(a, b), plus: r.plus === true }
}

interface Wind {
  mph: number
  gustMph: number | null
  fromDeg: number
  relation: WindRelation
}

/** The widget's five-way relation folds into the design's three (the cross-shore thirds are all cross-shore). */
function wind(v: unknown, shoreNormalDeg: number): Wind | null {
  const w = obj<WindData>(v)
  const mph = num(w.mph)
  const from = num(w.from_deg)
  if (mph === null || from === null) return null
  const rel = text(w.relation)
  const relation: WindRelation =
    rel === 'offshore' || rel === 'onshore' ? rel : rel?.startsWith('cross') ? 'cross-shore' : windRelation(from, shoreNormalDeg)
  return { mph, gustMph: num(w.gust_mph), fromDeg: from, relation }
}

function swell(v: unknown): SwellData | null {
  const s = obj<SwellData>(v)
  const h = num(s.height_ft)
  const p = num(s.period_s)
  const d = num(s.from_deg)
  if (h === null || p === null || d === null) return null
  const role = s.role === 'SECONDARY' || s.role === 'WIND WAVE' ? s.role : 'PRIMARY'
  return { role, height_ft: h, period_s: p, from_deg: d }
}

function toPayloadSwell(s: SwellData): PayloadSwell {
  return {
    role: s.role,
    ht_ft: roundTo(s.height_ft, 1),
    period_s: Math.round(s.period_s),
    dir_deg: payloadDeg(s.from_deg),
    compass: compass16(s.from_deg),
  }
}

// ---------- adapt ----------

/** Build the dashboard's render payload from the widget payloads. Pure: the same input gives the same payload. */
export function adapt(input: FrameInput): RenderPayload {
  const todos = adaptTodos(input.todos, input.now, input.timeZone)
  const surf = surfDocument(input.surf)
  const spot = surf && pickSpot(surf.data, input.spot)
  return surf && spot
    ? new SurfAdapter(surf.data, spot, surf.generatedAt, input, todos).payload()
    : noDataPayload(input, todos)
}

/** The requested spot's data (by id), or without a request the payload's first spot; null if it isn't there. */
function pickSpot(data: SurfData, id: SpotId | undefined): SpotData | null {
  const spots = list<SpotData>(data.spots)
  if (id === undefined) return spots[0] ?? null
  return spots.find((s) => s.id === id) ?? null
}

function surfDocument(envelope: WidgetPayload | null): { data: SurfData; generatedAt: Date } | null {
  if (!envelope || envelope.widget !== 'surf') return null
  const generatedAt = instant(envelope.generated_at)
  const data = obj<SurfData>(envelope.data) as SurfData
  if (!generatedAt || !list<SpotData>(data.spots).length) return null
  return { data, generatedAt }
}

/** The section the Conditions panel shows: current conditions, or overnight, the dawn forecast. */
interface Shown {
  dawn: DawnData | null
  surf: { lo: number; hi: number; plus: boolean } | null
  descriptor: string | null
  call: Call | null
  swells: SwellData[]
  wind: Wind | null
  stale: boolean
}

class SurfAdapter {
  private readonly tz: string
  private readonly spot: SpotData
  private readonly cond: Partial<ConditionsData>
  private readonly normal: number
  private readonly spotId: SpotId | undefined
  /** the widget's local "today", which the Week Ahead starts from */
  private readonly today: string
  /** the dawn whose forecast the Conditions panel shows, or null for current conditions */
  private readonly dawn: DawnData | null
  /** the instant the tide chart marks as "now": generated_at, or overnight the dawn */
  private readonly chartAt: Date
  /** the local day the tide chart covers */
  private readonly chartDay: string
  private readonly extremes: TideExtreme[]
  private readonly tidePoints: TidePoint[]

  constructor(
    private readonly data: SurfData,
    spot: SpotData,
    private readonly gen: Date,
    private readonly input: FrameInput,
    private readonly todos: RenderPayload['todos'],
  ) {
    this.tz = input.timeZone
    this.spot = spot
    this.cond = obj<ConditionsData>(data.conditions)
    this.spotId = isSpotId(this.spot.id) ? this.spot.id : undefined
    this.normal = num(this.spot.shore_normal_deg) ?? KNOWN_SPOTS[this.spotId ?? DEFAULT_SPOT_ID].normal
    this.today = localDate(gen, this.tz)
    this.dawn = this.overnightDawn()
    this.chartAt = (this.dawn && instant(this.dawn.time)) || gen
    this.chartDay = localDate(this.chartAt, this.tz)
    const tide = obj<NonNullable<ConditionsData['tide']>>(this.cond.tide)
    this.extremes = list<Record<string, unknown>>(tide.extremes).flatMap((e) => {
      const t = instant(e.time)
      const ft = num(e.height_ft)
      return t && ft !== null && (e.type === 'HI' || e.type === 'LO') ? [{ type: e.type, time: t, ft }] : []
    })
    const curve = list<Record<string, unknown>>(tide.curve).flatMap((p) => {
      const t = instant(p.time)
      const ft = num(p.height_ft)
      return t && ft !== null ? [{ time: t, ft }] : []
    })
    // without a prediction curve (older widget payloads), approximate one from the highs and lows
    const dayStart = startOfLocalDay(this.chartDay, this.tz)
    this.tidePoints = curve.length
      ? curve
      : tidePointsFromExtremes(this.extremes, dayStart.getTime() - 3_600_000, dayStart.getTime() + 49 * 3_600_000)
  }

  payload(): RenderPayload {
    const shown = this.shown()
    const primary = shown.swells.find((s) => s.role === 'PRIMARY') ?? shown.swells[0] ?? null
    const window = this.window()
    const live = !shown.stale && !this.tideStale() && !this.carried() && this.input.now.getTime() - this.gen.getTime() <= STALE_AFTER_MS
    const next = new Date(this.gen.getTime() + SURF_REFRESH_MS)
    const footer = { sources: '', updated: formatClock(this.gen, { tz: this.tz }), next: formatClock(next, { tz: this.tz }) }
    footer.sources = this.footerSources(footer.updated, footer.next)
    return {
      version: 1,
      generated_at: toIsoLocal(this.gen, this.tz),
      ...(this.data.model === 'euro' || this.data.model === 'us' ? { forecast_model: this.data.model } : {}),
      spot: this.spotBlock(),
      header: {
        date_label: formatDateLabel(this.gen, this.tz),
        time_label: formatTimeLabel(this.gen, this.tz),
        next_refresh: formatClockBare(next, this.tz),
        live,
      },
      now: this.now(shown, window),
      map: this.map(primary, shown.wind),
      tide: this.tide(),
      week: this.week(),
      todos: this.todos,
      theme: this.theme(shown),
      footer,
    }
  }

  private spotBlock(): RenderPayload['spot'] {
    const known = KNOWN_SPOTS[this.spotId ?? DEFAULT_SPOT_ID]
    return {
      ...(this.spotId ? { id: this.spotId } : {}),
      short: truncateChars((text(this.spot.short) ?? known.short).toUpperCase(), 8),
      name: truncateChars((text(this.spot.name) ?? known.name).toUpperCase(), 40),
      subtitle: 'SURF REPORT',
      lat: num(this.spot.lat) ?? known.lat,
      lon: num(this.spot.lon) ?? known.lon,
      shore_normal_deg: this.normal,
    }
  }

  // ---------- conditions ----------

  /**
   * Overnight dawn view: the default spot's dawn forecast when the render clock is between sunset and first light
   * and that dawn is still ahead. The widget's sun times are for its own "today", which after local midnight may be
   * the day just ended (now ≥ sunset) or the day about to start (now < first light); either way it is night. A dawn
   * that is missing or already past (a payload carried over from an earlier night) keeps the normal view, as do
   * missing sun times: current conditions are never wrong, a stale forecast would be.
   */
  private overnightDawn(): DawnData | null {
    const dawn = obj<DawnData>(this.spot.dawn)
    const dawnTime = instant(dawn.time)
    const now = this.input.now.getTime()
    if (!dawnTime || dawnTime.getTime() <= now) return null
    const sun = obj<NonNullable<ConditionsData['sun']>>(this.cond.sun)
    const sunset = instant(sun.sunset)
    const firstLight = instant(sun.first_light)
    if (!sunset || !firstLight) return null
    return now >= sunset.getTime() || now < firstLight.getTime() ? (dawn as DawnData) : null
  }

  private shown(): Shown {
    const dawn = this.dawn
    if (dawn) {
      const s = swell(dawn.swell)
      return {
        dawn,
        surf: surfRange(dawn.surf),
        descriptor: text(dawn.descriptor),
        call: call(dawn.call),
        swells: s ? [{ ...s, role: 'PRIMARY' }] : [],
        wind: wind(dawn.wind, this.normal),
        stale: dawn.stale === true,
      }
    }
    const now = obj<NonNullable<SpotData['now']>>(this.spot.now)
    const swells = list<unknown>(now.swells).flatMap((v) => swell(v) ?? [])
    return {
      dawn: null,
      surf: surfRange(now.surf),
      descriptor: text(now.descriptor),
      call: call(now.call),
      // the design's rows: PRIMARY first, at most three
      swells: [...swells.filter((s) => s.role === 'PRIMARY'), ...swells.filter((s) => s.role !== 'PRIMARY')].slice(0, 3),
      wind: wind(now.wind, this.normal),
      stale: now.stale === true,
    }
  }

  /** Some source failed this run and its data was carried forward from an earlier one. */
  private carried(): boolean {
    return Object.values(obj<Record<string, SourceStatus>>(this.data.sources)).includes('carried')
  }

  private tideStale(): boolean {
    return obj<NonNullable<ConditionsData['tide']>>(this.cond.tide).stale === true
  }

  /**
   * The spot's best window while it is still open (by the render clock: the widget runs hourly, so its latest
   * window may have closed since). A window whose end can't be read is kept.
   */
  private window(): { start: Date; end: Date; note: string | null } | null {
    const w = obj<WindowData>(this.spot.best_window)
    const start = instant(w.start)
    const end = instant(w.end)
    if (!start || !end || end.getTime() <= this.input.now.getTime()) return null
    return { start, end, note: text(w.note) }
  }

  private now(shown: Shown, window: ReturnType<SurfAdapter['window']>): Now {
    const tz = this.tz
    const dawnTime = shown.dawn ? instant(shown.dawn.time) : null
    const at = dawnTime ?? this.gen
    const tide = this.nowTide(shown.dawn, at)
    const sun = obj<NonNullable<ConditionsData['sun']>>(this.cond.sun)
    const c = shown.call ?? FALLBACK_CALL
    const water = num(this.cond.water_f)
    const wetsuit = obj<NonNullable<ConditionsData['wetsuit']>>(this.cond.wetsuit)
    const extras = (Array.isArray(wetsuit.extras) ? wetsuit.extras : []).flatMap((e) => text(e) ?? []).map((e) => `+ ${e.toUpperCase()}`)
    const air = num(this.cond.air_f)
    const w = shown.wind
    const note = shown.call
      ? callNote({
          call: c,
          // the dawn forecast is judged at dawn, so the note speaks to the session rather than to the dark
          now: at,
          firstLight: dawnTime ? null : instant(sun.first_light),
          lastLight: dawnTime ? null : instant(sun.last_light),
          window: window && !dawnTime ? window : null,
          surfHiFt: shown.surf?.hi ?? 0,
          windMph: w?.mph ?? 0,
          windRelation: w?.relation ?? 'cross-shore',
          tz,
        })
      : 'NO SURF CALL'
    return {
      as_of: dawnTime ? `DAWN ${formatClock(dawnTime, { tz })}` : formatClockAmPm(instant(obj<NonNullable<SpotData['now']>>(this.spot.now).as_of) ?? this.gen, tz),
      ...(dawnTime ? { title: 'DAWN FORECAST', as_of_label: `FOR ${formatDowClock(dawnTime, tz)}` } : {}),
      surf_ft: shown.surf ? [shown.surf.lo, shown.surf.hi] : [Number.NaN, Number.NaN],
      descriptor: shown.descriptor?.toUpperCase() ?? (shown.surf ? sizeDescriptor(shown.surf.hi) : NO_DATA),
      swells: shown.swells.map(toPayloadSwell) as Now['swells'],
      wind: w
        ? {
            mph: Math.round(w.mph),
            ...(w.gustMph !== null ? { gust_mph: Math.round(w.gustMph) } : {}),
            dir_deg: payloadDeg(w.fromDeg),
            compass: compass16(w.fromDeg),
            relation: w.relation,
          }
        : { mph: Number.NaN, dir_deg: 0, compass: 'N', relation: 'cross-shore' },
      tide,
      water_f: water === null ? Number.NaN : Math.round(water),
      wetsuit: text(wetsuit.suit)?.toUpperCase() ?? DASH,
      ...(extras.length ? { wetsuit_extra: fitStatSub(extras.join(' ')) } : {}),
      air_f: air === null ? Number.NaN : Math.round(air),
      feels_f: orNaN(num(this.cond.feels_f) ?? air),
      sky: skyLabel(text(this.cond.sky)) ?? 'N/A',
      call: c,
      call_note: truncateChars(note, CALL_NOTE_MAX),
      best_window: window
        ? { label: windowLabel(window.start, window.end, this.gen, tz), note: truncateChars(window.note?.toUpperCase() ?? '', 22) }
        : this.noWindow(),
      buoy_check: this.buoyCheck(),
    }
  }

  /** Best-window block when there is none: the widget publishes none when the best the day offers is DON'T BOTHER. */
  private noWindow(): Now['best_window'] {
    const sun = obj<NonNullable<ConditionsData['sun']>>(this.cond.sun)
    const dawn = instant(obj<DawnData>(this.spot.dawn).time)
    const nextLight = [instant(sun.first_light), dawn].find((t) => t && t.getTime() > this.input.now.getTime())
    return { label: 'NO WINDOW', note: nextLight ? `FIRST LIGHT ${formatClock(nextLight, { tz: this.tz })}` : 'CHECK BACK LATER' }
  }

  /** The TIDE stat cell: the level at `at` (generated_at, or the dawn), its trend, and the next high or low. */
  private nowTide(dawn: DawnData | null, at: Date): Now['tide'] {
    const tide = obj<NonNullable<ConditionsData['tide']>>(this.cond.tide)
    const dawnTide = dawn ? obj<NonNullable<DawnData['tide']>>(dawn.tide) : null
    const ft = dawnTide ? num(dawnTide.height_ft) : (tideAt(this.tidePoints, at) ?? num(tide.height_ft))
    const next = nextExtremes(this.extremes, at, 1)[0]
    const given = dawnTide ? dawnTide.trend : tide.trend
    const trend =
      given === 'rising' || given === 'falling'
        ? given
        : (tideTrend(this.tidePoints, at) ?? (next?.type === 'LO' ? 'falling' : 'rising'))
    return {
      ft: ft === null ? Number.NaN : roundTo(ft, 1),
      trend,
      next: next ? { type: next.type, time: formatClock(next.time, { tz: this.tz }), ft: roundTo(next.ft, 1) } : {},
    }
  }

  /** "44065 · 1.6FT 10s SE 126° · 4:10P", or "44065 · NO RECENT DATA" when the reading is old or missing. */
  private buoyCheck(): string {
    const b = obj<NonNullable<ConditionsData['buoy']>>(this.cond.buoy)
    const station = truncateChars(text(b.station) ?? '44065', 8)
    const at = instant(b.as_of)
    const ft = num(b.height_ft)
    const recent = at !== null && this.gen.getTime() - at.getTime() <= BUOY_MAX_AGE_MS
    const period = num(b.period_s)
    const dir = num(b.from_deg)
    return buoyCheck({
      station,
      waveHeightFt: recent && ft !== null ? { value: ft, time: at } : null,
      dominantPeriodS: period !== null ? { value: period } : null,
      meanWaveFromDeg: dir !== null ? { value: dir } : null,
      modelWaveFt: num(b.model_height_ft),
      tz: this.tz,
    })
  }

  // ---------- map ----------

  private map(primary: SwellData | null, w: Wind | null): RenderPayload['map'] {
    // unknown swell: arrows straight up the shore normal under a dash label; unknown wind: drawn as calm
    const swellFrom = primary?.from_deg ?? this.normal
    return {
      swell_from_deg: payloadDeg(swellFrom),
      wind_from_deg: payloadDeg(w?.fromDeg ?? 0),
      wind_mph: w ? Math.round(w.mph) : 0,
      ...(primary ? { swell_period_s: Math.round(primary.period_s) } : {}),
      swell_label: primary ? mapSwellLabel(primary.height_ft, primary.period_s, primary.from_deg) : DASH,
      wind_label: w ? mapWindLabel(w.mph, w.fromDeg) : DASH,
      ...(primary ? { refraction_profile: refractionProfile(primary.from_deg, primary.period_s, this.normal) } : {}),
    }
  }

  // ---------- tide ----------

  private tide(): RenderPayload['tide'] {
    const tz = this.tz
    const tide = obj<NonNullable<ConditionsData['tide']>>(this.cond.tide)
    const sun = obj<NonNullable<ConditionsData['sun']>>(this.cond.sun)
    const day = this.chartDay
    const at = this.chartAt
    const curve = tideCurve24(this.tidePoints, day, tz)
    const nowFt = tideAt(this.tidePoints, at) ?? (this.dawn ? num(obj<NonNullable<DawnData['tide']>>(this.dawn.tide).height_ft) : num(tide.height_ft))
    const clock = (v: unknown) => {
      const t = instant(v)
      return t ? formatClock(t, { tz }) : DASH
    }
    const station = text(tide.station)
    const name = text(tide.station_name)
    return {
      ...(station ? { station: truncateChars(station, 12) } : {}),
      ...(name ? { station_name: truncateChars(name.toUpperCase(), 24) } : {}),
      // a flat line at the current level when the day isn't covered (no curve and too few extremes)
      curve_ft: (curve ?? new Array<number>(25).fill(roundTo(nowFt ?? 0, 2))) as RenderPayload['tide']['curve_ft'],
      now_hour: Math.min(24, Math.max(0, roundTo(tideHour(at, day, tz), 2))),
      now_ft: roundTo(nowFt ?? 0, 2),
      extremes: extremesOnDay(this.extremes, day, tz).map((e) => ({
        type: e.type,
        hour: roundTo(tideHour(e.time, day, tz), 2),
        ft: roundTo(e.ft, 1),
        label: tideExtremeLabel(e.type, e.ft, e.time, tz),
      })),
      sun: {
        first_light: clock(sun.first_light),
        sunrise: clock(sun.sunrise),
        sunset: clock(sun.sunset),
        last_light: clock(sun.last_light),
      },
      next: nextExtremes(this.extremes, at, 4).map((e) => ({
        type: e.type,
        time: formatClock(e.time, { tz }),
        detail: tideNextDetail(e.ft, e.time, tz),
      })) as RenderPayload['tide']['next'],
    }
  }

  // ---------- week ----------

  /** Seven days from the widget's today; days the forecast doesn't reach are placeholders. */
  private week(): RenderPayload['week'] {
    const byDate = new Map(list<DayData>(this.spot.days).flatMap((d) => (ymd(d.date) ? [[d.date, d] as const] : [])))
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(this.today, i)
      const day = byDate.get(date)
      return {
        dow: dowOfYmd(date),
        date: i === 0 ? 'TODAY' : monthDayOfYmd(date),
        am: this.half(day?.am),
        pm: this.half(day?.pm),
      }
    }) as RenderPayload['week']
  }

  private half(v: HalfDayData | null | undefined): RenderPayload['week'][number]['am'] {
    const h = obj<HalfDayData>(v)
    const r = surfRange(h.surf)
    const c = call(h.call)
    if (!r || !c) return { ...UNKNOWN_HALF }
    const w = wind(h.wind, this.normal)
    return {
      surf: truncateChars(formatSurfRange([r.lo, r.hi], { plus: r.plus }), WEEK_SURF_MAX),
      wind: w ? truncateChars(windCellLabel(w.mph, w.fromDeg), WEEK_WIND_MAX) : '',
      call: c,
    }
  }

  // ---------- theme and footer ----------

  /** The design's automatic theme for the render clock: night art, dawn, dusk or weather backgrounds, else paper. */
  private theme(shown: Shown): RenderPayload['theme'] {
    const sun = obj<NonNullable<ConditionsData['sun']>>(this.cond.sun)
    const firstLight = instant(sun.first_light)
    const sunset = instant(sun.sunset)
    const lastLight = instant(sun.last_light)
    if (!firstLight || !sunset || !lastLight) return { background: 'none', mode: 'day' }
    return selectTheme({
      now: this.input.now,
      firstLight,
      sunset,
      lastLight,
      call: shown.call,
      windRelation: shown.wind?.relation ?? null,
      windMph: shown.wind?.mph ?? null,
      visibilityMi: num(this.cond.visibility_mi),
    })
  }

  /** "NDBC 44065 · NWS KJFK · NOAA CO-OPS 8516881 · OPEN-METEO · NYC SURF CO · © OSM", shortened to fit. */
  private footerSources(updated: string, next: string): string {
    const status = obj<Record<string, SourceStatus>>(this.data.sources)
    // a source counts when this run's data came from it, live or carried forward
    const used = (name: string) =>
      [name, `${name}-${this.spot.id}`].some((k) => status[k] === 'live' || status[k] === 'carried')
    const id = (v: unknown, fallback: string) => truncateChars(text(v) ?? fallback, 8)
    const parts: Array<[string, string]> = []
    if (used('ndbc')) parts.push([`NDBC ${id(obj<NonNullable<ConditionsData['buoy']>>(this.cond.buoy).station, '44065')}`, 'NDBC'])
    if (used('nws-obs')) parts.push(['NWS KJFK', 'NWS'])
    else if (used('nws-hourly')) parts.push(['NWS OKX', 'NWS'])
    if (used('coops')) parts.push([`NOAA CO-OPS ${id(obj<NonNullable<ConditionsData['tide']>>(this.cond.tide).station, '8516881')}`, 'CO-OPS'])
    if (used('open-meteo')) parts.push(['OPEN-METEO', 'OPEN-METEO'])
    if (used('nycsurfco')) parts.push(['NYC SURF CO', 'NYC SURF CO'])
    if (used('surfline')) parts.push(['SURFLINE', 'SURFLINE'])
    parts.push(['© OSM', '© OSM'])
    const join = (xs: string[]) => xs.join(' · ')
    const full = join(parts.map(([f]) => f))
    return firstThatFits([full, full.replace('NOAA CO-OPS', 'CO-OPS'), join(parts.map(([, s]) => s))], footerSourcesMax(updated, next))
  }
}

/** "SAT 6:47A" */
function formatDowClock(t: Date, tz: string): string {
  return `${formatDow(t, tz)} ${formatClock(t, { tz })}`
}

// ---------- todos ----------

/**
 * The todos widget's items as the design's Today list. Items due today get the DUE TODAY pill; overdue and later
 * ones say so in the meta line. The public audience's redacted `{ count }` lists nothing and reports the count
 * only, so no title can reach the public frame. No payload, or no open items, shows the panel's empty slot.
 */
export function adaptTodos(envelope: WidgetPayload | null, now: Date, timeZone: string): RenderPayload['todos'] {
  const empty: RenderPayload['todos'] = { today: [], evening: [] }
  if (!envelope || envelope.widget !== 'todos') return empty
  const data = obj<TodosData>(envelope.data)
  if (!Array.isArray(data.items)) {
    const count = num(data.count)
    const n = count !== null && count > 0 ? Math.floor(count) : 0
    return n ? { ...empty, more: n, open: n } : empty
  }
  const today = localDate(now, timeZone)
  const items = list<Record<string, unknown>>(data.items).flatMap((item) => {
    const title = text(item.title)
    if (!title) return []
    const due = ymd(item.due)
    return [
      {
        title: truncateChars(title.replace(/\s+/g, ' '), TODO_TITLE_MAX),
        area: !due || due === today ? '' : due < today ? `OVERDUE · ${monthDayOfYmd(due)}` : `DUE ${monthDayOfYmd(due)}`,
        done: false,
        due_today: due === today,
      },
    ]
  })
  const listed = items.slice(0, TODOS_LISTED)
  return {
    today: listed as RenderPayload['todos']['today'],
    evening: [],
    ...(items.length > listed.length ? { more: items.length - listed.length } : {}),
    open: items.length,
  }
}

// ---------- no data ----------

/**
 * The dashboard without surf data for the spot: that spot's frame (default b90) with every reading a dash, a STALE chip and NO DATA in
 * place of the time. Nothing on it depends on the render clock except the date and day/night (by the clock alone,
 * since there are no sun times), so it doesn't change between renders.
 */
function noDataPayload(input: FrameInput, todos: RenderPayload['todos']): RenderPayload {
  const tz = input.timeZone
  const spotId = input.spot ?? DEFAULT_SPOT_ID
  const known = KNOWN_SPOTS[spotId]
  const today = localDate(input.now, tz)
  const half = { ...UNKNOWN_HALF }
  return {
    version: 1,
    generated_at: toIsoLocal(startOfLocalDay(today, tz), tz),
    spot: { id: spotId, short: known.short, name: known.name, subtitle: 'SURF REPORT', lat: known.lat, lon: known.lon, shore_normal_deg: known.normal },
    header: { date_label: formatDateLabel(input.now, tz), time_label: NO_DATA, next_refresh: '--:--', live: false },
    now: {
      as_of: NO_DATA,
      surf_ft: [Number.NaN, Number.NaN],
      descriptor: NO_DATA,
      swells: [] as unknown as Now['swells'],
      wind: { mph: Number.NaN, dir_deg: 0, compass: 'N' as Compass, relation: 'cross-shore' },
      tide: { ft: Number.NaN, trend: 'rising', next: {} },
      water_f: Number.NaN,
      wetsuit: DASH,
      air_f: Number.NaN,
      feels_f: Number.NaN,
      sky: 'N/A',
      call: FALLBACK_CALL,
      call_note: 'NO SURF DATA',
      best_window: { label: 'NO FORECAST', note: 'CHECK BACK LATER' },
      buoy_check: '44065 · NO RECENT DATA',
    },
    map: { swell_from_deg: known.normal, wind_from_deg: 0, wind_mph: 0, swell_label: DASH, wind_label: DASH },
    tide: {
      curve_ft: new Array<number>(25).fill(0) as RenderPayload['tide']['curve_ft'],
      now_hour: 0,
      now_ft: 0,
      extremes: [],
      sun: { first_light: DASH, sunrise: DASH, sunset: DASH, last_light: DASH },
      next: [],
    },
    week: Array.from({ length: 7 }, (_, i) => {
      const date = addDays(today, i)
      return { dow: dowOfYmd(date), date: i === 0 ? 'TODAY' : monthDayOfYmd(date), am: half, pm: half }
    }) as RenderPayload['week'],
    todos,
    theme: { background: 'none', mode: 'day' },
    footer: { sources: '© OSM', updated: DASH, next: DASH },
  }
}
