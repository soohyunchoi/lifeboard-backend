// adapt(): the Lifeboard surf and todos widget payloads → the dashboard's render payload. Driven by the surf widget's
// own fixture (tests/fixtures/widgets/surf.json at the repository root), generated at 4:30 PM EST on Fri 11 Dec 2026,
// two minutes after sunset (4:28P) with last light at 4:58P and the next first light at 6:47A.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { adapt, adaptTodos, type FrameInput } from '../../src/adapt/adapt'
import type { SurfData, WidgetPayload } from '../../src/adapt/widgets'
import { payloadErrors } from '../../src/contract/validate'
import { todoView } from '../../src/template/panels/TodosPanel'

const TZ = 'America/New_York'
const fixture = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../tests/fixtures/widgets/${name}.json`, import.meta.url)), 'utf8')) as WidgetPayload

const surf = () => fixture('surf') as WidgetPayload<SurfData>
const input = (now: string, over: Partial<FrameInput> = {}): FrameInput => ({
  surf: surf(),
  todos: null,
  now: new Date(now),
  timeZone: TZ,
  ...over,
})

/** 4:20 PM, before sunset: the day view. */
const DAY = '2026-12-11T21:20:00Z'
/** 10 PM: overnight, the dawn view. */
const NIGHT = '2026-12-12T03:00:00Z'

describe('adapt: day view', () => {
  const p = adapt(input(DAY))

  it('is a valid render payload', () => {
    expect(payloadErrors(p)).toEqual([])
  })

  it('labels the header and footer from the data time, not the render clock', () => {
    expect(p.header).toEqual({ date_label: 'FRI 11 DEC 2026', time_label: '4:30 PM EST', next_refresh: '5:30', live: true })
    expect(p.footer).toEqual({
      sources: 'NDBC 44065 · NWS KJFK · NOAA CO-OPS 8516881 · OPEN-METEO · NYC SURF CO · © OSM',
      updated: '4:30P',
      next: '5:30P',
    })
    expect(p.generated_at).toBe('2026-12-11T16:30:00-05:00')
  })

  it('takes the default spot, its position and shore normal', () => {
    expect(p.spot).toEqual({
      id: 'b90',
      short: 'B90',
      name: 'ROCKAWAY 90TH',
      subtitle: 'SURF REPORT',
      lat: 40.5842,
      lon: -73.8122,
      shore_normal_deg: 164,
    })
  })

  it('formats current conditions as the surf dashboard does', () => {
    expect(p.now).toMatchObject({
      as_of: '4:10 PM',
      surf_ft: [1, 1.5],
      descriptor: 'SHIN TO KNEE',
      wind: { mph: 7, gust_mph: 12, dir_deg: 230, compass: 'SW', relation: 'cross-shore' },
      tide: { trend: 'rising', next: { type: 'HI', time: '7:49P', ft: 3.6 } },
      water_f: 53,
      wetsuit: '4/3',
      wetsuit_extra: '+ BOOTS + GLOVES',
      air_f: 45,
      feels_f: 41,
      sky: 'SUNNY',
      call: 'WORTH A LOOK',
      call_note: 'QUICK ONE BEFORE DARK',
      best_window: { label: 'NOW–4:58P', note: 'LAST LIGHT · RISING' },
      buoy_check: '44065 · 1.6FT 11s SE 135° · 3:50P — model ~0.5ft low; trust the buoy.',
    })
    expect(p.now.title).toBeUndefined()
    expect(p.now.swells.map((s) => `${s.role} ${s.ht_ft} ${s.period_s} ${s.compass} ${s.dir_deg}`)).toEqual([
      'PRIMARY 1.3 11 SE 135',
      'SECONDARY 0.5 5 S 173',
      'WIND WAVE 0.7 4 SSW 203',
    ])
  })

  it('labels the map from the primary swell and the wind', () => {
    expect(p.map).toMatchObject({ swell_label: '1.3FT 11s SE 135°', wind_label: '7MPH SW 230°', swell_from_deg: 135, wind_mph: 7 })
    expect(p.map.refraction_profile).toHaveLength(5)
  })

  it("charts today's tide with the marker at generated_at", () => {
    expect(p.tide.curve_ft).toHaveLength(25)
    expect(p.tide.now_hour).toBe(16.5)
    expect(p.tide.station_name).toBe('E ROCKAWAY INLET')
    expect(p.tide.extremes.map((e) => e.label)).toEqual(['LO 0.3\n1:12A', 'HI 4.8\n7:02A', 'LO 0.1\n1:31P', 'HI 3.6\n7:49P'])
    expect(p.tide.sun).toEqual({ first_light: '6:47A', sunrise: '7:16A', sunset: '4:28P', last_light: '4:58P' })
    expect(p.tide.next[0]).toEqual({ type: 'HI', time: '7:49P', detail: '3.6FT FRI' })
  })

  it('fills the seven-day week with display-ready cells', () => {
    expect(p.week.map((d) => `${d.dow} ${d.date}`)).toEqual([
      'FRI TODAY', 'SAT DEC 12', 'SUN DEC 13', 'MON DEC 14', 'TUE DEC 15', 'WED DEC 16', 'THU DEC 17',
    ])
    expect(p.week[1].pm).toEqual({ surf: '2-3+FT', wind: '12MPH WSW', call: 'GO SURF' })
  })

  it('picks the plain paper theme in daylight', () => {
    expect(p.theme).toEqual({ background: 'none', mode: 'day' })
  })

  it('does not change between renders on the same data', () => {
    expect(adapt(input('2026-12-11T21:22:00Z'))).toEqual(p)
  })
})

describe('adapt: spot selection', () => {
  it('draws the requested spot from its own data, on the same shared conditions', () => {
    const b90 = adapt(input(DAY, { spot: 'b90' }))
    const b67 = adapt(input(DAY, { spot: 'b67' }))

    expect(payloadErrors(b67)).toEqual([])
    expect(b67.spot).toMatchObject({ id: 'b67', short: 'B67', name: 'ROCKAWAY 67TH', lat: 40.5873, lon: -73.7955 })
    expect(b67.now.surf_ft).toEqual([1, 2])
    expect(b67.now.descriptor).toBe('KNEE TO WAIST')
    expect(b90.now.descriptor).toBe('SHIN TO KNEE')
    // tide and air are shared by every spot
    expect(b67.tide).toEqual(b90.tide)
    expect(b67.now.air_f).toBe(b90.now.air_f)
  })

  it('defaults to the payload\'s first spot', () => {
    expect(adapt(input(DAY))).toEqual(adapt(input(DAY, { spot: 'b90' })))
  })

  it('draws a spot the payload does not cover as that spot\'s NO DATA frame', () => {
    const doc = surf()
    doc.data.spots = (doc.data.spots ?? []).filter((s) => s.id !== 'b67')

    const p = adapt(input(DAY, { surf: doc, spot: 'b67' }))

    expect(p.spot).toMatchObject({ id: 'b67', short: 'B67', name: 'ROCKAWAY 67TH' })
    expect(p.header).toMatchObject({ time_label: 'NO DATA', live: false })
  })

  it('draws the NO DATA frame of the requested spot without any surf payload', () => {
    expect(adapt(input(DAY, { surf: null, spot: 'b67' })).spot.id).toBe('b67')
  })
})

describe('adapt: overnight dawn view', () => {
  const p = adapt(input(NIGHT))

  it('is a valid render payload', () => {
    expect(payloadErrors(p)).toEqual([])
  })

  it("shows the default spot's dawn forecast, labelled as such", () => {
    expect(p.now).toMatchObject({
      as_of: 'DAWN 6:47A',
      title: 'DAWN FORECAST',
      as_of_label: 'FOR SAT 6:47A',
      surf_ft: [2, 3],
      descriptor: 'WAIST TO CHEST',
      call: 'GO SURF',
      call_note: 'CLEAN — PADDLE OUT',
      wind: { mph: 8, dir_deg: 315, compass: 'NW', relation: 'offshore' },
    })
    expect(p.now.swells).toEqual([{ role: 'PRIMARY', ht_ft: 2.1, period_s: 9, dir_deg: 140, compass: 'SE' }])
    const dawn = surf().data.spots![0].dawn!.tide!
    expect(p.now.tide.trend).toBe(dawn.trend)
    expect(p.now.tide.ft).toBe(Math.round(dawn.height_ft * 10) / 10)
  })

  it('moves the map and the tide chart to the dawn', () => {
    expect(p.map.wind_label).toBe('8MPH NW 315°')
    expect(p.tide.now_hour).toBeCloseTo(6.78, 2)
    expect(p.tide.extremes.every((e) => e.label !== 'HI 3.6\n7:49P')).toBe(true)
  })

  it('drops the closed best window and uses the night theme', () => {
    expect(p.now.best_window).toEqual({ label: 'NO WINDOW', note: 'FIRST LIGHT 6:47A' })
    expect(p.theme).toEqual({ background: 'midnight', mode: 'day' })
  })

  it('turns the header STALE once the data is over two hours old', () => {
    expect(p.header.live).toBe(false)
    expect(adapt(input('2026-12-11T22:30:00Z')).header.live).toBe(true)
  })

  it('starts at sunset and ends at first light', () => {
    expect(adapt(input('2026-12-11T21:27:00Z')).now.title).toBeUndefined()
    expect(adapt(input('2026-12-11T21:28:00Z')).now.title).toBe('DAWN FORECAST')
    expect(adapt(input('2026-12-12T11:46:00Z')).now.title).toBe('DAWN FORECAST')
    // at first light the forecast dawn has come: back to current conditions
    expect(adapt(input('2026-12-12T11:47:00Z')).now.title).toBeUndefined()
  })

  it('is the same frame all night', () => {
    expect(adapt(input('2026-12-12T05:00:00Z'))).toEqual(p)
  })
})

describe('adapt: degraded input', () => {
  it('renders a NO DATA dashboard without a surf payload', () => {
    const p = adapt(input(DAY, { surf: null }))
    expect(p.header).toMatchObject({ time_label: 'NO DATA', live: false })
    expect(p.now.descriptor).toBe('NO DATA')
    expect(p.now.surf_ft.every(Number.isNaN)).toBe(true)
    expect(p.week).toHaveLength(7)
    expect(adapt(input('2026-12-11T23:59:00Z', { surf: null }))).toEqual(p)
  })

  it('treats a payload without spots like no payload', () => {
    const s = surf()
    s.data.spots = []
    expect(adapt(input(DAY, { surf: s })).header.time_label).toBe('NO DATA')
  })

  it('copes with payloads from before position, curve, buoy and the seven-day week', () => {
    const s = surf()
    const spot = s.data.spots![0]
    delete spot.lat
    delete spot.lon
    delete spot.shore_normal_deg
    spot.days = spot.days!.slice(0, 3)
    delete s.data.conditions!.tide!.curve
    delete s.data.conditions!.buoy
    const p = adapt(input(DAY, { surf: s }))
    expect(payloadErrors(p)).toEqual([])
    expect(p.spot).toMatchObject({ lat: 40.5842, lon: -73.8122, shore_normal_deg: 164 })
    expect(p.week.slice(3).map((d) => d.am)).toEqual(Array(4).fill({ surf: 'N/A', wind: '', call: "DON'T BOTHER" }))
    expect(p.now.buoy_check).toBe('44065 · NO RECENT DATA')
    // the chart falls back to cosine interpolation between highs and lows, through the same extremes
    const curve = adapt(input(DAY)).tide.curve_ft
    p.tide.curve_ft.forEach((ft, h) => expect(Math.abs(ft - curve[h])).toBeLessThan(0.6))
  })

  it('shows unknown readings as unknown rather than zero', () => {
    const s = surf()
    s.data.conditions!.water_f = null
    s.data.conditions!.air_f = null
    s.data.conditions!.feels_f = null
    s.data.spots![0].now!.wind = null
    const p = adapt(input(DAY, { surf: s }))
    expect([p.now.water_f, p.now.air_f, p.now.feels_f, p.now.wind.mph].every(Number.isNaN)).toBe(true)
    expect(p.map.wind_label).toBe('—')
  })

  it('marks the header STALE when a section was carried forward', () => {
    const s = surf()
    s.data.sources!.ndbc = 'carried'
    expect(adapt(input(DAY, { surf: s })).header.live).toBe(false)
  })
})

describe('adaptTodos', () => {
  const now = new Date('2026-01-01T15:00:00Z')

  it("lists the items, with today's due ones flagged", () => {
    const t = adaptTodos(fixture('todos'), now, TZ)
    expect(t.today.map((i) => [i.title, i.due_today, i.area])).toEqual([
      ['Renew passport', true, ''],
      ['Wax the longboard', true, ''],
      ['Call the dentist', false, 'OVERDUE · DEC 30'],
    ])
    expect(t.open).toBe(3)
  })

  it('withholds every title for the public audience, keeping the count', () => {
    const t = adaptTodos({ schema_version: 1, widget: 'todos', generated_at: now.toISOString(), data: { count: 3 } }, now, TZ)
    expect(t).toEqual({ today: [], evening: [], more: 3, open: 3 })
    const view = todoView(t)
    expect(view.idle).toBe(false)
    expect(view.meta).toBe('3 OPEN')
    const p = adapt(input(DAY, { todos: { schema_version: 1, widget: 'todos', generated_at: now.toISOString(), data: { count: 3 } } }))
    for (const title of ['Renew passport', 'Wax the longboard', 'Call the dentist']) expect(JSON.stringify(p)).not.toContain(title)
  })

  it('shows the empty slot without a payload or open items', () => {
    expect(todoView(adaptTodos(null, now, TZ)).idle).toBe(true)
    expect(todoView(adaptTodos({ schema_version: 1, widget: 'todos', generated_at: '', data: { count: 0 } }, now, TZ)).idle).toBe(true)
  })

  it('cuts the list to four rows and counts the rest', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ title: `Task ${i}`, due: null }))
    const t = adaptTodos({ schema_version: 1, widget: 'todos', generated_at: '', data: { items } }, now, TZ)
    expect(t.today).toHaveLength(4)
    expect(t).toMatchObject({ more: 2, open: 6 })
  })
})
