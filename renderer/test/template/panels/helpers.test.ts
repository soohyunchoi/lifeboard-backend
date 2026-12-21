// Pure helpers behind the four data panels: formatting, fitting and the todo list rules (HANDOFF §8).

import { beforeAll, describe, expect, it } from 'vitest'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../../src/contract/payload'
import { loadAssets } from '../../../src/template/assets'
import { figmaTextWidth } from '../../../src/template/measure'
import {
  heroLayout,
  statArrowGap,
  statCells,
  surfRange,
  swellDir,
  swellValues,
  trimNum,
} from '../../../src/template/panels/ConditionsPanel'
import { fittingCells, MIN_NEXT_GAP, nextCellWidth, spreadGap, sunCells, sunCellWidth, TIDE_TITLE, tideMeta } from '../../../src/template/panels/TidePanel'
import {
  listHeight,
  pillRows,
  progressBlocks,
  sourceLabel,
  todoRowHeight,
  todoView,
  truncateTitle,
  type TodoItem,
} from '../../../src/template/panels/TodosPanel'
import { weekMeta, weekSource } from '../../../src/template/panels/WeekPanel'
import { PANELS } from '../../../src/template/tokens'
import { loadSamplePayload } from '../goldenHarness'

let sample: RenderPayload
beforeAll(async () => {
  await loadAssets() // registers the fonts for text measurement
  sample = loadSamplePayload()
})

const item = (title: string, o: Partial<TodoItem> = {}): TodoItem => ({ title, area: 'SURF', done: false, due_today: false, ...o })

describe('Conditions formatting', () => {
  it('formats numbers, the hero range and swell rows like the design', () => {
    expect(trimNum(1)).toBe('1')
    expect(trimNum(1.5)).toBe('1.5')
    expect(trimNum(202.5)).toBe('202.5')
    expect(trimNum(135.04)).toBe('135')
    expect(surfRange([1, 1.5])).toBe('1–1.5')
    expect(surfRange([2, 2])).toBe('2')
    expect(swellValues({ ht_ft: 1.3, period_s: 11 })).toBe('1.3FT 11s')
    expect(swellValues({ ht_ft: 0.5, period_s: 5 })).toBe('0.5FT  5s')
    expect(swellDir({ compass: 'SSW', dir_deg: 202.5 })).toBe('SSW 202.5°')
  })

  it('builds the four stat cells from the sample payload', () => {
    const [wind, tide, water, air] = statCells(sample.now)
    expect(wind).toMatchObject({ label: 'WIND', value: '7', unit: 'MPH SW', arrow: 50, sub: 'GUSTS 7 MPH' })
    expect(wind.tag).toEqual({ ink: 'Yellow', label: 'CROSS-SHORE' })
    expect(tide).toMatchObject({ label: 'TIDE', value: '1.5', unit: 'FT', arrow: 0, sub: 'HI 3.6FT 7:49P' })
    expect(tide.tag).toEqual({ ink: 'Blue', label: 'RISING' })
    expect(water).toMatchObject({ value: '53', unit: '°F', sub: '+ BOOTS + GLOVES', tag: { ink: 'Black', label: '4/3' } })
    expect(air).toMatchObject({ value: '45', unit: '°F', sub: 'FEELS 41°', tag: { ink: 'Outline', label: 'SUNNY', padY: 2 } })
  })

  it('maps wind relation and tide trend onto tags and arrows', () => {
    const now = { ...sample.now, wind: { mph: 18, dir_deg: 160, compass: 'SSE' as const, relation: 'onshore' as const }, tide: { ft: 3.2, trend: 'falling' as const, next: {} } }
    const [wind, tide] = statCells(now)
    expect(wind.tag).toEqual({ ink: 'Red', label: 'ONSHORE' })
    expect(wind.sub).toBe('')
    expect(wind.arrow).toBe(340)
    expect(tide.arrow).toBe(180)
    expect(tide.tag?.label).toBe('FALLING')
    expect(tide.sub).toBe('')
  })

  it('keeps the hero in Display/Hero on the golden baseline, and drops wide ranges to Display/XL', () => {
    const h = heroLayout([1, 1.5])
    expect(h).toMatchObject({ text: '1–1.5', style: 'Display/Hero', y: 86, unitY: 150 })
    expect(h.unitX).toBe(23 + 223 + 8) // ink of "FT" starts at panel x 254 on the golden
    const wide = heroLayout([1.5, 2.5])
    expect(wide.style).toBe('Display/XL')
    expect(wide.y + 57).toBe(193) // same baseline
  })

  it('tightens, then drops, the stat cell arrow when the value row would leave the 187 px cell', () => {
    expect(statArrowGap({ value: '7', unit: 'MPH SW', arrow: 50 })).toBe(10)
    expect(statArrowGap({ value: '23', unit: 'MPH SSE', arrow: 340 })).toBeUndefined()
    expect(statArrowGap({ value: '12', unit: 'MPH SW', arrow: 50 })).toBe(10)
    expect(statArrowGap({ value: '53', unit: '°F' })).toBeUndefined()
  })
})

describe('Tide helpers', () => {
  it('names the station in the header meta', () => {
    expect(tideMeta('8516881')).toBe('8516881 E ROCKAWAY INLET')
    expect(tideMeta(undefined)).toBe('8516881 E ROCKAWAY INLET')
    expect(tideMeta('8518750')).toBe('8518750')
  })

  it('prefers tide.station_name, and drops what does not fit beside the title', () => {
    expect(tideMeta('8516881', 'E ROCKAWAY INLET')).toBe('8516881 E ROCKAWAY INLET')
    expect(tideMeta('8518750', 'THE BATTERY')).toBe('8518750 THE BATTERY')
    expect(tideMeta('8516881', '  ')).toBe('8516881 E ROCKAWAY INLET')
    expect(tideMeta('8516881', '8516881 E ROCKAWAY INLET')).toBe('8516881 E ROCKAWAY INLET')
    // 24 characters (the schema's maximum) only fit without the id; wide ones not at all
    expect(tideMeta('8516881', 'ROCKAWAY PT JAMAICA BAY')).toBe('ROCKAWAY PT JAMAICA BAY')
    expect(tideMeta('8516881', 'W'.repeat(24))).toBe('8516881')
    const room = PANELS.Tide[2] - 32 - figmaTextWidth('Display/M', TIDE_TITLE)!
    for (const name of ['E ROCKAWAY INLET', 'ROCKAWAY PT JAMAICA BAY', 'W'.repeat(24)]) {
      expect(figmaTextWidth('Label/M', tideMeta('8516881', name))!, name).toBeLessThanOrEqual(room - 12)
    }
  })

  it('spreads cells like Figma (floor((464 − Σw) / 3)) and keeps a four-column pitch for fewer cells', () => {
    expect(spreadGap([100, 100, 100, 100])).toBe(21)
    expect(spreadGap([90, 80, 70, 101])).toBe(41)
    expect(spreadGap([100, 100])).toBe(21)
    expect(spreadGap([])).toBe(0)
    expect(spreadGap([200, 200, 200, 200])).toBe(0)
  })

  it('measures sun and next-tide cells at their hug widths', () => {
    const cells = sunCells(sample.tide.sun)
    expect(cells.map((c) => c.label)).toEqual(['FIRST LIGHT', 'SUNRISE', 'SUNSET', 'LAST LIGHT'])
    for (const c of cells) expect(sunCellWidth(c)).toBeGreaterThan(60)
    // golden: the sun labels' ink starts at panel x 18 and 161 (Silkscreen's 2 px side bearing) → cells at 16, 159
    const w = cells.map(sunCellWidth)
    expect(16 + w[0] + spreadGap(w)).toBe(159)
    // golden: the second next-tide cell (the LO outline pill) starts at panel x 129
    const nw = sample.tide.next.map(nextCellWidth)
    expect(16 + nw[0] + spreadGap(nw)).toBe(129)
    // the outline pill's 2 px stroke counts in layout
    const lo = nextCellWidth({ type: 'LO', time: '', detail: '' })
    const loText = nextCellWidth({ type: 'HI', time: '', detail: '' }) - 16 - 6
    expect(lo).toBeGreaterThan(loText + 16 + 4)
  })
})

describe('Week helpers', () => {
  it('formats the header meta and credits the source of the calls', () => {
    expect(weekMeta(7)).toBe('7 DAYS · NYC SURF CO')
    expect(weekSource(sample.footer.sources)).toBe('NYC SURF CO')
    expect(weekSource('NDBC 44065 · SURFLINE · © OSM')).toBe('SURFLINE')
    expect(weekSource('NDBC 44065 · OPEN-METEO')).toBe('MODEL')
  })
})

describe('Todos rules', () => {
  it('reads the sample: 4 today + 2 evening, 1 of 6 done, 5 OPEN (as the Figma exports)', () => {
    const v = todoView(sample.todos)
    expect(v.idle).toBe(false)
    expect(v.today).toHaveLength(4)
    expect(v.evening).toHaveLength(2)
    expect(v).toMatchObject({ more: 0, done: 1, total: 6, open: 5, meta: '5 OPEN' })
    // golden: the list ends at y 444 inside a 417 px budget
    expect(52 + listHeight(v)).toBe(52 + 392)
  })

  it('treats no todos as the idle placeholder', () => {
    expect(todoView({ today: [], evening: [] }).idle).toBe(true)
    expect(todoView({ source: 'things3', today: [], evening: [] }).idle).toBe(true)
    expect(todoView({ today: [], evening: [item('Wax the log')] }).idle).toBe(false)
  })

  it('cuts to 4 + 2, counts the overflow and the builder-reported extras', () => {
    const today = Array.from({ length: 6 }, (_, i) => item(`task ${i}`, { done: i === 0 }))
    const v = todoView({ today, evening: [item('a'), item('b'), item('c')] } as never)
    expect(v.today).toHaveLength(4)
    expect(v.evening).toHaveLength(2)
    expect(v.more).toBe(3)
    expect(v.total).toBe(9)
    expect(v.open).toBe(8)
    const r = todoView({ source: 'things3', today: [item('a')], evening: [], more: 5, open: 4 } as never)
    expect(r).toMatchObject({ more: 5, total: 6, open: 4, meta: '4 OPEN' })
  })

  it('drops rows into +N MORE when six due rows and the overflow line would leave the panel', () => {
    const due = (t: string) => item(t, { due_today: true })
    const v = todoView({ today: [due('a'), due('b'), due('c'), due('d')], evening: [due('e'), due('f')], more: 1 } as never)
    expect(listHeight(v)).toBeLessThanOrEqual(472 - 3 - 52)
    expect(v.today.length + v.evening.length).toBe(5)
    expect(v.more).toBe(2)
  })

  it('truncates titles at 34 characters', () => {
    expect(truncateTitle('Quick surf at B90 before dark')).toBe('Quick surf at B90 before dark')
    const long = 'Write the quarterly planning doc for the team'
    const t = truncateTitle(long)
    expect([...t].length).toBeLessThanOrEqual(34)
    expect(t).toBe('Write the quarterly planning doc…')
  })

  it('labels the source, sizes rows and progress blocks', () => {
    expect(sourceLabel('things3')).toBe('THINGS 3')
    expect(sourceLabel(undefined)).toBe('THINGS 3')
    expect(sourceLabel('todoist')).toBe('TODOIST')
    expect(todoRowHeight(false)).toBe(47)
    expect(todoRowHeight(true)).toBe(53)
    expect(progressBlocks(1, 6)).toEqual({ blocks: 6, filled: 1 })
    expect(progressBlocks(2, 3)).toEqual({ blocks: 3, filled: 2 })
    expect(progressBlocks(5, 10)).toEqual({ blocks: 6, filled: 3 })
    expect(pillRows(['NYC WEATHER', 'A/S TRAIN', 'FERRY', 'CALENDAR'])).toBe(2)
  })
})

describe('Next Tides fit', () => {
  it('keeps all four sample cells (golden gap 6 px) and drops later ones when they would overlap', () => {
    expect(fittingCells([107, 115, 107, 115])).toBe(4)
    expect(spreadGap([107, 115, 107, 115])).toBe(MIN_NEXT_GAP)
    // "LO 10:09A" and "LO 10:06P" are 128 px: 470 px plus gaps is wider than the 464 px row
    expect(fittingCells([107, 128, 107, 128])).toBe(3)
    expect(fittingCells([500])).toBe(1)
    expect(fittingCells([])).toBe(0)
  })
})
