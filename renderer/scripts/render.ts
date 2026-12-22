// Render a surf widget payload to the display PNG, for looking at locally.
//
//   npm run render -- ../tests/fixtures/widgets/surf.json [out.png] [--todos todos.json] [--now ISO] [--tz Zone] [--spot b67]
//
// Writes the 1200×1600 frame (default out/frame.png) and the adapted render payload beside it (<out>.payload.json),
// then prints timings. --now sets the render clock (default: the surf payload's generated_at), so the same command
// shows the day view, or with an overnight --now, the dawn view.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { SPOT_IDS, type SpotId } from '../src/contract/variants'
import { adapt, FrameRenderer, type WidgetPayload } from '../src/index'

const USAGE =
  'usage: npm run render -- <surf.json> [out.png] [--todos todos.json] [--now ISO-8601] [--tz America/New_York] [--spot b90|b67]'

async function readPayload(file: string | undefined): Promise<WidgetPayload | null> {
  return file ? (JSON.parse(await readFile(file, 'utf8')) as WidgetPayload) : null
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      todos: { type: 'string' },
      now: { type: 'string' },
      tz: { type: 'string', default: 'America/New_York' },
      spot: { type: 'string' },
    },
  })
  const [surfFile, outArg] = positionals
  if (!surfFile) throw new Error(USAGE)
  const surf = await readPayload(surfFile)
  const now = new Date(values.now ?? surf?.generated_at ?? Date.now())
  if (Number.isNaN(now.getTime())) throw new Error(`--now: not a timestamp: ${values.now}`)
  const spot = values.spot as SpotId | undefined
  if (spot !== undefined && !SPOT_IDS.includes(spot)) throw new Error(`--spot: one of ${SPOT_IDS.join(', ')}`)
  const out = path.resolve(outArg ?? 'out/frame.png')

  const t0 = performance.now()
  const renderer = await FrameRenderer.load()
  const t1 = performance.now()
  const payload = adapt({ surf, todos: await readPayload(values.todos), now, timeZone: values.tz, spot })
  const png = await renderer.render(payload)
  const t2 = performance.now()

  await mkdir(path.dirname(out), { recursive: true })
  await writeFile(out, png)
  await writeFile(out.replace(/\.png$/, '') + '.payload.json', `${JSON.stringify(payload, null, 2)}\n`)
  console.log(`load ${Math.round(t1 - t0)} ms, adapt + render ${Math.round(t2 - t1)} ms, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`)
  console.log(`wrote ${out}`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
