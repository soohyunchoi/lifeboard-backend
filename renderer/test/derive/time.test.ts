import { describe, expect, it } from 'vitest'
import {
  addDays,
  daysBetween,
  dowOfYmd,
  formatClock,
  formatClockAmPm,
  formatClockBare,
  formatDateLabel,
  formatDow,
  formatTimeLabel,
  localDate,
  localHourOfDay,
  monthDayOfYmd,
  startOfLocalDay,
  toIsoLocal,
  tzOffsetMinutes,
  zonedToInstant,
} from '../../src/derive/time'
import { roundTo } from '../../src/derive/num'

// US DST in 2026: starts Sun 8 Mar 02:00 EST → 03:00 EDT, ends Sun 1 Nov 02:00 EDT → 01:00 EST.
const sampleNow = '2026-12-11T16:30:00-05:00'

describe('display formatting (sample payload strings)', () => {
  it('header, as_of, footer and window clocks', () => {
    expect(formatDateLabel(sampleNow)).toBe('FRI 11 DEC 2026')
    expect(formatTimeLabel(sampleNow)).toBe('4:30 PM EST')
    expect(formatClockAmPm(sampleNow)).toBe('4:30 PM')
    expect(formatClockBare('2026-12-11T16:45:00-05:00')).toBe('4:45')
    expect(formatClock(sampleNow)).toBe('4:30P')
    expect(formatClock('2026-12-09T19:49:00-05:00')).toBe('7:49P')
    expect(formatClock('2026-12-10T01:36:00-05:00')).toBe('1:36A')
    expect(formatClock('2026-12-09T06:36:13-05:00')).toBe('6:36A') // seconds truncate
  })

  it('compact clock drops :00 on the hour; noon and midnight are 12', () => {
    expect(formatClock('2026-12-09T07:00:00-05:00', { compact: true })).toBe('7A')
    expect(formatClock('2026-12-09T14:00:00-05:00', { compact: true })).toBe('2P')
    expect(formatClock('2026-12-09T12:00:00-05:00', { compact: true })).toBe('12P')
    expect(formatClock('2026-12-09T00:00:00-05:00', { compact: true })).toBe('12A')
    expect(formatClock('2026-12-09T00:05:00-05:00')).toBe('12:05A')
    expect(formatClock('2026-12-09T16:58:00-05:00', { compact: true })).toBe('4:58P')
  })

  it('week and tide-next day strings', () => {
    expect(formatDow('2026-12-12T09:00:00-05:00')).toBe('SAT')
    expect(dowOfYmd('2026-12-09')).toBe('WED')
    expect(monthDayOfYmd('2026-12-17')).toBe('DEC 17')
  })

  it('formats in New York time regardless of the instant\'s own offset', () => {
    // 02:30Z on the 12th is still the evening of the 11th in New York
    expect(formatDateLabel('2026-12-12T02:30:00Z')).toBe('FRI 11 DEC 2026')
    expect(formatClock('2026-12-12T02:30:00Z')).toBe('9:30P')
  })
})

describe('DST boundary formatting', () => {
  it('EST/EDT label flips at the spring-forward instant', () => {
    expect(formatTimeLabel('2026-03-08T06:59:00Z')).toBe('1:59 AM EST')
    expect(formatTimeLabel('2026-03-08T07:00:00Z')).toBe('3:00 AM EDT')
    expect(toIsoLocal('2026-03-08T07:00:00Z')).toBe('2026-03-08T03:00:00-04:00')
  })

  it('the repeated 1 AM hour at fall-back is labelled EDT then EST', () => {
    expect(formatTimeLabel('2026-11-01T05:30:00Z')).toBe('1:30 AM EDT')
    expect(formatTimeLabel('2026-11-01T06:30:00Z')).toBe('1:30 AM EST')
    expect(toIsoLocal('2026-11-01T06:30:00Z')).toBe('2026-11-01T01:30:00-05:00')
  })

  it('summer offsets', () => {
    expect(tzOffsetMinutes('2026-07-04T16:00:00Z')).toBe(-240)
    expect(tzOffsetMinutes('2026-12-04T16:00:00Z')).toBe(-300)
    expect(formatTimeLabel('2026-07-04T20:30:00Z')).toBe('4:30 PM EDT')
  })
})

describe('wall-clock → instant', () => {
  it('ordinary times', () => {
    expect(zonedToInstant(2026, 12, 9, 19, 49).toISOString()).toBe('2026-12-10T00:49:00.000Z')
  })

  it('a skipped spring-forward time shifts forward by the gap', () => {
    expect(toIsoLocal(zonedToInstant(2026, 3, 8, 2, 30))).toBe('2026-03-08T03:30:00-04:00')
  })

  it('an ambiguous fall-back time prefers the first occurrence unless asked', () => {
    expect(toIsoLocal(zonedToInstant(2026, 11, 1, 1, 30))).toBe('2026-11-01T01:30:00-04:00')
    expect(toIsoLocal(zonedToInstant(2026, 11, 1, 1, 30, 0, undefined, 'later'))).toBe('2026-11-01T01:30:00-05:00')
  })
})

describe('calendar helpers', () => {
  it('local dates, day arithmetic and local midnight', () => {
    expect(localDate('2026-12-12T02:30:00Z')).toBe('2026-12-11')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(daysBetween('2026-12-09', '2026-12-11')).toBe(2)
    expect(toIsoLocal(startOfLocalDay('2026-03-08'))).toBe('2026-03-08T00:00:00-05:00')
    expect(toIsoLocal(startOfLocalDay('2026-03-09'))).toBe('2026-03-09T00:00:00-04:00')
    expect(toIsoLocal(startOfLocalDay(new Date('2026-12-12T02:30:00Z')))).toBe('2026-12-11T00:00:00-05:00')
  })

  it('localHourOfDay follows the clock face, across days and DST', () => {
    expect(roundTo(localHourOfDay('2026-12-09T19:49:00-05:00'), 2)).toBe(19.82)
    expect(localHourOfDay('2026-12-10T01:36:00-05:00', '2026-12-09')).toBeCloseTo(25.6, 10)
    expect(localHourOfDay('2026-12-08T23:00:00-05:00', '2026-12-09')).toBe(-1)
    // 03:30 EDT on spring-forward day is 3.5 on the clock (2.5 h after midnight in real time)
    expect(localHourOfDay('2026-03-08T03:30:00-04:00', '2026-03-08')).toBe(3.5)
    // both 01:30s on fall-back day sit at 1.5
    expect(localHourOfDay('2026-11-01T01:30:00-04:00', '2026-11-01')).toBe(1.5)
    expect(localHourOfDay('2026-11-01T01:30:00-05:00', '2026-11-01')).toBe(1.5)
  })
})

describe('roundTo matches Python round() on exact decimals', () => {
  it.each([
    [0.225, 2, 0.23], [2.485, 2, 2.48], [0.526, 2, 0.53], [-7.44, 1, -7.4], [152.48, 0, 152], [-0.04, 1, 0],
  ] as const)('roundTo(%s, %s) = %s', (x, d, want) => {
    expect(roundTo(x, d)).toBe(want)
  })
})
