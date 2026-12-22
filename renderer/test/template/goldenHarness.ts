// Golden-image harness: render contract/sample-payload.json, snap it and the Figma export
// (test/golden/golden-dashboard-2026-12-11.png) to the six inks, and count differing pixels per panel
// box with pixelmatch. Writes out/template/{render,golden-snapped,diff}.png and report.{json,txt}.
//
// Run it through vitest (test/template/golden.test.ts) or directly:  npx tsx test/template/goldenHarness.ts

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pixelmatch from 'pixelmatch'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../src/contract/payload'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { decodePng, encodePng } from '../../src/template/raster'
import { MAP_TOKENS, PANELS, type Box } from '../../src/template/tokens'
import { snapToInks } from './inkSnap'

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const GOLDEN = path.join(REPO, 'test/golden/golden-dashboard-2026-12-11.png')
/** 2026-12-19 export of the "Model run" themed variant (same sample data): checks art, shadows, chrome on art. */
export const GOLDEN_MODEL_RUN = path.join(REPO, 'test/golden/v04-model-run-figma-export-2026-12-19.png')
export const SAMPLE = path.join(REPO, 'contract/sample-payload.json')
export const OUT_DIR = path.join(REPO, 'out/template')

const W = 1600
const H = 1200

/** The map canvas interior in dashboard coordinates (depends on the canvas agent, so excluded from Map chrome). */
const [mx, my] = [PANELS.Map[0] + MAP_TOKENS.offsetInPanel[0], PANELS.Map[1] + MAP_TOKENS.offsetInPanel[1]]
export const MAP_CANVAS: Box = [mx, my, MAP_TOKENS.viewport[0], MAP_TOKENS.viewport[1]]

/**
 * The header's status cluster (timestamp, NEXT chip, LIVE chip): reordered to end in the device battery slot after
 * both exports were made, so the goldens show it in its old order.
 */
export const HEADER_STATUS: Box = [920, 0, 680, 64]

/**
 * Masked from every comparison: the footer Button Legend (added in Figma after both exports, figma-history 021; the
 * exports have nothing between the end of the sources list (x≈735) and UPDATED (x≈1028), and the legend sits centred
 * there) and the header status cluster (HEADER_STATUS).
 */
export const MASKS: Box[] = [[740, 1155, 285, 45], HEADER_STATUS]

export interface Region {
  name: string
  box: Box
  /** boxes inside `box` that are not counted */
  exclude?: Box[]
}

export const REGIONS: Region[] = [
  { name: 'Header', box: PANELS.Header },
  { name: 'Map chrome', box: PANELS.Map, exclude: [MAP_CANVAS] },
  { name: 'Map canvas', box: MAP_CANVAS },
  { name: 'Conditions', box: PANELS.Conditions },
  { name: 'Tide', box: PANELS.Tide },
  { name: 'Week', box: PANELS.Week },
  { name: 'Todos', box: PANELS['Slot (Todos)'] },
  { name: 'Footer', box: PANELS.Footer },
  { name: 'Gutters', box: [0, 0, W, H], exclude: Object.values(PANELS) },
  { name: 'Overall', box: [0, 0, W, H] },
]

export interface RegionResult {
  name: string
  box: Box
  pixels: number
  diff: number
  pct: number
}

export interface GoldenReport {
  regions: RegionResult[]
  files: { render: string; golden: string; diff: string; report: string }
}

const inBox = (x: number, y: number, [bx, by, bw, bh]: Box) => x >= bx && x < bx + bw && y >= by && y < by + bh

/** Compare an RGBA render with a golden PNG (default: the main export); writes images and the report to outDir. */
export function compareWithGolden(renderRgba: Uint8Array, outDir = OUT_DIR, goldenPath = GOLDEN): GoldenReport {
  const golden = decodePng(fs.readFileSync(goldenPath))
  if (golden.width !== W || golden.height !== H) throw new Error(`golden is ${golden.width}×${golden.height}`)
  const a = snapToInks(renderRgba)
  const b = snapToInks(golden.rgba)
  // masked areas: copy the golden into the render so they never count
  for (const m of MASKS)
    for (let y = m[1]; y < m[1] + m[3]; y++)
      for (let x = m[0]; x < m[0] + m[2]; x++) {
        const i = (y * W + x) * 4
        for (let k = 0; k < 4; k++) a[i + k] = b[i + k]
      }
  const diffImg = new Uint8Array(W * H * 4)
  pixelmatch(a, b, diffImg, W, H, { threshold: 0.1, includeAA: true, alpha: 0.25, diffColor: [255, 0, 0], diffColorAlt: [0, 96, 255] })
  // a diff pixel is any pixel whose snapped inks differ (pixelmatch paints those red or blue)
  const isDiff = (i: number) => a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]
  const regions: RegionResult[] = REGIONS.map((r) => {
    let pixels = 0
    let diff = 0
    const [bx, by, bw, bh] = r.box
    for (let y = by; y < by + bh; y++)
      for (let x = bx; x < bx + bw; x++) {
        if (r.exclude?.some((e) => inBox(x, y, e))) continue
        pixels++
        if (isDiff((y * W + x) * 4)) diff++
      }
    return { name: r.name, box: r.box, pixels, diff, pct: pixels ? (100 * diff) / pixels : 0 }
  })
  fs.mkdirSync(outDir, { recursive: true })
  const files = {
    render: path.join(outDir, 'render.png'),
    golden: path.join(outDir, 'golden-snapped.png'),
    diff: path.join(outDir, 'diff.png'),
    report: path.join(outDir, 'report.txt'),
  }
  fs.writeFileSync(files.render, encodePng(W, H, renderRgba))
  fs.writeFileSync(files.golden, encodePng(W, H, b))
  fs.writeFileSync(files.diff, encodePng(W, H, diffImg))
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(regions, null, 1))
  fs.writeFileSync(files.report, formatReport(regions) + '\n')
  return { regions, files }
}

export function formatReport(regions: RegionResult[]): string {
  const rows = regions.map(
    (r) =>
      `${r.name.padEnd(12)} ${r.pct.toFixed(2).padStart(6)}%  ${String(r.diff).padStart(7)} / ${String(r.pixels).padEnd(8)} box ${r.box.join(',')}`,
  )
  return ['region        diff%     diff px / pixels', ...rows].join('\n')
}

export function loadSamplePayload(): RenderPayload {
  return JSON.parse(fs.readFileSync(SAMPLE, 'utf8')) as RenderPayload
}

/** Render the sample payload on the main frame and compare it with the golden. */
export async function runGolden(tpl?: DashboardTemplate): Promise<GoldenReport> {
  const t = tpl ?? (await DashboardTemplate.load())
  const { rgba } = await t.render(loadSamplePayload(), { themeId: 'main' })
  return compareWithGolden(rgba)
}

/**
 * Render the sample payload on Vibe 4 (model run) and compare it with the v04 export (out/template/model-run/). The
 * export predates the Button Legend too, so the same footer mask applies.
 */
export async function runModelRunGolden(tpl?: DashboardTemplate): Promise<GoldenReport> {
  const t = tpl ?? (await DashboardTemplate.load())
  const { rgba } = await t.render(loadSamplePayload(), { themeId: 'v4-model-run' })
  return compareWithGolden(rgba, path.join(OUT_DIR, 'model-run'), GOLDEN_MODEL_RUN)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const tpl = await DashboardTemplate.load()
  const rep = await runGolden(tpl)
  console.log('golden-dashboard-2026-12-11 (plain paper)\n' + formatReport(rep.regions))
  const mr = await runModelRunGolden(tpl)
  console.log('\nv04-model-run (themed: art + shadows)\n' + formatReport(mr.regions))
  console.log(`\nwrote ${rep.files.render}, ${rep.files.diff}, ${mr.files.render}`)
}
