import { describe, expect, it } from 'vitest'
import { selectTheme, type ThemeInputs } from '../../src/derive/theme'

// 2026-12-09 sun: first light 06:36, sunrise 07:06, sunset 16:28, last light 16:58 EST
const base: Omit<ThemeInputs, 'now'> = {
  firstLight: '2026-12-09T06:36:00-05:00',
  sunset: '2026-12-09T16:28:00-05:00',
  lastLight: '2026-12-09T16:58:00-05:00',
  call: 'WORTH A LOOK',
  windRelation: 'cross-shore',
  windMph: 7,
  visibilityMi: 10,
}
const at = (hhmm: string, extra: Partial<ThemeInputs> = {}) =>
  selectTheme({ ...base, now: `2026-12-09T${hhmm}:00-05:00`, ...extra })

describe('selectTheme (HANDOFF theme table)', () => {
  it('default is plain paper (the golden image), or swell-lines when configured', () => {
    expect(at('12:00')).toEqual({ background: 'none', mode: 'day' })
    expect(at('12:00', { options: { defaultBackground: 'swell-lines' } }).background).toBe('swell-lines')
  })

  it('first light to +90 min → dithered-dawn', () => {
    expect(at('06:36').background).toBe('dithered-dawn')
    expect(at('08:05').background).toBe('dithered-dawn')
    expect(at('08:06').background).toBe('none')
  })

  it('sunset to last light → sun-rays (or outrun)', () => {
    expect(at('16:27').background).toBe('none')
    expect(at('16:28').background).toBe('sun-rays')
    expect(at('16:57', { options: { duskBackground: 'outrun' } }).background).toBe('outrun')
  })

  it('after last light and before first light → midnight, or night mode', () => {
    expect(at('16:58')).toEqual({ background: 'midnight', mode: 'day' })
    expect(at('05:00')).toEqual({ background: 'midnight', mode: 'day' })
    expect(at('20:00', { options: { night: 'ink-swap' } })).toEqual({ background: 'none', mode: 'night' })
  })

  it("DON'T BOTHER with onshore ≥ 20 mph → noreaster", () => {
    const blown = { call: "DON'T BOTHER", windRelation: 'onshore', windMph: 20 } as const
    expect(at('12:00', blown).background).toBe('noreaster')
    expect(at('12:00', { ...blown, windMph: 19 }).background).toBe('none')
    expect(at('12:00', { ...blown, call: 'WORTH A LOOK' }).background).toBe('none')
    expect(at('12:00', { ...blown, windRelation: 'cross-shore' }).background).toBe('none')
  })

  it('visibility < 2 mi → marine-layer', () => {
    expect(at('12:00', { visibilityMi: 1.9 }).background).toBe('marine-layer')
    expect(at('12:00', { visibilityMi: 2 }).background).toBe('none')
    expect(at('12:00', { visibilityMi: null }).background).toBe('none')
  })

  it('precedence: night > noreaster > marine-layer > dawn > dusk', () => {
    const blown = { call: "DON'T BOTHER", windRelation: 'onshore', windMph: 25, visibilityMi: 1 } as const
    expect(at('20:00', blown).background).toBe('midnight')
    expect(at('07:00', blown).background).toBe('noreaster')
    expect(at('07:00', { visibilityMi: 1 }).background).toBe('marine-layer')
    expect(at('16:30', { visibilityMi: 1 }).background).toBe('marine-layer')
  })

  it('is DST-safe because it compares instants', () => {
    const summer = selectTheme({
      now: '2026-07-04T20:45:00-04:00',
      firstLight: '2026-07-04T04:57:00-04:00',
      sunset: '2026-07-04T20:30:00-04:00',
      lastLight: '2026-07-04T21:03:00-04:00',
    })
    expect(summer.background).toBe('sun-rays')
  })
})
