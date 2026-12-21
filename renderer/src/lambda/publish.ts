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
import { type Audience, type BlobStore, frameImageKey, frameManifestKey } from './storage.js'

// The device and simulator poll the manifest and fetch the PNG by hash, so the
// manifest must be short-lived. The device may also fetch the PNG without a hash,
// so it cannot be cached for long either.
export const MANIFEST_CACHE_CONTROL = 'max-age=15'
export const IMAGE_CACHE_CONTROL = 'max-age=60'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

/** Width and height from a PNG's IHDR chunk. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('not a PNG image')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

export async function readManifest(store: BlobStore, audience: Audience): Promise<FrameManifest | null> {
  const raw = await store.get(frameManifestKey(audience))
  return raw === null ? null : parseManifest(raw)
}

async function writeManifest(store: BlobStore, audience: Audience, manifest: FrameManifest): Promise<void> {
  await store.put(frameManifestKey(audience), manifestToJson(manifest), {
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
  audience: Audience,
  previous: FrameManifest,
  now: Date,
): Promise<FrameManifest> {
  const manifest = { ...previous, rendered_at: formatPythonUtc(now) }
  await writeManifest(store, audience, manifest)
  return manifest
}

export interface PublishResult {
  changed: boolean
  manifest: FrameManifest
}

/**
 * Publish `png` for `audience`.
 *
 * The PNG is written before the manifest, so a manifest never refers to an image
 * that does not exist yet. An unchanged image is not re-uploaded, but the manifest
 * is always rewritten so `rendered_at` works as a heartbeat.
 *
 * @param previous the audience's current manifest, if the caller already read it;
 *   omit it to have it read here.
 */
export async function publishFrame(
  store: BlobStore,
  audience: Audience,
  png: Buffer,
  now: Date,
  previous?: FrameManifest | null,
): Promise<PublishResult> {
  const digest = sha256Hex(png)
  const prior = previous === undefined ? await readManifest(store, audience) : previous

  if (prior !== null && prior.sha256 === digest) {
    return { changed: false, manifest: await touchManifest(store, audience, prior, now) }
  }

  await store.put(frameImageKey(audience), png, { contentType: 'image/png', cacheControl: IMAGE_CACHE_CONTROL })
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
  await writeManifest(store, audience, manifest)
  return { changed: true, manifest }
}
