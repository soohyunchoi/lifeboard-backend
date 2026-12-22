// Writes rendered frames and their manifests to the store, following the
// polling protocol in docs/display-contract.md.

import { createHash } from 'node:crypto'
import {
  FRAME_IMAGE_NAME,
  FRAME_SCHEMA_VERSION,
  type FrameManifest,
  formatPythonUtc,
  manifestToJson,
  PALETTE_NAME,
  parseManifest,
} from './contract.js'
import type { SpotId } from '../contract/variants.js'
import { type Audience, type BlobStore, type FrameSlot, frameImageKey, frameManifestKey, spotIndexKey } from './storage.js'

// The device and simulator poll the manifest and fetch the PNG by hash, so the
// manifest must be short-lived. The device may also fetch the PNG without a hash,
// so it cannot be cached for long either.
export const MANIFEST_CACHE_CONTROL = 'max-age=15'
export const IMAGE_CACHE_CONTROL = 'max-age=60'

/**
 * How stale an unchanged manifest's `rendered_at` may get before a run rewrites it. Clients treat a heartbeat older
 * than about 10 minutes as a stalled backend, so this keeps every manifest well inside that while rewriting each one
 * only every third run (the renderer runs every 2 minutes), not on every run.
 */
export const HEARTBEAT_INTERVAL_MS = 6 * 60_000

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

/** Width and height from a PNG's IHDR chunk. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('not a PNG image')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

export async function readManifest(store: BlobStore, slot: FrameSlot): Promise<FrameManifest | null> {
  const raw = await store.get(frameManifestKey(slot))
  return raw === null ? null : parseManifest(raw)
}

async function writeManifest(store: BlobStore, slot: FrameSlot, manifest: FrameManifest): Promise<void> {
  await store.put(frameManifestKey(slot), manifestToJson(manifest), {
    contentType: 'application/json',
    cacheControl: MANIFEST_CACHE_CONTROL,
  })
}

/**
 * Rewrite only `rendered_at` on an existing manifest, so clients still see a live
 * backend when nothing on screen changed.
 */
export async function touchManifest(
  store: BlobStore,
  slot: FrameSlot,
  previous: FrameManifest,
  now: Date,
): Promise<FrameManifest> {
  const manifest = { ...previous, rendered_at: formatPythonUtc(now) }
  await writeManifest(store, slot, manifest)
  return manifest
}

/** True when `manifest`'s heartbeat is at least HEARTBEAT_INTERVAL_MS old (or unreadable) at `now`. */
export function heartbeatDue(manifest: FrameManifest, now: Date): boolean {
  const last = Date.parse(manifest.rendered_at)
  return Number.isNaN(last) || now.getTime() - last >= HEARTBEAT_INTERVAL_MS
}

export interface PublishResult {
  changed: boolean
  manifest: FrameManifest
}

/**
 * Publish `png` at `slot`.
 *
 * The PNG is written before the manifest, so a manifest never refers to an image
 * that does not exist yet. An unchanged image is not re-uploaded, but the manifest
 * is always rewritten so `rendered_at` works as a heartbeat.
 *
 * @param previous the slot's current manifest, if the caller already read it;
 *   omit it to have it read here.
 */
export async function publishFrame(
  store: BlobStore,
  slot: FrameSlot,
  png: Buffer,
  now: Date,
  previous?: FrameManifest | null,
): Promise<PublishResult> {
  const digest = sha256Hex(png)
  const prior = previous === undefined ? await readManifest(store, slot) : previous

  if (prior !== null && prior.sha256 === digest) {
    return { changed: false, manifest: await touchManifest(store, slot, prior, now) }
  }

  await store.put(frameImageKey(slot), png, { contentType: 'image/png', cacheControl: IMAGE_CACHE_CONTROL })
  const stamp = formatPythonUtc(now)
  const manifest: FrameManifest = {
    schema_version: FRAME_SCHEMA_VERSION,
    generated_at: stamp,
    rendered_at: stamp,
    sha256: digest,
    ...pngSize(png),
    palette: PALETTE_NAME,
    image: FRAME_IMAGE_NAME,
  }
  await writeManifest(store, slot, manifest)
  return { changed: true, manifest }
}

// ---------- Spot index ----------

export const SPOT_INDEX_SCHEMA_VERSION = 1

export interface SpotIndexEntry {
  id: SpotId
  /** short code as the map title shows it, e.g. "B67" */
  short: string
  /** display name as the header shows it, e.g. "ROCKAWAY 67TH" */
  name: string
  /** the spot's frame manifest, relative to the index */
  manifest: string
}

/** `spots.json`: which spots an audience has frames for, in button order. See docs/display-contract.md. */
export interface SpotIndex {
  schema_version: number
  /** the spot also published at the audience's original frame paths */
  default: SpotId
  spots: SpotIndexEntry[]
}

export function spotIndexJson(index: SpotIndex): string {
  return `${JSON.stringify(index, null, 2)}\n`
}

/** Write the audience's spot index when it differs from what is stored; returns whether it was written. */
export async function publishSpotIndex(store: BlobStore, audience: Audience, index: SpotIndex): Promise<boolean> {
  const body = spotIndexJson(index)
  const current = await store.get(spotIndexKey(audience))
  if (current !== null && current.toString() === body) return false
  await store.put(spotIndexKey(audience), body, { contentType: 'application/json', cacheControl: MANIFEST_CACHE_CONTROL })
  return true
}
