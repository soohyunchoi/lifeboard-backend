// DashboardTemplate end to end: output shape, the payload's theme recommendation, night mode, shadows and the
// footer strip. (Every registry theme is rendered and written to out/themes/ by themes.test.ts.)

import { beforeAll, describe, expect, it } from 'vitest'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../src/contract/payload'
import { BACKGROUND_NAMES } from '../../src/template/assets'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { resolveTheme, resolveThemeId } from '../../src/template/theme'
import { hexToRgb, INK } from '../../src/template/tokens'
import { loadSamplePayload } from './goldenHarness'

let tpl: DashboardTemplate
beforeAll(async () => {
  tpl = await DashboardTemplate.load()
})

const withTheme = (background: RenderPayload['theme']['background'], mode: 'day' | 'night' = 'day'): RenderPayload => {
  const p = loadSamplePayload()
  p.theme = { background, mode }
  return p
}
const px = (rgba: Uint8Array, x: number, y: number) => Array.from(rgba.subarray((y * 1600 + x) * 4, (y * 1600 + x) * 4 + 4))
const ink = (hex: string) => [...hexToRgb(hex), 255]

describe('DashboardTemplate', () => {
  it('renders the sample payload to opaque 1600×1200 RGBA and a complete SVG', async () => {
    const out = await tpl.render(loadSamplePayload())
    expect(out.width).toBe(1600)
    expect(out.height).toBe(1200)
    expect(out.rgba.length).toBe(1600 * 1200 * 4)
    for (let i = 3; i < out.rgba.length; i += 4 * 997) expect(out.rgba[i]).toBe(255)
    expect(px(out.rgba, 10, 10)).toEqual(ink(INK.black)) // header bar
    expect(px(out.rgba, 16, 300)).toEqual(ink(INK.paper)) // page
    const svg = await tpl.renderSvg(loadSamplePayload())
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('width="1600"')
  })

  it('draws the 8 px panel shadows in the theme ink, and none on themes without them', async () => {
    const plain = px((await tpl.render(withTheme('none'))).rgba, 795, 400)
    for (const b of BACKGROUND_NAMES) {
      const p = withTheme(b)
      const t = resolveTheme(resolveThemeId(p.theme))
      const out = await tpl.render(p)
      // Map panel is 32,88 760×552: its shadow fills x 792..799 at y 400
      if (t.shadow) expect(px(out.rgba, 795, 400), b).toEqual(ink(t.shadow))
      else expect(px(out.rgba, 795, 400), b).not.toEqual(ink(INK.black))
    }
    expect(plain).toEqual(ink(INK.paper))
  }, 120_000)

  it('puts a solid strip behind the footer on busy art', async () => {
    const out = await tpl.render(withTheme('sun-rays'))
    for (const x of [5, 750, 1595]) expect(px(out.rgba, x, 1160)).toEqual(ink(INK.black))
  })

  it('night mode (no art) swaps paper and black; art themes stay day designs', async () => {
    const night = await tpl.render(withTheme('none', 'night'))
    expect(px(night.rgba, 10, 10)).toEqual(ink(INK.paper)) // header bar
    expect(px(night.rgba, 900, 400)).toEqual(ink(INK.black)) // Conditions panel fill
    expect(px(night.rgba, 16, 300)).toEqual(ink(INK.black)) // page
    const midnight = await tpl.render(withTheme('midnight', 'night'))
    expect(px(midnight.rgba, 900, 400)).toEqual(ink(INK.paper))
  })

  it('an explicit themeId wins over the payload recommendation', async () => {
    const p = withTheme('none')
    const out = await tpl.render(p, { themeId: 'c8-night-mode' })
    expect(px(out.rgba, 900, 400)).toEqual(ink(INK.black))
    await expect(tpl.render(p, { themeId: 'bogus' as never })).rejects.toThrow(/unknown theme id "bogus"/)
  })

  it('shows STALE instead of LIVE when data is stale', async () => {
    const p = loadSamplePayload()
    p.header.live = false
    const svg = await tpl.renderSvg(p)
    expect(svg).toContain(INK.red)
  })
})
