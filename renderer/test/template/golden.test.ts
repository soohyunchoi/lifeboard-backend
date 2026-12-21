// Golden-image check of the template against the Figma exports. Writes out/template/render.png, diff.png,
// golden-snapped.png and report.txt (plus out/template/model-run/ for the themed export) for humans to look at.
// Per-panel numbers are printed; Header, Map chrome (map panel minus the canvas interior) and the gutters are
// asserted. The other panels belong to the template-panels agent and are reported only.

import { beforeAll, describe, expect, it } from 'vitest'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { formatReport, runGolden, runModelRunGolden, type GoldenReport } from './goldenHarness'

/** Regression ceilings (% of pixels whose snapped ink differs). See the notes in the report for the footer. */
const LIMITS: Record<string, number> = {
  Header: 1,
  'Map chrome': 1,
  // thin JetBrains Mono 14 px text: positions match to ±0.3 px, but Figma's and resvg's anti-aliasing land on
  // different sides of the ink-snapping thresholds (~2.2%)
  Footer: 2.5,
  Gutters: 0.05,
}

const pct = (rep: GoldenReport, name: string) => rep.regions.find((r) => r.name === name)!.pct

describe('golden image', () => {
  let tpl: DashboardTemplate
  beforeAll(async () => {
    tpl = await DashboardTemplate.load()
  })

  it('plain paper export (golden-dashboard-2026-12-11)', async () => {
    const rep = await runGolden(tpl)
    console.log('golden-dashboard-2026-12-11\n' + formatReport(rep.regions) + `\n→ ${rep.files.diff}`)
    for (const [name, max] of Object.entries(LIMITS)) expect.soft(pct(rep, name), name).toBeLessThan(max)
  })

  it('model-run themed export (v04, 2026-12-19): art, 8 px shadows, chrome on art', async () => {
    const rep = await runModelRunGolden(tpl)
    console.log('v04-model-run\n' + formatReport(rep.regions) + `\n→ ${rep.files.diff}`)
    for (const [name, max] of Object.entries(LIMITS)) expect.soft(pct(rep, name), name).toBeLessThan(max)
  })
})
