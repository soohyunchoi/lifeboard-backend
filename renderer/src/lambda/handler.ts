// Render function: turns the latest widget payloads into the frames on screen.
//
// Every scheduled run reads the widget payloads, adapts them into the dashboard's
// render payload, and publishes one frame per audience: the full frame for the
// physical display, and a redacted one for the public website. Rendering is the
// only expensive step, so a run whose render input is unchanged since the last
// published frame skips it and only refreshes the manifest heartbeat.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { adapt as adaptFrame, type FrameInput, FrameRenderer, type RenderPayload } from '../index.js'
import { configFromEnv, type FrameWidget, type RenderConfig } from './config.js'
import { parseWidgetPayload, payloadGeneratedAt, type WidgetPayload } from './contract.js'
import { errorFields, jsonLogger, type Logger } from './log.js'
import { publishFrame, readManifest, touchManifest } from './publish.js'
import { redactForPublic } from './redaction.js'
import { inputFingerprint, RENDER_STATE_VERSION, readRenderState, treeSha256, writeRenderState } from './renderState.js'
import { AUDIENCES, type Audience, type BlobStore, storeFromEnv, widgetKey } from './storage.js'

export interface FrameRendererLike {
  render(payload: RenderPayload): Promise<Buffer>
}

/** Per audience: whether its published image changed this run. */
export type RenderResult = Record<Audience, boolean>

export interface LambdaContextLike {
  awsRequestId?: string
}

/** Injectable collaborators; each defaults to the production implementation. */
export interface HandlerDeps {
  env?: NodeJS.ProcessEnv
  store?: BlobStore
  now?: () => Date
  log?: Logger
  adapt?: (input: FrameInput) => RenderPayload
  loadRenderer?: () => Promise<FrameRendererLike>
  /** Identifies the renderer's code and assets; part of the render-input fingerprint. */
  rendererVersion?: () => Promise<string>
}

/**
 * The files whose contents determine the rendered pixels. In the deployed bundle
 * that is the whole task root (bundled code, native rasterizer, assets); when run
 * from source, the renderer's sources, assets, and locked dependency versions.
 */
export function rendererVersionRoots(moduleFile: string = fileURLToPath(import.meta.url)): string[] {
  const dir = path.dirname(moduleFile)
  if (!moduleFile.endsWith('.ts')) return [dir]
  const packageRoot = path.resolve(dir, '..', '..')
  return [path.join(packageRoot, 'src'), path.join(packageRoot, 'assets'), path.join(packageRoot, 'package-lock.json')]
}

async function defaultRendererVersion(env: NodeJS.ProcessEnv): Promise<string> {
  return env.RENDERER_VERSION?.trim() || treeSha256(rendererVersionRoots())
}

async function readPayload(store: BlobStore, widget: FrameWidget, log: Logger): Promise<WidgetPayload | null> {
  const raw = await store.get(widgetKey(widget))
  if (raw === null) return null
  try {
    return parseWidgetPayload(raw)
  } catch (error) {
    // A malformed or newer-schema payload is shown as missing, not fatal, so one
    // bad widget cannot blank the whole screen.
    log('error', 'unreadable widget payload; rendering without it', { widget, error: errorFields(error) })
    return null
  }
}

/** Widgets whose payload is older than their configured threshold. */
export function staleWidgets(
  payloads: Partial<Record<FrameWidget, WidgetPayload | null>>,
  staleAfterSeconds: Record<string, number>,
  now: Date,
): FrameWidget[] {
  return (Object.keys(payloads) as FrameWidget[]).filter((name) => {
    const payload = payloads[name]
    const limit = staleAfterSeconds[name]
    if (!payload || limit === undefined) return false
    return (now.getTime() - payloadGeneratedAt(payload).getTime()) / 1000 > limit
  })
}

/** What one audience may see. Redaction happens here, before anything is drawn. */
export function frameInput(
  audience: Audience,
  payloads: Partial<Record<FrameWidget, WidgetPayload | null>>,
  now: Date,
  cfg: RenderConfig,
): FrameInput {
  const todos = payloads.todos ?? null
  return {
    surf: payloads.surf ?? null,
    todos: todos && audience === 'public' ? redactForPublic(todos) : todos,
    now,
    timeZone: cfg.timeZone,
  }
}

/** Build a handler; `handler` below is the production instance. */
export function createHandler(deps: HandlerDeps = {}) {
  const adapt = deps.adapt ?? adaptFrame
  // Fonts, assets, and the renderer version are loaded once per container.
  let renderer: Promise<FrameRendererLike> | undefined
  let version: Promise<string> | undefined
  let store: BlobStore | undefined

  const getRenderer = (): Promise<FrameRendererLike> => {
    if (!renderer) {
      renderer = (deps.loadRenderer ?? (() => FrameRenderer.load()))()
      renderer.catch(() => (renderer = undefined)) // retry on the next invocation
    }
    return renderer
  }

  const getVersion = (env: NodeJS.ProcessEnv): Promise<string> => {
    if (!version) {
      version = (deps.rendererVersion ?? (() => defaultRendererVersion(env)))()
      version.catch(() => (version = undefined))
    }
    return version
  }

  return async function handler(_event?: unknown, context?: LambdaContextLike): Promise<RenderResult> {
    const started = Date.now()
    const env = deps.env ?? process.env
    const cfg = configFromEnv(env)
    const log = deps.log ?? jsonLogger({ requestId: context?.awsRequestId }, cfg.logLevel)
    const now = (deps.now ?? (() => new Date()))()
    store ??= deps.store ?? storeFromEnv(env)
    const blobs = store
    const rendererVersion = await getVersion(env)

    const payloads: Partial<Record<FrameWidget, WidgetPayload | null>> = Object.fromEntries(
      await Promise.all(cfg.widgets.map(async (w) => [w, await readPayload(blobs, w, log)] as const)),
    )
    const missing = cfg.widgets.filter((w) => !payloads[w])
    const stale = staleWidgets(payloads, cfg.staleAfterSeconds, now)
    if (stale.length) log('warn', 'stale widget payloads; their widgets may have stopped publishing', { stale })

    // Device and public input are often identical (no private data to redact), so
    // one render can serve both.
    const rendered = new Map<string, Promise<Buffer>>()
    const result = {} as RenderResult
    const audiences: Record<string, unknown> = {}

    for (const audience of AUDIENCES) {
      const payload = adapt(frameInput(audience, payloads, now, cfg))
      const fingerprint = inputFingerprint(payload, rendererVersion)
      const [state, manifest] = await Promise.all([
        readRenderState(blobs, audience),
        readManifest(blobs, audience).catch((error: unknown) => {
          log('warn', 'unreadable frame manifest; replacing it', { audience, error: errorFields(error) })
          return null
        }),
      ])

      if (state && manifest && state.fingerprint === fingerprint && state.sha256 === manifest.sha256) {
        await touchManifest(blobs, audience, manifest, now)
        result[audience] = false
        audiences[audience] = { rendered: false, changed: false }
        continue
      }

      const renderStarted = Date.now()
      let png = rendered.get(fingerprint)
      const reused = png !== undefined
      if (!png) {
        png = getRenderer().then((r) => r.render(payload))
        rendered.set(fingerprint, png)
      }
      const image = await png
      const renderMs = reused ? 0 : Date.now() - renderStarted

      // State is written last: if anything before it fails, the next run renders again.
      const published = await publishFrame(blobs, audience, image, now, manifest)
      const sha256 = published.manifest.sha256
      await writeRenderState(blobs, audience, { version: RENDER_STATE_VERSION, fingerprint, sha256 })
      result[audience] = published.changed
      audiences[audience] = {
        rendered: !reused,
        changed: published.changed,
        renderMs,
        bytes: image.length,
        sha256,
      }
    }

    log('info', 'render complete', { ms: Date.now() - started, audiences, missing, stale })
    return result
  }
}

export const handler = createHandler()
