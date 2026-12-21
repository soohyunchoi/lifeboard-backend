// Component geometry checks: lay each Figma component out with Satori and compare its box with the Figma sizes
// (from the figma-history scripts and the golden export).

import type { ReactElement } from 'react'
import satori from 'satori'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadAssets, type SatoriFont } from '../../src/template/assets'
import {
  arrowPath,
  ButtonLegend,
  callPillInk,
  legendRowWidth,
  PanelHeader,
  Pill,
  StatCell,
  StateTile,
  StateTileWrap,
  SwellRow,
  TideNextCell,
  TideSunCell,
  tileStateFor,
  TodoRow,
  towardFrom,
  WeekDayRow,
  WeekHalfCell,
} from '../../src/template/components'
import { ratingBarInk } from '../../src/template/components/WeekDayRow'
import { INK, NIGHT } from '../../src/template/tokens'

let fonts: SatoriFont[]
beforeAll(async () => {
  fonts = (await loadAssets()).fonts
})

/** Lay out `el` as the only child of a 900×300 canvas and return its box. */
async function box(el: ReactElement): Promise<{ w: number; h: number; svg: string }> {
  const nodes: Array<{ width: number; height: number; props: Record<string, unknown> }> = []
  const svg = await satori(
    <div style={{ display: 'flex', width: 900, height: 300, alignItems: 'flex-start' }}>
      <div data-probe="1" style={{ display: 'flex', alignItems: 'flex-start' }}>
        {el}
      </div>
    </div>,
    { width: 900, height: 300, fonts, pointScaleFactor: 0, onNodeDetected: (n) => nodes.push(n) },
  )
  const probe = nodes.findIndex((n) => n.props?.['data-probe'] === '1')
  const n = nodes[probe + 1]
  return { w: Math.round(n.width * 100) / 100, h: Math.round(n.height * 100) / 100, svg }
}

describe('component geometry', () => {
  it('Panel/Header is a 44 px bar across the panel', async () => {
    expect(await box(<PanelHeader title="TODOS" meta="5 OPEN" width={408} />)).toMatchObject({ w: 408, h: 44 })
  })

  it('Pill: 24 px tall, Outline 28 (stroke in layout), widths from Figma text boxes', async () => {
    expect(await box(<Pill ink="Blue" label="HI" />)).toMatchObject({ w: 35, h: 24 })
    expect(await box(<Pill ink="Outline" label="LO" />)).toMatchObject({ h: 28 })
    expect(await box(<Pill ink="Outline" label="SUNNY" padY={2} />)).toMatchObject({ h: 24 })
  })

  it('State Tile is 708×96, its wrap 714×102 with the hard shadow', async () => {
    for (const call of ["DON'T BOTHER", 'WORTH A LOOK', 'GO SURF', 'FIRING', 'ALL-TIME'] as const) {
      const r = await box(<StateTile state={tileStateFor(call)} call="QUICK ONE BEFORE DARK" window="NOW–4:58P" windowNote="LAST LIGHT · RISING" />)
      expect(r).toMatchObject({ w: 708, h: 96 })
    }
    expect(await box(<StateTileWrap state="Firing" call="X" window="6A–1P" windowNote="Y" />)).toMatchObject({ w: 714, h: 102 })
  })

  it('Week rows: half cell 466×28, day row 570×58, bar ink = the better call', async () => {
    expect(await box(<WeekHalfCell period="AM" surf="1-2+FT" wind="14MPH NNW" call="WORTH A LOOK" />)).toMatchObject({ w: 466, h: 28 })
    const half = { surf: '1-2FT', wind: '15MPH NW', call: 'GO SURF' as const }
    expect(await box(<WeekDayRow day="SAT" date="DEC 12" am={{ ...half, call: 'WORTH A LOOK' }} pm={half} />)).toMatchObject({ w: 570, h: 58 })
    expect(ratingBarInk("DON'T BOTHER", 'GO SURF')).toBe(INK.green)
    expect(ratingBarInk('ALL-TIME', 'GO SURF', NIGHT)).toBe(NIGHT.black)
    expect(callPillInk('FIRING')).toBe('Blue')
  })

  it('Stat Cell, Swell Row, Tide cells, Todo Row have their Figma heights', async () => {
    const stat = await box(<StatCell label="WIND" value="7" unit="MPH SW" arrow={50} tag={{ ink: 'Yellow', label: 'CROSS-SHORE' }} sub="GUSTS 7 MPH" />)
    expect(stat.w).toBe(187)
    expect(stat.h).toBeCloseTo(8 + 16 + 2 + 38 + 2 + 24 + 2 + 22, 1)
    expect((await box(<SwellRow variant="Primary" values="1.3FT 11s" dir="SE 135°" role="PRIMARY" toward={315} />)).h).toBe(53)
    expect((await box(<TideSunCell label="SUNRISE" value="7:06A" />)).h).toBeCloseTo(46.4, 1)
    expect((await box(<TideNextCell type="LO" time="1:36A" detail="0.3FT THU" />)).h).toBeCloseTo(28 + 2 + 20.8, 1)
    const todo = await box(<TodoRow state="Open" title="Address CR feedback" project="WORK" due />)
    expect(todo).toMatchObject({ w: 370 })
    expect(todo.h).toBeCloseTo(3 + 20.8 + 2 + 24 + 3, 1)
    expect((await box(<TodoRow state="Done" title="Write oncall handoff notes" project="WORK · ONCALL" />)).svg).toContain('<path')
  })

  it('Button Legend: 250×11 (odd height, even width), plates 262×17', async () => {
    // the base row is 249 wide with B = SPOT (one px wider than Figma's VIEW), so it takes paddingRight 1
    expect(legendRowWidth()).toBe(249)
    expect(await box(<ButtonLegend surface="Paper" />)).toMatchObject({ w: 250, h: 11 })
    expect(await box(<ButtonLegend surface="Dark" />)).toMatchObject({ w: 250, h: 11 })
    expect(await box(<ButtonLegend surface="Paper Plate" />)).toMatchObject({ w: 262, h: 17 })
    expect(await box(<ButtonLegend surface="Dark Plate" />)).toMatchObject({ w: 262, h: 17 })
  })
})

describe('Glyph/Arrow', () => {
  const tip = (toward: number) => arrowPath(toward).slice(1).split('L')[0].split(' ').map(Number)
  it('points the way of travel: tip at the top for 0°, right for 90°, down for 180°', () => {
    expect(tip(0)).toEqual([12, 0])
    expect(tip(90)).toEqual([24, 12])
    expect(tip(180)[1]).toBeCloseTo(24, 5)
  })
  it('a swell from 135° travels toward 315° (up-left)', () => {
    expect(towardFrom(135)).toBe(315)
    const [x, y] = tip(towardFrom(135))
    expect(x).toBeLessThan(12)
    expect(y).toBeLessThan(12)
  })
})
