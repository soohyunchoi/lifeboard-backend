// The tightened schema: forecast_model, physical bounds on every reading, length limits and no control characters
// in display strings. The builder sanitizes before validating, so these only fire on bugs or hostile data that got
// past a parser, and the payload fails closed.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { payloadErrors } from '../../src/contract/validate'

const sample = () => JSON.parse(readFileSync(new URL('../../contract/sample-payload.json', import.meta.url), 'utf8'))
const paths = (p: unknown) => payloadErrors(p).map((e) => e.instancePath)

describe('render payload schema hardening', () => {
  it('forecast_model is optional and only euro | us', () => {
    const p = sample()
    expect(paths(p)).toEqual([])
    for (const m of ['euro', 'us']) expect(paths({ ...p, forecast_model: m })).toEqual([])
    expect(paths({ ...p, forecast_model: 'gfs' })).toEqual(['/forecast_model'])
  })

  it.each([
    ['/now/surf_ft/0', (p: any) => (p.now.surf_ft = [-1, 2])],
    ['/now/surf_ft/1', (p: any) => (p.now.surf_ft = [1, 99])],
    ['/now/swells/0/ht_ft', (p: any) => (p.now.swells[0].ht_ft = 999)],
    ['/now/swells/0/period_s', (p: any) => (p.now.swells[0].period_s = 90)],
    ['/now/wind/mph', (p: any) => (p.now.wind.mph = 999)],
    ['/now/wind/gust_mph', (p: any) => (p.now.wind.gust_mph = -3)],
    ['/now/water_f', (p: any) => (p.now.water_f = 300)],
    ['/now/air_f', (p: any) => (p.now.air_f = -200)],
    ['/now/tide/ft', (p: any) => (p.now.tide.ft = 400)],
    ['/tide/curve_ft/3', (p: any) => (p.tide.curve_ft[3] = -50)],
    ['/map/wind_mph', (p: any) => (p.map.wind_mph = 1000)],
  ])('rejects an absurd reading at %s', (path, edit) => {
    const p = sample()
    edit(p)
    expect(paths(p)).toContain(path)
  })

  it('NaN is not a number', () => {
    const p = sample()
    p.now.water_f = Number.NaN
    expect(paths(p)).toContain('/now/water_f')
  })

  it.each([
    ['/now/sky', (p: any) => (p.now.sky = 'MOSTLY\u0000SUN')],
    ['/now/buoy_check', (p: any) => (p.now.buoy_check = '44065 \u202E reversed')],
    ['/now/descriptor', (p: any) => (p.now.descriptor = 'zero\u200Bwidth')],
    ['/week/0/am/surf', (p: any) => (p.week[0].am.surf = '1-2\nFT')],
    ['/todos/today/0/title', (p: any) => (p.todos.today[0].title = 'bell\u0007')],
    ['/footer/sources', (p: any) => (p.footer.sources = 'NDBC\uFEFF')],
  ])('rejects control / bidi / zero-width characters at %s', (path, edit) => {
    const p = sample()
    edit(p)
    expect(paths(p)).toContain(path)
  })

  it('tide extreme labels may break the line, nothing else may', () => {
    const p = sample()
    expect(p.tide.extremes[0].label).toContain('\n')
    expect(paths(p)).toEqual([])
    p.now.sky = 'A\nB'
    expect(paths(p)).toEqual(['/now/sky'])
  })

  it.each([
    ['/now/sky', 12, (p: any, s: string) => (p.now.sky = s)],
    ['/now/buoy_check', 70, (p: any, s: string) => (p.now.buoy_check = s)],
    ['/week/0/am/surf', 11, (p: any, s: string) => (p.week[0].am.surf = s)],
    ['/week/0/pm/wind', 13, (p: any, s: string) => (p.week[0].pm.wind = s)],
    ['/todos/today/0/area', 17, (p: any, s: string) => (p.todos.today[0].area = s)],
    ['/footer/sources', 121, (p: any, s: string) => (p.footer.sources = s)],
    ['/spot/name', 41, (p: any, s: string) => (p.spot.name = s)],
  ])('caps the length of %s', (path, n, edit) => {
    const p = sample()
    edit(p, 'X'.repeat(n - 1))
    expect(paths(p)).not.toContain(path)
    edit(p, 'X'.repeat(n))
    expect(paths(p)).toContain(path)
  })
})

describe('spot, station name and refraction profile (two spots)', () => {
  it('spot.id is b90 | b67, spot.short a short code, and the spot object takes nothing else', () => {
    const p = sample()
    for (const id of ['b90', 'b67']) expect(paths({ ...p, spot: { ...p.spot, id, short: id.toUpperCase() } })).toEqual([])
    expect(paths({ ...p, spot: { ...p.spot, id: 'b42' } })).toEqual(['/spot/id'])
    expect(paths({ ...p, spot: { ...p.spot, short: 'b67' } })).toEqual(['/spot/short'])
    expect(paths({ ...p, spot: { ...p.spot, short: 'ROCKAWAY' } })).toEqual(['/spot/short'])
    expect(paths({ ...p, spot: { ...p.spot, pins: [] } })).toEqual(['/spot'])
  })

  it('tide.station_name is a short display string', () => {
    const p = sample()
    expect(paths({ ...p, tide: { ...p.tide, station_name: 'E ROCKAWAY INLET' } })).toEqual([])
    expect(paths({ ...p, tide: { ...p.tide, station_name: 'X'.repeat(25) } })).toEqual(['/tide/station_name'])
    expect(paths({ ...p, tide: { ...p.tide, station_name: 'E\u202eROCKAWAY' } })).toEqual(['/tide/station_name'])
  })

  it('refraction rows need a positive depth and a bearing; the angle is optional', () => {
    const p = sample()
    const with_ = (rows: unknown) => paths({ ...p, map: { ...p.map, refraction_profile: rows } })
    expect(with_([{ depth_m: 40, arrow_from_deg: 120 }, { depth_m: 2, arrow_from_deg: 160 }])).toEqual([])
    expect(with_([{ depth_m: 0, arrow_from_deg: 120 }])).toEqual(['/map/refraction_profile/0/depth_m'])
    expect(with_([{ depth_m: 30, arrow_from_deg: 360 }])).toEqual(['/map/refraction_profile/0/arrow_from_deg'])
    expect(with_([{ depth_m: 30 }])).toEqual(['/map/refraction_profile/0'])
    expect(with_([{ depth_m: 30, arrow_from_deg: 140, angle_off_normal_deg: 120 }])).toEqual(['/map/refraction_profile/0/angle_off_normal_deg'])
    expect(with_([{ depth_m: 30, arrow_from_deg: 140, x: 1 }])).toEqual(['/map/refraction_profile/0'])
    expect(with_('30m')).toEqual(['/map/refraction_profile'])
  })
})
