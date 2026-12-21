// The data panels filled with different payloads: inks follow the data (calls, wind relation, swell role), night
// mode swaps the structural inks, the todo list falls back to the idle slot, and awkward inputs still render.
// Writes out/template/panels/variants/<name>.png for eyeballing.

import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../../src/contract/payload'
import { DashboardTemplate } from '../../../src/template/DashboardTemplate'
import { encodePng } from '../../../src/template/raster'
import { hexToRgb, INK, PANELS, type InkName } from '../../../src/template/tokens'
import { loadSamplePayload, OUT_DIR } from '../goldenHarness'

const VARIANTS = path.join(OUT_DIR, 'panels', 'variants')
let tpl: DashboardTemplate
beforeAll(async () => {
  tpl = await DashboardTemplate.load()
  fs.mkdirSync(VARIANTS, { recursive: true })
})

async function render(name: string, edit: (p: RenderPayload) => void = () => {}): Promise<Uint8Array> {
  const p = loadSamplePayload()
  edit(p)
  const { rgba } = await tpl.render(p)
  fs.writeFileSync(path.join(VARIANTS, `${name}.png`), encodePng(1600, 1200, rgba))
  return rgba
}

const px = (rgba: Uint8Array, x: number, y: number) => Array.from(rgba.subarray((y * 1600 + x) * 4, (y * 1600 + x) * 4 + 3))
const ink = (name: InkName) => hexToRgb(INK[name])
/** Pixel at panel-relative (x, y). */
const at = (rgba: Uint8Array, panel: keyof typeof PANELS, x: number, y: number) => px(rgba, PANELS[panel][0] + x, PANELS[panel][1] + y)

function countInk(rgba: Uint8Array, panel: keyof typeof PANELS, name: InkName): number {
  const [x0, y0, w, h] = PANELS[panel]
  const [r, g, b] = ink(name)
  let n = 0
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * 1600 + x) * 4
      if (rgba[i] === r && rgba[i + 1] === g && rgba[i + 2] === b) n++
    }
  return n
}

describe('data panels', () => {
  it('colour the sample by its data', async () => {
    const rgba = await render('sample')
    // Week rating bars (x 15..22 of the day list at 15,47; 60 px pitch): the better of each day's AM/PM calls
    const bars: InkName[] = ['yellow', 'green', 'red', 'red', 'yellow', 'yellow', 'green']
    bars.forEach((b, i) => expect(at(rgba, 'Week', 18, 47 + 60 * i + 29), `day ${i}`).toEqual(ink(b)))
    // State Tile fill (WORTH A LOOK), the cross-shore wind tag, the primary swell bar
    expect(at(rgba, 'Conditions', 23 + 400, 400 + 8)).toEqual(ink('yellow'))
    expect(at(rgba, 'Conditions', 25, 334)).toEqual(ink('yellow'))
    expect(at(rgba, 'Conditions', 353, 91)).toEqual(ink('blue'))
    // the Today star is the only yellow in the Todos panel
    expect(countInk(rgba, 'Slot (Todos)', 'yellow')).toBeGreaterThan(40)
  })

  it('follow the call and the wind relation', async () => {
    const rgba = await render('calls', (p) => {
      p.now.call = 'ALL-TIME'
      p.now.wind = { ...p.now.wind, relation: 'onshore' }
      p.week[0] = { ...p.week[0], am: { ...p.week[0].am, call: 'FIRING' } }
      p.week[1] = { ...p.week[1], pm: { ...p.week[1].pm, call: "DON'T BOTHER" } }
    })
    expect(at(rgba, 'Conditions', 23 + 400, 400 + 8)).toEqual(ink('black'))
    expect(at(rgba, 'Conditions', 25, 334)).toEqual(ink('red'))
    expect(at(rgba, 'Week', 18, 47 + 29)).toEqual(ink('blue'))
    expect(at(rgba, 'Week', 18, 47 + 60 + 29)).toEqual(ink('yellow'))
  })

  it('swap paper and black in night mode', async () => {
    const day = await render('sample-day')
    const night = await render('night', (p) => {
      p.theme = { ...p.theme, mode: 'night' }
    })
    // blank strips just under each panel header
    for (const [panel, x, y] of [
      ['Conditions', 200, 50],
      ['Week', 300, 45],
      ['Tide', 200, 296],
      ['Slot (Todos)', 300, 100],
    ] as const) {
      expect(at(day, panel, x, y), `${panel} day`).toEqual(ink('paper'))
      expect(at(night, panel, x, y), `${panel} night`).toEqual(ink('black'))
    }
    // header bars flip too; the State Tile keeps its call ink
    expect(at(night, 'Week', 300, 2)).toEqual(ink('paper'))
    expect(at(night, 'Conditions', 23 + 400, 400 + 8)).toEqual(ink('yellow'))
  })

  it('show the idle slot when there are no todos', async () => {
    const rgba = await render('todos-idle', (p) => {
      p.todos = { today: [], evening: [] }
    })
    expect(countInk(rgba, 'Slot (Todos)', 'yellow')).toBe(0)
    // the block cursor after "> slot_03 awaiting module" and the dashed box: plenty of black in the body
    expect(countInk(rgba, 'Slot (Todos)', 'black')).toBeGreaterThan(5000)
  })

  it('render awkward inputs without breaking the layout', async () => {
    const rgba = await render('edge', (p) => {
      p.now.surf_ft = [1.5, 2.5]
      p.now.swells = [{ role: 'WIND WAVE', ht_ft: 2.4, period_s: 6, dir_deg: 90, compass: 'E' }]
      p.now.wind = { mph: 23, dir_deg: 338, compass: 'NNW', relation: 'offshore' }
      p.now.tide = { ft: 4.2, trend: 'falling', next: {} }
      p.now.wetsuit_extra = undefined
      p.now.buoy_check = '44065 · 6.6FT 12s SE 126° · 4:10P — model ~0.5ft low; trust the buoy. ' + 'x'.repeat(200)
      p.tide.next = []
      const due = { title: 'A task title that runs on far too long for the row', area: 'A VERY LONG AREA NAME · PROJECT', done: false, due_today: true }
      p.todos = { source: 'things3', today: [due, due, due, due], evening: [due, due], more: 2 } as RenderPayload['todos']
    })
    // only the WIND WAVE row: no blue primary bar, a black standard bar
    expect(at(rgba, 'Conditions', 353, 91)).toEqual(ink('paper'))
    expect(at(rgba, 'Conditions', 351, 91)).toEqual(ink('black'))
    expect(at(rgba, 'Conditions', 25, 334)).toEqual(ink('green'))
    // the divider between WIND and TIDE stays clear of the wind row (the arrow was dropped to fit)
    for (let y = 300; y < 330; y++) expect(at(rgba, 'Conditions', 188, y)).toEqual(ink('paper'))
    // nothing drawn below the State Tile but the rule and the one buoy line
    expect(at(rgba, 'Conditions', 740, 545)).toEqual(ink('paper'))
  })
})
