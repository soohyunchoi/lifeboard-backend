// The header's battery slot is a cross-repo interface: the firmware paints into fixed pixels, so the chrome must land
// exactly where docs/display-contract.md says, in the same inks on every theme, with the fill areas left blank.

import { beforeAll, describe, expect, it } from 'vitest'
import { THEME_IDS, type ThemeId } from '../../src/contract/variants'
import { InkEncoder, INK_ORDER, type InkName } from '../../src/encode/InkEncoder'
import { FrameRenderer, rotateClockwise } from '../../src/frame/FrameRenderer'
import {
  BATTERY_GLYPHS,
  BATTERY_SLOT,
  batteryLabel,
  batteryLabelWidth,
  batterySegmentRect,
  batterySegments,
  drawBatteryLevel,
  toFrameRect,
  type SlotRect,
} from '../../src/template/batterySlot'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { loadSamplePayload } from './goldenHarness'

const W = 1600
const H = 1200

/** Every pixel of `rect` in an ink-index image, as ink names. */
function inksIn(indices: Uint8Array, [x, y, w, h]: SlotRect): Set<InkName> {
  const seen = new Set<InkName>()
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) seen.add(INK_ORDER[indices[yy * W + xx]])
  return seen
}

const at = (indices: Uint8Array, x: number, y: number) => INK_ORDER[indices[y * W + x]]

describe('battery slot geometry', () => {
  it('fits its parts inside one another without overlap', () => {
    const [cx, cy, cw, ch] = BATTERY_SLOT.chip
    const inside = ([x, y, w, h]: SlotRect, [ox, oy, ow, oh]: SlotRect) => x >= ox && y >= oy && x + w <= ox + ow && y + h <= oy + oh
    const interior: SlotRect = [cx + 2, cy + 2, cw - 4, ch - 4]
    for (const part of [BATTERY_SLOT.body, BATTERY_SLOT.nub, BATTERY_SLOT.textBox]) expect(inside(part, interior)).toBe(true)
    const [bx, by, bw, bh] = BATTERY_SLOT.body
    expect(inside(BATTERY_SLOT.segmentArea, [bx + 2, by + 2, bw - 4, bh - 4])).toBe(true)
    // five segments exactly span the segment area
    const last = batterySegmentRect(4)
    expect(last[0] + last[2]).toBe(BATTERY_SLOT.segmentArea[0] + BATTERY_SLOT.segmentArea[2])
  })

  it('ends at the header row’s right edge, vertically centred in the 64 px header', () => {
    const [x, y, w, h] = BATTERY_SLOT.chip
    expect(x + w).toBe(1568)
    expect(y * 2 + h).toBe(64)
  })

  it('maps to frame coordinates by the 90° clockwise rotation', () => {
    expect(toFrameRect(BATTERY_SLOT.chip)).toEqual([1154, 1474, 28, 94])
    expect(toFrameRect([0, 0, 1, 1])).toEqual([1199, 0, 1, 1])
  })
})

describe('battery level', () => {
  it('fills ceil(percent / 20) segments, clamped to 0–5', () => {
    expect([0, 1, 20, 21, 40, 41, 87, 100, 140, -5].map(batterySegments)).toEqual([0, 1, 1, 2, 2, 3, 5, 5, 5, 0])
  })

  it('labels the rounded percentage, and the widest label fills the text box exactly', () => {
    expect(batteryLabel(86.6)).toBe('87%')
    expect(batteryLabelWidth('100%')).toBe(BATTERY_SLOT.textBox[2])
    for (const g of Object.values(BATTERY_GLYPHS)) expect(g).toHaveLength(5)
  })

  it('draws only inside the segment area and the text box, in paper or red', () => {
    const allowed = (x: number, y: number) =>
      [BATTERY_SLOT.segmentArea, BATTERY_SLOT.textBox].some(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh)
    for (const pct of [0, 5, 15, 20, 21, 55, 87, 100]) {
      drawBatteryLevel(pct, (x, y, ink) => {
        expect(allowed(x, y), `${pct}% at ${x},${y}`).toBe(true)
        expect(ink === 'paper' || ink === 'red').toBe(true)
      })
    }
  })

  it('uses red segments at or below 20 % and paper above', () => {
    const segmentInks = (pct: number) => {
      const inks = new Set<InkName>()
      drawBatteryLevel(pct, (x, y, ink) => {
        const [sx, sy, sw, sh] = BATTERY_SLOT.segmentArea
        if (x >= sx && x < sx + sw && y >= sy && y < sy + sh) inks.add(ink)
      })
      return [...inks]
    }
    expect(segmentInks(15)).toEqual(['red'])
    expect(segmentInks(21)).toEqual(['paper'])
  })
})

describe('battery slot in the rendered frame', () => {
  let tpl: DashboardTemplate
  const encoder = InkEncoder.fromDefaultTokens()
  beforeAll(async () => {
    tpl = await DashboardTemplate.load()
  })

  const renderInks = async (themeId: ThemeId) => {
    const img = await tpl.render(loadSamplePayload(), { themeId })
    return encoder.snap(img.rgba, W, H, { premultiplied: true })
  }

  it.each([...THEME_IDS])('%s: draws the blank chip in fixed inks at the contract’s pixels', async (themeId) => {
    const ink = await renderInks(themeId)
    const [cx, cy, cw, ch] = BATTERY_SLOT.chip
    // 2 px paper frame
    expect(inksIn(ink, [cx, cy, cw, 2])).toEqual(new Set(['paper']))
    expect(inksIn(ink, [cx, cy + ch - 2, cw, 2])).toEqual(new Set(['paper']))
    expect(inksIn(ink, [cx, cy, 2, ch])).toEqual(new Set(['paper']))
    expect(inksIn(ink, [cx + cw - 2, cy, 2, ch])).toEqual(new Set(['paper']))
    // battery outline and nub
    const [bx, by, bw, bh] = BATTERY_SLOT.body
    expect(inksIn(ink, [bx, by, bw, 2])).toEqual(new Set(['paper']))
    expect(inksIn(ink, [bx, by, 2, bh])).toEqual(new Set(['paper']))
    expect(inksIn(ink, BATTERY_SLOT.nub)).toEqual(new Set(['paper']))
    // blank fill areas, and black just outside the body and nub
    expect(inksIn(ink, BATTERY_SLOT.segmentArea)).toEqual(new Set(['black']))
    expect(inksIn(ink, BATTERY_SLOT.textBox)).toEqual(new Set(['black']))
    expect(at(ink, bx - 1, by)).toBe('black')
    expect(at(ink, BATTERY_SLOT.nub[0] + 2, BATTERY_SLOT.nub[1])).toBe('black')
  })

  it('sits at the same pixels in the published (rotated) frame', async () => {
    const renderer = await FrameRenderer.load()
    const indices = await renderer.renderInks(loadSamplePayload())
    const rgb = rotateClockwise(encoder.driverRgb(indices), W, H)
    const [fx, fy, fw, fh] = toFrameRect(BATTERY_SLOT.segmentArea)
    for (let y = fy; y < fy + fh; y++)
      for (let x = fx; x < fx + fw; x++) expect([...rgb.subarray((y * 1200 + x) * 3, (y * 1200 + x) * 3 + 3)]).toEqual([0, 0, 0])
    const [ox, oy] = toFrameRect(BATTERY_SLOT.chip)
    expect([...rgb.subarray((oy * 1200 + ox) * 3, (oy * 1200 + ox) * 3 + 3)]).toEqual([255, 255, 255])
  })
})
