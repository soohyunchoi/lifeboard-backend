// Golden-image ceilings for the four data panels (Conditions, Tide, Week, Todos), measured with the template-core
// harness against test/golden/golden-dashboard-2026-12-11.png. Output goes to out/template/panels/.
//
// What is left in these numbers is text anti-aliasing, not layout: glyph boxes match the golden to the pixel, but
// our static JetBrains Mono Bold renders heavier and Medium/Regular lighter than Figma's (Data/M and Data/L are most
// of the Week and Conditions diffs). The Todos header meta also reads "THINGS 3 · N OPEN" (HANDOFF §8) where the
// golden shows "5 OPEN". The ceilings sit just above today's values so layout regressions show up.

import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { DashboardTemplate } from '../../../src/template/DashboardTemplate'
import { compareWithGolden, formatReport, loadSamplePayload, OUT_DIR, type GoldenReport } from '../goldenHarness'

const LIMITS: Record<string, number> = {
  Conditions: 1.6, // 1.48% on 2026-12-19
  Tide: 1.45, // 1.32%, tide chart (canvas agent) included
  Week: 2.2, // 2.03%
  Todos: 1.7, // 1.55%
}

const pct = (rep: GoldenReport, name: string) => rep.regions.find((r) => r.name === name)!.pct

describe('data panels vs the golden export', () => {
  let rep: GoldenReport
  beforeAll(async () => {
    const tpl = await DashboardTemplate.load()
    const { rgba } = await tpl.render(loadSamplePayload())
    rep = compareWithGolden(rgba, path.join(OUT_DIR, 'panels'))
    console.log('panels vs golden-dashboard-2026-12-11\n' + formatReport(rep.regions.filter((r) => r.name in LIMITS)))
  })

  for (const [name, max] of Object.entries(LIMITS)) {
    it(`${name} stays under ${max}%`, () => {
      expect(pct(rep, name)).toBeLessThan(max)
    })
  }
})
