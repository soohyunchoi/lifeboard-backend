// The swell arrows follow the swell: the outermost arrows show the open-ocean direction and the ones nearest the
// beach bend toward the active spot's shore normal, so an ESE and an SSW swell read differently at a glance.

import { describe, expect, it } from 'vitest'
import { angleDiff, arrowGeometry, bearingOf, norm360 } from '../../src/template/canvas/bearing'
import {
  DEEP_DEPTH_M, NEAR_DEPTH_M, OUTER_FRAC, depthForRank, drawingProfile, swellArrowCells, swellArrowLength,
  type SwellCell,
} from '../../src/template/canvas/map'
import { mapSpot } from '../../src/template/canvas/mapGeometry'
import { samplePayload } from './fixtures'

const p = samplePayload()

/** The sample payload's map with a swell from `fromDeg`, no payload profile (Snell from the period, 10 s). */
function swell(fromDeg: number, periodS = 10) {
  return { ...p.map, swell_from_deg: fromDeg, swell_period_s: periodS, refraction_profile: undefined }
}

/** Circular mean of bearings, degrees. */
function meanBearing(degs: readonly number[]): number {
  const r = (d: number) => (d * Math.PI) / 180
  const x = degs.reduce((a, d) => a + Math.sin(r(d)), 0)
  const y = degs.reduce((a, d) => a + Math.cos(r(d)), 0)
  return norm360((Math.atan2(x, y) * 180) / Math.PI)
}

/** The direction each arrow is actually drawn in: tail → tip of its geometry. */
const drawnTravel = (c: SwellCell) => {
  const a = arrowGeometry(c.x, c.y, c.travelDeg, 40, 13)
  return bearingOf(a.tip[0] - a.tail[0], a.tip[1] - a.tail[1])
}

const outer = (cells: readonly SwellCell[]) => cells.filter((c) => c.rank >= 1 - OUTER_FRAC)
const nearshore = (cells: readonly SwellCell[]) => cells.filter((c) => c.rank <= 0.25)

describe('drawing depth by offshore rank', () => {
  it('runs geometrically from 2 m at the beach to deep water, the outer quarter all deep', () => {
    expect(depthForRank(0, DEEP_DEPTH_M)).toBe(NEAR_DEPTH_M)
    expect(depthForRank(1 - OUTER_FRAC, DEEP_DEPTH_M)).toBeCloseTo(DEEP_DEPTH_M)
    expect(depthForRank(1, DEEP_DEPTH_M)).toBeCloseTo(DEEP_DEPTH_M)
    expect(depthForRank(0.375, DEEP_DEPTH_M)).toBeCloseTo(Math.sqrt(NEAR_DEPTH_M * DEEP_DEPTH_M))
  })

  it('closes the profile with the open-ocean direction past its deepest row', () => {
    const { rows, deepM } = drawingProfile([{ depth_m: 2, arrow_from_deg: 160 }, { depth_m: 30, arrow_from_deg: 140 }], 135)
    expect(deepM).toBe(40)
    expect(rows[rows.length - 1]).toEqual({ depth_m: 40, arrow_from_deg: 135 })
    expect(drawingProfile([{ depth_m: 60, arrow_from_deg: 140 }], 135).deepM).toBe(70)
  })

  it('ranks every arrow by its distance offshore', () => {
    const cells = swellArrowCells(p.map, p.spot)
    const sorted = [...cells].sort((a, b) => a.offshorePx - b.offshorePx)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.rank).toBeGreaterThanOrEqual(sorted[i - 1]!.rank)
    expect(sorted[0]!.rank).toBe(0)
    expect(sorted[sorted.length - 1]!.rank).toBe(1)
  })
})

describe('swell arrows follow the swell', () => {
  const ese = swellArrowCells(swell(112), p.spot)
  const ssw = swellArrowCells(swell(200), p.spot)

  it('draws ESE (112°) and SSW (200°) as clearly different fields on the outer rows', () => {
    expect(outer(ese).length).toBeGreaterThanOrEqual(8)
    const a = meanBearing(outer(ese).map(drawnTravel))
    const b = meanBearing(outer(ssw).map(drawnTravel))
    expect(Math.abs(angleDiff(a, b))).toBeGreaterThan(45)
    // ESE swell travels toward the WNW, SSW swell toward the NNE
    expect(Math.abs(angleDiff(a, 292))).toBeLessThan(5)
    expect(Math.abs(angleDiff(b, 20))).toBeLessThan(5)
  })

  it('shows the open-ocean direction itself on the outer rows', () => {
    for (const c of outer(ese)) expect(c.fromDeg).toBeCloseTo(112, 6)
    for (const c of outer(ssw)) expect(c.fromDeg).toBeCloseTo(200, 6)
    for (const c of outer(swellArrowCells(p.map, p.spot))) expect(c.fromDeg).toBeCloseTo(p.map.swell_from_deg, 6)
  })

  it('bends the nearshore rows toward the shore normal, from either side', () => {
    const normal = p.spot.shore_normal_deg
    for (const [cells, deep] of [[ese, 112], [ssw, 200]] as const) {
      const off0 = Math.abs(angleDiff(normal, deep))
      for (const c of nearshore(cells)) expect(Math.abs(angleDiff(normal, c.fromDeg))).toBeLessThan(off0 / 2)
      // on the deep-water side of the normal all the way in, never past it
      for (const c of cells) expect(Math.sign(angleDiff(normal, c.fromDeg))).toBe(Math.sign(angleDiff(normal, deep)))
    }
    // ESE bends clockwise toward 164°, SSW counter-clockwise
    expect(meanBearing(nearshore(ese).map((c) => c.fromDeg))).toBeGreaterThan(140)
    expect(meanBearing(nearshore(ssw).map((c) => c.fromDeg))).toBeLessThan(185)
  })

  it('turns steadily with distance offshore', () => {
    for (const [cells, deep] of [[ese, 112], [ssw, 200]] as const) {
      const byRank = [...cells].sort((a, b) => a.rank - b.rank)
      for (let i = 1; i < byRank.length; i++) {
        const prev = Math.abs(angleDiff(byRank[i - 1]!.fromDeg, deep))
        expect(Math.abs(angleDiff(byRank[i]!.fromDeg, deep))).toBeLessThanOrEqual(prev + 1e-9)
      }
    }
  })

  it("bends toward the active spot's own normal", () => {
    const b67 = { ...p.spot, id: 'b67' as const, shore_normal_deg: Math.round(mapSpot('b67').shoreNormalDeg) }
    const at67 = swellArrowCells(swell(112), b67)
    const near90 = meanBearing(nearshore(ese).map((c) => c.fromDeg))
    const near67 = meanBearing(nearshore(at67).map((c) => c.fromDeg))
    expect(near67).toBeGreaterThan(near90) // 166° vs 164°: a little more clockwise
    expect(meanBearing(outer(at67).map((c) => c.fromDeg))).toBeCloseTo(112, 6)
  })

  it('stays put for swell from behind the beach (no wrap onto it)', () => {
    for (const c of swellArrowCells(swell(340), p.spot)) expect(c.fromDeg).toBeCloseTo(340, 6)
  })

  it('lengthens the arrows a little with the period: 40 px at 10 s, 34–46 px overall', () => {
    expect(swellArrowLength(swell(135, 10))).toBe(40)
    expect(swellArrowLength({ ...p.map, swell_period_s: undefined })).toBe(40)
    expect(swellArrowLength(swell(135, 7))).toBe(36)
    expect(swellArrowLength(swell(135, 14))).toBe(45)
    expect(swellArrowLength(swell(135, 3))).toBe(34)
    expect(swellArrowLength(swell(135, 25))).toBe(46)
  })
})
