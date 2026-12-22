// Render design mockups for review: the fixture payloads drawn in several themes, upright (1600×1200) and in the
// panel's simulated ink colours, with the battery slot filled in the way the display unit fills it. Each theme also
// gets a 4× crop of the header's status corner, where the small details live.
//
//   npm run mockups -- [--out out/mockups] [--themes main,c8-night-mode] [--battery 87] [--spot b67]
//
// Prints the written paths, one per line, so callers can open them.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { adapt, type WidgetPayload } from '../src/index'
import { DEFAULT_SPOT_ID, SPOT_IDS, type SpotId, type ThemeId } from '../src/contract/variants'
import { InkEncoder, INK_ORDER } from '../src/encode/InkEncoder'
import { encodeRgbPng } from '../src/encode/png'
import { drawBatteryLevel } from '../src/template/batterySlot'
import { DashboardTemplate } from '../src/template/DashboardTemplate'
import { isThemeId } from '../src/template/theme'
import { CANVAS } from '../src/template/tokens'

const FIXTURES = fileURLToPath(new URL('../../tests/fixtures/widgets/', import.meta.url))

/** Themes that cover the header's looks: plain, night (swapped inks), coded header fills, header over art. */
const DEFAULT_THEMES: readonly ThemeId[] = ['main', 'c8-night-mode', 'c1-coded-headers', 'v4-model-run']
/** Charge shown per theme when --battery is not given, so one run shows full, mid and low states. */
const SAMPLE_BATTERY = [87, 100, 15, 42]

/** The status corner of the header (landscape px) and how much the crop enlarges it. */
const CORNER = { x: 1000, y: 0, w: 600, h: 64 } as const
const CORNER_SCALE = 4

async function readFixture(name: string): Promise<WidgetPayload> {
  return JSON.parse(await readFile(path.join(FIXTURES, name), 'utf8')) as WidgetPayload
}

/** Nearest-neighbour crop and enlarge of packed RGB. */
function cropScaled(rgb: Uint8Array, width: number, box: typeof CORNER, scale: number): Uint8Array {
  const out = new Uint8Array(box.w * scale * box.h * scale * 3)
  let o = 0
  for (let y = 0; y < box.h * scale; y++) {
    for (let x = 0; x < box.w * scale; x++, o += 3) {
      const i = ((box.y + Math.floor(y / scale)) * width + box.x + Math.floor(x / scale)) * 3
      out.set(rgb.subarray(i, i + 3), o)
    }
  }
  return out
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: 'out/mockups' },
      themes: { type: 'string' },
      battery: { type: 'string' },
      spot: { type: 'string', default: DEFAULT_SPOT_ID },
    },
  })
  const themes = values.themes ? values.themes.split(',').map((t) => t.trim()) : [...DEFAULT_THEMES]
  for (const t of themes) if (!isThemeId(t)) throw new Error(`unknown theme id ${JSON.stringify(t)}`)
  const battery = values.battery === undefined ? null : Number(values.battery)
  if (battery !== null && !Number.isFinite(battery)) throw new Error(`--battery: not a number: ${values.battery}`)

  const spot = values.spot as SpotId
  if (!SPOT_IDS.includes(spot)) throw new Error(`--spot: one of ${SPOT_IDS.join(', ')}, got ${values.spot}`)

  const surf = await readFixture('surf.json')
  const todos = await readFixture('todos.json')
  const payload = adapt({ surf, todos, now: new Date(surf.generated_at), timeZone: 'America/New_York', spot })

  const template = await DashboardTemplate.load()
  const encoder = InkEncoder.fromDefaultTokens()
  const { width: W, height: H } = CANVAS
  const out = path.resolve(values.out)
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })

  const written: string[] = []
  for (const [n, themeId] of (themes as ThemeId[]).entries()) {
    const img = await template.render(payload, { themeId })
    const indices = encoder.snap(img.rgba, W, H, { premultiplied: true })
    const level = battery ?? SAMPLE_BATTERY[n % SAMPLE_BATTERY.length]
    drawBatteryLevel(level, (x, y, ink) => {
      indices[y * W + x] = INK_ORDER.indexOf(ink)
    })

    // simulated colours: what the physical panel looks like, rather than the driver's pure RGB
    const rgb = new Uint8Array(W * H * 3)
    for (let p = 0; p < indices.length; p++) rgb.set(encoder.simPalette.subarray(indices[p] * 3, indices[p] * 3 + 3), p * 3)

    const base = `${String(n + 1).padStart(2, '0')}-${spot}-${themeId}-battery-${level}`
    const full = path.join(out, `${base}.png`)
    const corner = path.join(out, `${base}-corner.png`)
    await writeFile(full, encodeRgbPng(rgb, W, H))
    await writeFile(corner, encodeRgbPng(cropScaled(rgb, W, CORNER, CORNER_SCALE), CORNER.w * CORNER_SCALE, CORNER.h * CORNER_SCALE))
    written.push(full, corner)
  }
  for (const f of written) console.log(f)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
