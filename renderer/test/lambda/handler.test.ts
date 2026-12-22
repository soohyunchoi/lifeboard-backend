import { describe, expect, it } from 'vitest'
import type { FrameInput } from '../../src/index.js'
import { createHandler, type HandlerDeps, type RenderResult, staleWidgets } from '../../src/lambda/handler.js'
import { type LogLevel, silentLogger } from '../../src/lambda/log.js'
import { sha256Hex } from '../../src/lambda/publish.js'
import { fakePng, MemoryStore } from './memoryStore.js'

const ENV = {
  WIDGETS: 'todos,subway,surf',
  STALE_AFTER_SECONDS: '{"todos":900,"subway":360,"surf":10800}',
  TIMEZONE: 'America/New_York',
}
const T0 = new Date('2026-12-21T15:00:00Z')

const envelope = (widget: string, data: Record<string, unknown>, generatedAt = '2026-12-21T14:30:00+00:00') =>
  JSON.stringify({ schema_version: 1, widget, generated_at: generatedAt, data })

const TODOS = { items: [{ title: 'Renew passport', due: '2026-12-21' }] }

/** A stand-in for adapt(): exposes exactly what reached it, so tests can assert on inputs. */
const echoAdapt = (input: FrameInput) => ({
  surf: input.surf,
  todos: input.todos,
  timeZone: input.timeZone,
  spot: { id: input.spot, short: input.spot?.toUpperCase(), name: `SPOT ${input.spot}` },
})

const ALL = (changed: boolean) => ({ b90: changed, b67: changed })

/** Every manifest the run publishes, in publish order. */
const MANIFESTS = [
  'display/device/spots/b90/frame.json',
  'display/device/frame.json',
  'display/device/spots/b67/frame.json',
  'display/public/spots/b90/frame.json',
  'display/public/frame.json',
  'display/public/spots/b67/frame.json',
]

interface Harness {
  store: MemoryStore
  rendered: Array<ReturnType<typeof echoAdapt>>
  logs: Array<{ level: LogLevel; msg: string; fields?: Record<string, unknown> }>
  run: (now?: Date) => Promise<RenderResult>
}

function harness(overrides: HandlerDeps = {}, store = new MemoryStore()): Harness {
  const rendered: Harness['rendered'] = []
  const logs: Harness['logs'] = []
  let clock = T0
  const handler = createHandler({
    env: ENV,
    store,
    now: () => clock,
    log: (level, msg, fields) => logs.push({ level, msg, fields }),
    adapt: echoAdapt as unknown as HandlerDeps['adapt'],
    rendererVersion: async () => 'test-renderer',
    loadRenderer: async () => ({
      // deterministic like the real renderer: the same payload always gives the same image
      render: async (payload) => {
        rendered.push(payload as unknown as ReturnType<typeof echoAdapt>)
        return fakePng(1200, 1600, Number.parseInt(sha256Hex(JSON.stringify(payload)).slice(0, 8), 16))
      },
    }),
    ...overrides,
  })
  return {
    store,
    rendered,
    logs,
    run: (now = T0) => {
      clock = now
      return handler()
    },
  }
}

async function seed(store: MemoryStore, widgets: Record<string, string>) {
  for (const [name, body] of Object.entries(widgets)) {
    await store.put(`widgets/${name}.json`, body, { contentType: 'application/json' })
  }
}

describe('render handler', () => {
  it('publishes every spot for both audiences and records what each frame was rendered from', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })

    expect(await h.run()).toEqual({ device: ALL(true), public: ALL(true) })

    for (const audience of ['device', 'public']) {
      for (const spot of ['b90', 'b67']) {
        const manifest = h.store.json(`display/${audience}/spots/${spot}/frame.json`)
        expect(manifest).toMatchObject({ width: 1200, height: 1600, rendered_at: '2026-12-21T15:00:00+00:00' })
        expect(manifest.sha256).toBe(sha256Hex(h.store.objects.get(`display/${audience}/spots/${spot}/latest.png`)!.body))
        expect(h.store.json(`render-state/${audience}/${spot}.json`)).toMatchObject({ sha256: manifest.sha256 })
      }
    }
  })

  it('draws each spot from its own adapted payload', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}) })

    await h.run()

    expect(h.rendered.map((p) => p.spot.id)).toEqual(['b90', 'b67'])
    const device = (spot: string) => h.store.json(`display/device/spots/${spot}/frame.json`).sha256
    expect(device('b90')).not.toBe(device('b67'))
  })

  it('also publishes the default spot at the original unscoped paths', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}) })

    await h.run()

    for (const audience of ['device', 'public']) {
      const legacy = h.store.json(`display/${audience}/frame.json`)
      expect(legacy.sha256).toBe(h.store.json(`display/${audience}/spots/b90/frame.json`).sha256)
      expect(sha256Hex(h.store.objects.get(`display/${audience}/latest.png`)!.body)).toBe(legacy.sha256)
    }
  })

  it('writes a spot index per audience, and only when it changes', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}) })
    await h.run()

    expect(h.store.json('display/public/spots.json')).toEqual({
      schema_version: 1,
      default: 'b90',
      spots: [
        { id: 'b90', short: 'B90', name: 'SPOT b90', manifest: 'spots/b90/frame.json' },
        { id: 'b67', short: 'B67', name: 'SPOT b67', manifest: 'spots/b67/frame.json' },
      ],
    })
    h.store.puts.length = 0
    await h.run(new Date('2026-12-21T15:10:00Z'))

    expect(h.store.puts.filter((k) => k.endsWith('spots.json'))).toEqual([])
  })

  it('renders once per distinct input when the audiences see the same thing', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })

    await h.run()

    expect(h.rendered).toHaveLength(2)
  })

  it('redacts todos for the public frames only, before rendering', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}), todos: envelope('todos', TODOS) })

    await h.run()

    expect(h.rendered).toHaveLength(4)
    const [device, , pub] = h.rendered as Array<{ todos: { data: unknown } }>
    expect(device.todos.data).toEqual(TODOS)
    expect(pub.todos.data).toEqual({ count: 1 })
    for (const p of h.rendered.slice(2)) expect(JSON.stringify(p)).not.toContain('passport')
  })

  it('skips rendering when the input is unchanged and refreshes heartbeats only when due', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })
    await h.run()
    const png = h.store.text('display/device/latest.png')
    h.store.puts.length = 0

    // the next run, 2 minutes on: nothing changed and every heartbeat is fresh, so nothing is written
    expect(await h.run(new Date('2026-12-21T15:02:00Z'))).toEqual({ device: ALL(false), public: ALL(false) })
    expect(h.store.puts).toEqual([])

    // once the heartbeat interval has passed, every manifest's rendered_at is rewritten, and nothing else
    await h.run(new Date('2026-12-21T15:06:00Z'))
    expect(h.store.puts).toEqual(MANIFESTS)
    expect(h.rendered).toHaveLength(2)
    expect(h.store.text('display/device/latest.png')).toBe(png)
    expect(h.store.json('display/device/frame.json')).toMatchObject({
      generated_at: '2026-12-21T15:00:00+00:00',
      rendered_at: '2026-12-21T15:06:00+00:00',
    })
  })

  it('re-renders when the input changes', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })
    await h.run()

    await seed(h.store, { surf: envelope('surf', { spots: [{ id: 'b90' }] }, '2026-12-21T15:30:00+00:00') })
    expect(await h.run(new Date('2026-12-21T15:32:00Z'))).toEqual({ device: ALL(true), public: ALL(true) })
    expect(h.rendered).toHaveLength(4)
  })

  it('re-renders when the renderer version changes', async () => {
    const store = new MemoryStore()
    await seed(store, { surf: envelope('surf', {}) })
    await harness({}, store).run()

    const next = harness({ rendererVersion: async () => 'next-renderer' }, store)
    await next.run()

    expect(next.rendered).toHaveLength(2)
  })

  it('re-publishes a frame whose published copy no longer matches the recorded state', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}) })
    await h.run()
    const manifest = h.store.json('display/public/frame.json')
    await h.store.put('display/public/frame.json', JSON.stringify({ ...manifest, sha256: 'f'.repeat(64) }), {
      contentType: 'application/json',
    })

    expect(await h.run()).toEqual({ device: ALL(false), public: { b90: true, b67: false } })
    expect(h.store.json('display/public/frame.json').sha256).toBe(manifest.sha256)
  })

  it('renders without a malformed payload instead of failing', async () => {
    const h = harness()
    await seed(h.store, { surf: '{not json', todos: envelope('todos', TODOS) })

    expect(await h.run()).toEqual({ device: ALL(true), public: ALL(true) })

    expect(h.rendered[0].surf).toBeNull()
    expect(h.logs.some((l) => l.level === 'error' && l.fields?.widget === 'surf')).toBe(true)
  })

  it('does not read widgets the frame does not show', async () => {
    const h = harness()
    await h.run()

    expect(h.store.gets.filter((k) => k.startsWith('widgets/')).sort()).toEqual([
      'widgets/surf.json',
      'widgets/todos.json',
    ])
  })

  it('reports stale widgets and every frame in its log', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}, '2026-12-21T09:00:00+00:00') })

    await h.run()

    const done = h.logs.find((l) => l.msg === 'render complete')
    expect(done?.fields?.stale).toEqual(['surf'])
    expect(done?.fields?.missing).toEqual(['todos'])
    expect(Object.keys(done?.fields?.frames as object)).toEqual(['device/b90', 'device/b67', 'public/b90', 'public/b67'])
  })

  it('retries loading the renderer after a failed load', async () => {
    let attempts = 0
    const h = harness({
      loadRenderer: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('fonts missing')
        return { render: async () => fakePng(1200, 1600) }
      },
      log: silentLogger,
    })

    await expect(h.run()).rejects.toThrow('fonts missing')
    expect(await h.run()).toEqual({ device: ALL(true), public: ALL(true) })
  })
})

describe('staleWidgets', () => {
  it('flags payloads older than their threshold', () => {
    const payload = (generated_at: string) =>
      ({ schema_version: 1, widget: 'surf', generated_at, data: {} }) as Parameters<typeof staleWidgets>[0]['surf']

    expect(
      staleWidgets(
        { surf: payload('2026-12-21T11:59:59+00:00'), todos: payload('2026-12-21T14:59:00+00:00') },
        { surf: 10800, todos: 900 },
        T0,
      ),
    ).toEqual(['surf'])
  })
})
