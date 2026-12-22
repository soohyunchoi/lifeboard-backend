// Remembers what each audience's frame of each spot was rendered from, so a run whose input is
// unchanged can skip rendering entirely and only refresh the manifest heartbeat.
//
// The fingerprint covers the adapted render payload (everything the template draws
// from) and the renderer version (its code and assets). Rendering is deterministic
// in those two, so equal fingerprints mean an identical PNG.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { SpotId } from '../contract/variants.js'
import { type Audience, type BlobStore, renderStateKey } from './storage.js'

export const RENDER_STATE_VERSION = 1

export interface RenderState {
  version: number
  /** Fingerprint of the input the current frame was rendered from. */
  fingerprint: string
  /** SHA-256 of the PNG that input produced; must match the live manifest. */
  sha256: string
}

/** JSON with object keys sorted at every level, so equal values hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v
    const sorted: Record<string, unknown> = {}
    for (const k of Object.keys(v).sort()) sorted[k] = (v as Record<string, unknown>)[k]
    return sorted
  })
}

export function inputFingerprint(payload: unknown, rendererVersion: string): string {
  return createHash('sha256')
    .update(canonicalJson({ renderer: rendererVersion, payload }))
    .digest('hex')
}

export async function readRenderState(store: BlobStore, audience: Audience, spot: SpotId): Promise<RenderState | null> {
  const raw = await store.get(renderStateKey(audience, spot))
  if (raw === null) return null
  try {
    const doc = JSON.parse(raw.toString()) as Partial<RenderState>
    if (doc.version !== RENDER_STATE_VERSION || typeof doc.fingerprint !== 'string' || typeof doc.sha256 !== 'string') {
      return null
    }
    return { version: doc.version, fingerprint: doc.fingerprint, sha256: doc.sha256 }
  } catch {
    // Bookkeeping only: a corrupt state costs one extra render, never a failed run.
    return null
  }
}

export async function writeRenderState(
  store: BlobStore,
  audience: Audience,
  spot: SpotId,
  state: RenderState,
): Promise<void> {
  await store.put(renderStateKey(audience, spot), JSON.stringify(state), { contentType: 'application/json' })
}

async function listFiles(root: string): Promise<string[]> {
  const info = await stat(root)
  if (info.isFile()) return [root]
  const entries = await readdir(root, { withFileTypes: true, recursive: true })
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort()
}

/**
 * SHA-256 over the relative paths and contents of every file under `roots`
 * (files or directories). Used as the renderer version: any change to the code or
 * assets that draw the frame yields a new value and forces a re-render.
 */
export async function treeSha256(roots: readonly string[]): Promise<string> {
  const hash = createHash('sha256')
  for (const root of roots) {
    for (const file of await listFiles(root)) {
      hash.update(`${path.relative(path.dirname(root), file)}\0`)
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
      hash.update('\0')
    }
  }
  return hash.digest('hex')
}
