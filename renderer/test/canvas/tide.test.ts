import { describe, expect, it } from 'vitest'
import { INK } from '../../src/template/canvas/ink'
import {
  ARROW_DOWN, ARROW_UP, LABEL_MAX_SHIFT, LABEL_X_MAX, STEPS, TIDE_W, catmullRom, columnHour, curvePath, curveRows,
  extremeLabels, ftToY, hourToX, nowTag, nowX, parseClock, sunColumns, tideChartSvg, tideRising, type Box,
} from '../../src/template/canvas/tide'
import { STYLE, baselineOffset } from '../../src/template/canvas/fontMetrics'
import { colorsIn, fontFamiliesIn, samplePayload } from './fixtures'
import { rasterize } from './raster'

const INKS = new Set(Object.values(INK).map((h) => h.toUpperCase()))

describe('tide x/y mapping (chart-frame px)', () => {
  it('puts midnight at x 12 and the next midnight at x 444, 18 px per hour', () => {
    expect(hourToX(0)).toBe(12)
    expect(hourToX(6)).toBe(120)
    expect(hourToX(16.5)).toBe(309)
    expect(hourToX(24)).toBe(444)
  })

  it('puts 0 ft MLLW at y 190 and 5 ft at y 40, 30 px per foot', () => {
    expect(ftToY(0)).toBe(190)
    expect(ftToY(1.5)).toBe(145)
    expect(ftToY(5)).toBe(40)
  })

  it('samples the spline at the centre of each 6 px step', () => {
    expect(STEPS).toBe(72)
    expect(columnHour(0)).toBeCloseTo(1 / 6)
    expect(hourToX(columnHour(10))).toBeCloseTo(12 + 60 + 3)
  })
})

describe('curve', () => {
  const p = samplePayload()

  it('Catmull-Rom passes through the hourly points', () => {
    p.tide.curve_ft.forEach((ft, h) => expect(catmullRom(p.tide.curve_ft, h)).toBeCloseTo(ft, 9))
    expect(catmullRom(p.tide.curve_ft, 7.5)).toBeGreaterThan(4.6)
  })

  it('steps on whole rows and strokes on half-pixel centres', () => {
    const rows = curveRows(p.tide.curve_ft)
    expect(rows).toHaveLength(72)
    rows.forEach((r) => expect(Number.isInteger(r)).toBe(true))
    expect(rows[0]).toBe(Math.round(ftToY(catmullRom(p.tide.curve_ft, 1 / 6))))
    const d = curvePath(rows)
    expect(d.startsWith(`M12 ${rows[0]! + 0.5}`)).toBe(true)
    expect(d.endsWith('H444')).toBe(true)
    for (const m of d.matchAll(/[HV](-?[\d.]+)/g)) {
      const v = Number(m[1])
      if (v !== 444) expect(v % 1).toBeCloseTo(0.5)
    }
  })

  it('clamps out-of-range tides inside the chart', () => {
    const rows = curveRows(p.tide.curve_ft.map((f, i) => (i < 12 ? 9 : -2)) as typeof p.tide.curve_ft)
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(1)
    expect(Math.max(...rows)).toBeLessThanOrEqual(195)
  })
})

describe('labels and markers', () => {
  const p = samplePayload()

  it('parses dashboard clock strings', () => {
    expect(parseClock('6:36A')).toBeCloseTo(6.6)
    expect(parseClock('4:28P')).toBeCloseTo(16 + 28 / 60)
    expect(parseClock('12:05A')).toBeCloseTo(5 / 60)
    expect(parseClock('12:30P')).toBeCloseTo(12.5)
    expect(parseClock('6:36 AM')).toBeCloseTo(6.6)
    expect(parseClock('16:28')).toBeCloseTo(16 + 28 / 60)
    expect(parseClock('soon')).toBeUndefined()
    expect(parseClock('13:00P')).toBeUndefined()
  })

  it('maps sun times onto the axis', () => {
    expect(sunColumns(p.tide.sun)).toEqual({ first: 131, rise: 140, set: 308, last: 317 })
    expect(sunColumns({ ...p.tide.sun, sunset: '??' })).toBeUndefined()
  })

  it('reads NOW 1.5FT with a rising arrow for the sample, falling when the tide drops', () => {
    const tag = nowTag(p.tide)
    expect(tag.text).toBe('NOW 1.5FT')
    expect(tag.rising).toBe(true)
    expect(tag.box).toEqual({ x: 243, y: 0, w: 132, h: 24 }) // golden: red 243..374
    expect(nowX(p.tide)).toBe(309)
    const falling = { ...p.tide, now_hour: 9.5, now_ft: 3.6 }
    expect(tideRising(falling)).toBe(false)
    expect(tideChartSvg(p.tide)).toContain(`d="${ARROW_UP}"`)
    expect(tideChartSvg(falling)).toContain(`d="${ARROW_DOWN}"`)
  })

  it('centres HI/LO labels over the drawn extremes, HI 5 px and LO 10 px above the stroke', () => {
    const rows = curveRows(p.tide.curve_ft)
    const labels = extremeLabels(p.tide, rows)
    expect(labels).toHaveLength(4)
    labels.forEach((l, i) => {
      const e = p.tide.extremes[i]!
      expect(Math.abs(columnHour(l.column) - e.hour)).toBeLessThanOrEqual(1.5)
      expect(l.box.y + l.box.h).toBe(rows[l.column]! - (e.type === 'HI' ? 5 : 10))
      expect(l.lines).toEqual(e.label.split('\n'))
    })
    const hi = labels[0]!
    expect(rows[hi.column]).toBe(Math.min(...rows.slice(hi.column - 6, hi.column + 6)))
    expect(extremeLabels({ ...p.tide, extremes: [{ type: 'HI', hour: 25, ft: 4, label: 'HI 4' }] }, rows)).toEqual([])
  })

  it('keeps big-range tide labels legible: one line over tall highs, clear of the flanks and the NOW tag', () => {
    const curve = Array.from({ length: 25 }, (_, h) => 2.6 + 2.9 * Math.cos((2 * Math.PI * (h - 3.2)) / 12.42)) as typeof p.tide.curve_ft
    const tide = {
      ...p.tide,
      curve_ft: curve,
      now_hour: 15.4,
      now_ft: 5.4,
      extremes: [
        { type: 'HI' as const, hour: 3.2, ft: 5.5, label: 'HI 5.5\n3:12A' },
        { type: 'LO' as const, hour: 9.4, ft: -0.3, label: 'LO -0.3\n9:25A' },
        { type: 'HI' as const, hour: 15.6, ft: 5.5, label: 'HI 5.5\n3:37P' },
      ],
    }
    const rows = curveRows(curve)
    const tag = nowTag(tide).box
    const [hi1, lo, hi2] = extremeLabels(tide, rows, tag)
    expect(hi1!.lines).toEqual(['HI 5.5 3:12A'])
    expect(hi1!.box.y).toBeGreaterThanOrEqual(0)
    expect(hi1!.box.y + hi1!.box.h).toBeLessThanOrEqual(rows[hi1!.column]! - 5)
    // LO: every line's baseline clears the stroke under it.
    expect(lo!.lines).toHaveLength(2)
    expect(lo!.box.y + lo!.box.h).toBeLessThan(rows[lo!.column]! - 10)
    // The second HI sits under the NOW tag's x range, so it slides off it.
    const b = hi2!.box
    expect(b.x + b.w <= tag.x - 4 || b.x >= tag.x + tag.w + 4).toBe(true)
  })

  it('keeps the NOW tag between the chart edge and the feet axis near midnight', () => {
    expect(nowTag({ ...p.tide, now_hour: 23.9 }).box.x + 132).toBeLessThanOrEqual(446)
    expect(nowTag({ ...p.tide, now_hour: 0.1 }).box.x).toBe(0)
  })

  it('draws the now line, the red square at now_ft and the tag', () => {
    const svg = tideChartSvg(p.tide)
    expect(svg).toContain('<rect x="308" y="24" width="2" height="174" fill="#C3352B"/>')
    expect(svg).toContain('<rect x="303" y="139" width="12" height="12" fill="#C3352B"/>')
    expect(svg).toContain('<rect x="243" y="0" width="132" height="24" fill="#C3352B"/>')
    expect(svg).toContain('>NOW 1.5FT</text>')
    expect(svg).toContain('>HI 3.6</text>')
    expect(svg).toContain('>7:49P</text>')
  })
})

describe('tideChartSvg', () => {
  const p = samplePayload()
  const svg = tideChartSvg(p.tide)

  it('is a 468 × 236 document that resvg renders', () => {
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="468" height="236"')).toBe(true)
    const img = rasterize(svg)
    expect([img.width, img.height]).toEqual([468, 236])
  })

  it('uses only the six sim inks and the canvas fonts', () => {
    for (const c of colorsIn(svg)) expect(INKS.has(c)).toBe(true)
    for (const f of fontFamiliesIn(svg)) expect(['Silkscreen', 'JetBrains Mono']).toContain(f)
  })

  it('still renders when the sun times are unparseable (no night bar or dots)', () => {
    const s = tideChartSvg({ ...p.tide, sun: { first_light: '-', sunrise: '-', sunset: '-', last_light: '-' } })
    expect(s).toContain('NOW 1.5FT')
    expect(s.match(/fill="#141414"/g)?.length).toBeLessThan(svg.match(/fill="#141414"/g)!.length)
  })
})

describe('label collisions (two-dataset render, 2026-12-20)', () => {
  const p = samplePayload()
  // Two highs near 5.1 ft at 4.5 h and 16.9 h, lows at 10.7 h and 23.1 h; now 6:15 AM, right after the first high.
  const curve = Array.from({ length: 25 }, (_, h) => Math.round((2.6 + 2.5 * Math.cos((2 * Math.PI * (h - 4.5)) / 12.4)) * 100) / 100) as typeof p.tide.curve_ft
  const tide = {
    ...p.tide,
    curve_ft: curve,
    now_hour: 6.25,
    now_ft: 4.6,
    extremes: [
      { type: 'HI' as const, hour: 4.5, ft: 5.1, label: 'HI 5.1\n4:30A' },
      { type: 'LO' as const, hour: 10.7, ft: 0.1, label: 'LO 0.1\n10:42A' },
      { type: 'HI' as const, hour: 16.9, ft: 5.1, label: 'HI 5.1\n4:54P' },
      { type: 'LO' as const, hour: 23.1, ft: 0.1, label: 'LO 0.1\n11:06P' },
    ],
  }
  const rows = curveRows(curve)
  const tag = nowTag(tide).box
  const nowLine: Box = { x: nowX(tide) - 1, y: 24, w: 2, h: 174 }
  const labels = extremeLabels(tide, rows, [tag, nowLine])
  const apart = (a: Box, b: Box, pad = 0) => a.x + a.w + pad <= b.x || b.x + b.w + pad <= a.x || a.y + a.h + pad <= b.y || b.y + b.h + pad <= a.y

  it('keeps the two HI labels apart and both off the NOW tag and the now line', () => {
    expect(labels).toHaveLength(4)
    for (const [i, a] of labels.entries()) {
      expect(apart(a.box, tag, 4), `${a.lines} vs NOW tag`).toBe(true)
      expect(apart(a.box, nowLine, 4), `${a.lines} vs now line`).toBe(true)
      for (const b of labels.slice(i + 1)) expect(apart(a.box, b.box, 4), `${a.lines} vs ${b.lines}`).toBe(true)
    }
  })

  it('keeps every label near its own extreme, the free ones centred on it', () => {
    tide.extremes.forEach((e, i) => {
      const l = labels[i]!
      expect(Math.abs(columnHour(l.column) - e.hour)).toBeLessThanOrEqual(1.5)
      const cx = 12 + 6 * l.column + 3
      expect(Math.abs(l.box.x + l.box.w / 2 - cx)).toBeLessThanOrEqual(LABEL_MAX_SHIFT)
    })
    // The first high is under the NOW tag, so it moves beside it; the second high and the first low stay centred.
    const [hi1, lo1, hi2] = labels
    expect(hi1!.box.x + hi1!.box.w).toBeLessThanOrEqual(tag.x - 4)
    for (const l of [lo1!, hi2!]) expect(Math.abs(l.box.x + l.box.w / 2 - (12 + 6 * l.column + 3))).toBeLessThanOrEqual(1)
  })

  it('keeps the late LO label left of the feet axis and its numbers', () => {
    const lo2 = labels[3]!
    expect(lo2.lines).toEqual(['LO 0.1', '11:06P'])
    expect(lo2.box.x + lo2.box.w).toBeLessThanOrEqual(LABEL_X_MAX)
    expect(LABEL_X_MAX).toBeLessThanOrEqual(446 - 4) // feet axis rule at x 446, numbers from x 455
    // pixels right of the plot are the axis alone: the same with and without the HI/LO labels
    const a = rasterize(tideChartSvg(tide))
    const b = rasterize(tideChartSvg({ ...tide, extremes: [] }))
    for (let y = 0; y < a.height; y++)
      for (let x = 444; x < TIDE_W; x++) {
        const i = (y * TIDE_W + x) * 4
        expect([a.data[i], a.data[i + 1], a.data[i + 2]], `(${x}, ${y})`).toEqual([b.data[i], b.data[i + 1], b.data[i + 2]])
      }
  })

  it('still keeps every line clear of the stroke', () => {
    const base = baselineOffset(STYLE['Data/XS'])
    for (const l of labels) {
      for (const [i] of l.lines.entries()) {
        const baseline = l.box.y + i * 18 + base
        for (let x = Math.max(12, l.box.x); x < Math.min(444, l.box.x + l.box.w); x++) {
          const c = Math.floor((x - 12) / 6)
          expect(baseline).toBeLessThan(rows[c]! - 1)
        }
      }
    }
  })

  it('draws each label once', () => {
    const svg = tideChartSvg(tide)
    for (const t of ['>HI 5.1</text>', '>4:30A</text>', '>10:42A</text>', '>11:06P</text>']) expect(svg.split(t)).toHaveLength(2)
    expect(svg.split('>HI 5.1 4:54P</text>').length + svg.split('>4:54P</text>').length).toBe(3)
  })
})
