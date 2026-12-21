// The Lifeboard widget documents the adapter reads, as the Python widgets write them to storage.
//
// The surf document mirrors `lifeboard.widgets.surf.payload.SurfData`; see that module for the meaning of each field.
// The renderer never imports the widgets, and storage may hold a payload written by an older (or newer) widget, so
// every field is typed as possibly missing or null, and the adapter checks types where it reads them.
//
// Conventions shared with the Python side: times are UTC ISO 8601 strings, dates are local "YYYY-MM-DD" calendar dates
// at the spots, directions are degrees true the wind or swell comes FROM, and null means unknown.

/** The storage envelope every widget writes (`lifeboard.common.contract.WidgetPayload`). */
export interface WidgetPayload<T = unknown> {
  schema_version: number
  widget: string
  /** UTC ISO 8601: when the widget produced `data` */
  generated_at: string
  data: T
}

export type CallLabel = "DON'T BOTHER" | 'WORTH A LOOK' | 'GO SURF' | 'FIRING' | 'ALL-TIME'

export type SourceStatus = 'live' | 'carried' | 'failed' | 'disabled'

/** The widget's five-way wind relation; the design shows three (the cross-shore thirds merge). */
export type SurfWindRelation = 'offshore' | 'cross-offshore' | 'cross-shore' | 'cross-onshore' | 'onshore'

export interface SurfRangeData {
  min_ft: number
  max_ft: number
  plus: boolean
}

export interface SwellData {
  role: 'PRIMARY' | 'SECONDARY' | 'WIND WAVE'
  height_ft: number
  period_s: number
  from_deg: number
}

export interface WindData {
  mph: number
  gust_mph?: number | null
  from_deg: number
  relation?: SurfWindRelation | null
}

export interface SpotNowData {
  as_of?: string | null
  surf?: SurfRangeData | null
  descriptor?: string | null
  call?: CallLabel | null
  swells?: SwellData[] | null
  wind?: WindData | null
  stale?: boolean
}

export interface WindowData {
  start?: string | null
  end?: string | null
  call?: CallLabel | null
  note?: string | null
}

export interface HalfDayData {
  surf?: SurfRangeData | null
  call?: CallLabel | null
  wind?: WindData | null
}

export interface DayData {
  date: string
  am?: HalfDayData | null
  pm?: HalfDayData | null
}

export interface DawnData {
  /** the next first light (civil dawn) after the widget ran */
  time?: string | null
  surf?: SurfRangeData | null
  descriptor?: string | null
  call?: CallLabel | null
  swell?: SwellData | null
  wind?: WindData | null
  tide?: { height_ft: number; trend: 'rising' | 'falling' } | null
  stale?: boolean
}

export interface SpotData {
  id?: string
  name?: string
  short?: string
  lat?: number
  lon?: number
  shore_normal_deg?: number
  now?: SpotNowData | null
  dawn?: DawnData | null
  best_window?: WindowData | null
  /** today onward, up to seven days */
  days?: DayData[] | null
}

export interface TideExtremeData {
  type: 'HI' | 'LO'
  time: string
  height_ft: number
}

export interface TideCurvePoint {
  /** UTC ISO 8601, minute precision */
  time: string
  height_ft: number
}

export interface TideData {
  station?: string | null
  station_name?: string | null
  height_ft?: number | null
  trend?: 'rising' | 'falling' | null
  next?: TideExtremeData | null
  /** highs and lows from local midnight today through the end of tomorrow */
  extremes?: TideExtremeData[] | null
  /** hourly predictions from local midnight today through local midnight the day after tomorrow */
  curve?: TideCurvePoint[] | null
  stale?: boolean
}

export interface BuoyData {
  station?: string | null
  as_of?: string | null
  height_ft?: number | null
  period_s?: number | null
  from_deg?: number | null
  /** the forecast model's significant wave height at the buoy at as_of, for the model-vs-buoy comment */
  model_height_ft?: number | null
}

export interface SunData {
  first_light?: string | null
  sunrise?: string | null
  sunset?: string | null
  last_light?: string | null
}

export interface ConditionsData {
  tide?: TideData | null
  water_f?: number | null
  wetsuit?: { suit?: string | null; extras?: string[] | null } | null
  air_f?: number | null
  feels_f?: number | null
  sky?: string | null
  sun?: SunData | null
  buoy?: BuoyData | null
  visibility_mi?: number | null
}

export interface SurfData {
  model?: 'euro' | 'us'
  /** default spot first */
  spots?: SpotData[] | null
  conditions?: ConditionsData | null
  /** status of every source this run, keyed by source name ("ndbc", "nycsurfco-b90", …) */
  sources?: Record<string, SourceStatus> | null
  warnings?: string[]
}

export interface TodoItemData {
  title?: string | null
  /** local "YYYY-MM-DD", or null when the task has no due date */
  due?: string | null
}

/**
 * The todos widget's data. The private audience gets `items`; the public one gets the redacted `{ count }` (task
 * titles are private, the number of open tasks is not).
 */
export interface TodosData {
  items?: TodoItemData[] | null
  count?: number | null
}
