import { describe, expect, it } from 'vitest'
import type { FrameInput } from '../../src/index.js'
import { createHandler, type HandlerDeps, staleWidgets } from '../../src/lambda/handler.js'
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
const echoAdapt = (input: FrameInput) => ({ surf: input.surf, todos: input.todos, timeZone: input.timeZone })

interface Harness {
  store: MemoryStore
  rendered: unknown[]
  logs: Array<{ level: LogLevel; msg: string; fields?: Record<string, unknown> }>
  run: (now?: Date) => Promise<Record<string, boolean>>
}

function harness(overrides: HandlerDeps = {}, store = new MemoryStore()): Harness {
  const rendered: unknown[] = []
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
      render: async (payload) => {
        rendered.push(payload)
        return fakePng(1200, 1600, rendered.length)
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
  it('publishes both audiences and records what each frame was rendered from', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })

    expect(await h.run()).toEqual({ device: true, public: true })

    for (const audience of ['device', 'public']) {
      const manifest = h.store.json(`display/${audience}/frame.json`)
      expect(manifest).toMatchObject({ width: 1200, height: 1600, rendered_at: '2026-12-21T15:00:00+00:00' })
      expect(manifest.sha256).toBe(sha256Hex(h.store.objects.get(`display/${audience}/latest.png`)!.body))
      expect(h.store.json(`render-state/${audience}.json`)).toMatchObject({ sha256: manifest.sha256 })
    }
  })

  it('renders once when the audiences see the same input', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })

    await h.run()

    expect(h.rendered).toHaveLength(1)
  })

  it('redacts todos for the public frame only, before rendering', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}), todos: envelope('todos', TODOS) })

    await h.run()

    expect(h.rendered).toHaveLength(2)
    const [device, pub] = h.rendered as Array<{ todos: { data: unknown } }>
    expect(device.todos.data).toEqual(TODOS)
    expect(pub.todos.data).toEqual({ count: 1 })
    expect(JSON.stringify(pub)).not.toContain('passport')
  })

  it('skips rendering when the input is unchanged and only refreshes the heartbeat', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })
    await h.run()
    const png = h.store.text('display/device/latest.png')
    h.store.puts.length = 0

    const later = new Date('2026-12-21T15:02:00Z')
    expect(await h.run(later)).toEqual({ device: false, public: false })

    expect(h.rendered).toHaveLength(1)
    expect(h.store.puts).toEqual(['display/device/frame.json', 'display/public/frame.json'])
    expect(h.store.text('display/device/latest.png')).toBe(png)
    expect(h.store.json('display/device/frame.json')).toMatchObject({
      generated_at: '2026-12-21T15:00:00+00:00',
      rendered_at: '2026-12-21T15:02:00+00:00',
    })
  })

  it('re-renders when the input changes', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', { spots: [] }) })
    await h.run()

    await seed(h.store, { surf: envelope('surf', { spots: [{ id: 'b90' }] }, '2026-12-21T15:30:00+00:00') })
    expect(await h.run(new Date('2026-12-21T15:32:00Z'))).toEqual({ device: true, public: true })
    expect(h.rendered).toHaveLength(2)
  })

  it('re-renders when the renderer version changes', async () => {
    const store = new MemoryStore()
    await seed(store, { surf: envelope('surf', {}) })
    await harness({}, store).run()

    const next = harness({ rendererVersion: async () => 'next-renderer' }, store)
    await next.run()

    expect(next.rendered).toHaveLength(1)
  })

  it('re-renders when the published frame no longer matches the recorded state', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}) })
    await h.run()
    const manifest = h.store.json('display/public/frame.json')
    await h.store.put('display/public/frame.json', JSON.stringify({ ...manifest, sha256: 'f'.repeat(64) }), {
      contentType: 'application/json',
    })

    expect(await h.run()).toEqual({ device: false, public: true })
  })

  it('renders without a malformed payload instead of failing', async () => {
    const h = harness()
    await seed(h.store, { surf: '{not json', todos: envelope('todos', TODOS) })

    expect(await h.run()).toEqual({ device: true, public: true })

    expect((h.rendered[0] as { surf: unknown }).surf).toBeNull()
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

  it('reports stale widgets in its log', async () => {
    const h = harness()
    await seed(h.store, { surf: envelope('surf', {}, '2026-12-21T09:00:00+00:00') })

    await h.run()

    const done = h.logs.find((l) => l.msg === 'render complete')
    expect(done?.fields?.stale).toEqual(['surf'])
    expect(done?.fields?.missing).toEqual(['todos'])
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
    expect(await h.run()).toEqual({ device: true, public: true })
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
