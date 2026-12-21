// Render the sample payload in every registry theme: out/themes/<id>.png, out/themes/picture-<id>.png for themes
// with a picture, and downscaled contact sheets out/themes/sheet.png (dashboards) and out/themes/pictures.png
// (picture views), 5 columns, labelled. Reports render time
// per theme: wall-clock ms and process CPU ms (on a loaded machine the wall clock mostly measures the scheduler).
// With `passes: 2` the reported pass is the second, so every cache (art data URIs, canvases) is warm.
//
// Run it through vitest (test/template/themes.test.ts) or directly:  npx tsx test/template/themesHarness.ts

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../src/contract/payload'
import { THEME_IDS, type ThemeId } from '../../src/contract/variants'
import { DashboardTemplate } from '../../src/template/DashboardTemplate'
import { encodePng, rasterizeSvg } from '../../src/template/raster'
import { themeSpec } from '../../src/template/theme'
import { INK } from '../../src/template/tokens'
import { loadSamplePayload, REPO } from './goldenHarness'

export const THEMES_OUT = path.join(REPO, 'out/themes')

export interface ThemeRender {
  id: ThemeId
  rgba: Uint8Array
  /** wall-clock ms of the reported render */
  ms: number
  /** CPU ms (user + system) of the reported render */
  cpuMs: number
}

const THUMB = { w: 400, h: 300, gap: 24, label: 30, cols: 5 } as const

/** Contact sheet as SVG: each render as an embedded PNG scaled to 400×300 with its id above it. */
export function contactSheetSvg(items: ReadonlyArray<{ id: string; png: Buffer }>): string {
  const rows = Math.ceil(items.length / THUMB.cols)
  const W = THUMB.cols * THUMB.w + (THUMB.cols + 1) * THUMB.gap
  const H = rows * (THUMB.h + THUMB.label) + (rows + 1) * THUMB.gap
  const cells = items.map((it, i) => {
    const x = THUMB.gap + (i % THUMB.cols) * (THUMB.w + THUMB.gap)
    const y = THUMB.gap + Math.floor(i / THUMB.cols) * (THUMB.h + THUMB.label + THUMB.gap)
    const label = it.id.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    return (
      `<text x="${x}" y="${y + 20}" font-family="Silkscreen" font-size="16" fill="${INK.black}">${label}</text>` +
      `<image x="${x}" y="${y + THUMB.label}" width="${THUMB.w}" height="${THUMB.h}" href="data:image/png;base64,${it.png.toString('base64')}"/>` +
      `<rect x="${x - 0.5}" y="${y + THUMB.label - 0.5}" width="${THUMB.w + 1}" height="${THUMB.h + 1}" fill="none" stroke="${INK.black}"/>`
    )
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#FFFFFF"/>${cells.join('')}</svg>`
}

/** Render every theme, write the PNGs, the pictures and the sheet. */
export async function renderAllThemes(
  tpl?: DashboardTemplate,
  payload: RenderPayload = loadSamplePayload(),
  opts: { passes?: 1 | 2 } = {},
): Promise<ThemeRender[]> {
  const t = tpl ?? (await DashboardTemplate.load())
  fs.mkdirSync(THEMES_OUT, { recursive: true })
  const out: ThemeRender[] = []
  for (const id of THEME_IDS) {
    if (opts.passes === 2) await t.render(payload, { themeId: id })
    const c0 = process.cpuUsage()
    const t0 = performance.now()
    const { rgba } = await t.render(payload, { themeId: id })
    const ms = performance.now() - t0
    const c = process.cpuUsage(c0)
    out.push({ id, rgba, ms, cpuMs: (c.user + c.system) / 1000 })
  }
  const items: Array<{ id: string; png: Buffer }> = []
  const pictures: Array<{ id: string; png: Buffer }> = []
  for (const r of out) {
    const png = encodePng(1600, 1200, r.rgba)
    fs.writeFileSync(path.join(THEMES_OUT, `${r.id}.png`), png)
    items.push({ id: r.id, png })
    if (themeSpec(r.id).hasPicture) {
      const pic = encodePng(1600, 1200, (await t.renderPicture(r.id)).rgba)
      fs.writeFileSync(path.join(THEMES_OUT, `picture-${r.id}.png`), pic)
      pictures.push({ id: r.id, png: pic })
    }
  }
  fs.writeFileSync(path.join(THEMES_OUT, 'sheet.png'), rasterizeSvg(contactSheetSvg(items), t.fonts).png)
  fs.writeFileSync(path.join(THEMES_OUT, 'pictures.png'), rasterizeSvg(contactSheetSvg(pictures), t.fonts).png)
  return out
}

export function formatTimings(rs: readonly ThemeRender[]): string {
  const row = (name: string, ms: number, cpu: number) => `${name.padEnd(20)} ${ms.toFixed(0).padStart(6)} ms wall ${cpu.toFixed(0).padStart(6)} ms cpu`
  const sorted = (k: 'ms' | 'cpuMs') => rs.map((r) => r[k]).sort((a, b) => a - b)
  const median = (k: 'ms' | 'cpuMs') => sorted(k)[Math.floor(rs.length / 2)]!
  return [...rs.map((r) => row(r.id, r.ms, r.cpuMs)), row('median', median('ms'), median('cpuMs'))].join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const rs = await renderAllThemes(undefined, undefined, { passes: 2 })
  console.log(formatTimings(rs))
  console.log(`\nwrote ${THEMES_OUT}/<id>.png, picture-<id>.png, sheet.png and pictures.png`)
}
