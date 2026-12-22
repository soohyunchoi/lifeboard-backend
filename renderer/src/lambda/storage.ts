// Object storage for widget payloads, rendered frames, and render state.
//
// Mirrors lifeboard.common.storage: the same key layout, and the same backend
// selection (`LIFEBOARD_STORE=local:<dir>` for a directory, otherwise the S3
// bucket in `BUCKET_NAME`), so the Python widgets and this renderer share one
// store in Lambda and in the local dev loop alike.
//
// Key layout:
//   widgets/<name>.json                         latest widget payload (private; written by Python)
//   display/<audience>/spots/<spot>/latest.png  one spot's frame (served by the CDN)
//   display/<audience>/spots/<spot>/frame.json  manifest describing that latest.png (served by the CDN)
//   display/<audience>/spots.json               index of the spots and their manifests (served by the CDN)
//   display/<audience>/latest.png               the default spot's frame, at its original path (served)
//   display/<audience>/frame.json               manifest for it (served)
//   render-state/<audience>/<spot>.json         renderer bookkeeping (private; never served)

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3'

import type { SpotId } from '../contract/variants.js'

export type Audience = 'device' | 'public'

/** Every audience, in render order. `public` must never contain private data. */
export const AUDIENCES: readonly Audience[] = ['device', 'public']

export const STORE_ENV_VAR = 'LIFEBOARD_STORE'
export const LOCAL_STORE_SCHEME = 'local:'

/**
 * Where one frame is published: a spot's own path, or (`spot: null`) the audience's original unscoped path, which
 * carries the default spot so clients written before spots existed keep working.
 */
export interface FrameSlot {
  audience: Audience
  spot: SpotId | null
}

/** A spot's frame manifest relative to its audience's directory, as the spot index lists it. */
export const spotManifestPath = (spot: SpotId): string => `spots/${spot}/frame.json`

const frameDir = ({ audience, spot }: FrameSlot): string =>
  spot === null ? `display/${audience}` : `display/${audience}/spots/${spot}`

export const widgetKey = (widget: string): string => `widgets/${widget}.json`
export const frameImageKey = (slot: FrameSlot): string => `${frameDir(slot)}/latest.png`
export const frameManifestKey = (slot: FrameSlot): string => `${frameDir(slot)}/frame.json`
export const spotIndexKey = (audience: Audience): string => `display/${audience}/spots.json`
// Outside display/, so the CDN (whose origin path is /display) can never serve it.
export const renderStateKey = (audience: Audience, spot: SpotId): string => `render-state/${audience}/${spot}.json`

export interface PutOptions {
  contentType: string
  cacheControl?: string
}

/** Minimal key/value object store. */
export interface BlobStore {
  /** The object's bytes, or null if it does not exist. */
  get(key: string): Promise<Buffer | null>
  put(key: string, body: Buffer | string, options: PutOptions): Promise<void>
}

/** The subset of S3Client this module uses, so tests can substitute a fake. */
export interface S3ClientLike {
  send(command: GetObjectCommand | PutObjectCommand): Promise<unknown>
}

export class S3Store implements BlobStore {
  constructor(
    private readonly bucket: string,
    private readonly client: S3ClientLike = new S3Client({}),
  ) {}

  async get(key: string): Promise<Buffer | null> {
    try {
      const out = (await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))) as {
        Body?: { transformToByteArray(): Promise<Uint8Array> }
      }
      if (!out.Body) return null
      return Buffer.from(await out.Body.transformToByteArray())
    } catch (err) {
      // NoSuchKey needs s3:ListBucket; without it S3 answers 403 and that must surface.
      if (err instanceof NoSuchKey) return null
      if (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404) return null
      throw err
    }
  }

  async put(key: string, body: Buffer | string, options: PutOptions): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
      }),
    )
  }
}

/**
 * A directory mirroring the S3 key layout. Writes are atomic (temp file + rename),
 * so the local frame server never serves a half-written file.
 */
export class LocalStore implements BlobStore {
  readonly root: string

  constructor(root: string) {
    this.root = path.resolve(root)
  }

  pathFor(key: string): string {
    const resolved = path.resolve(this.root, key)
    if (resolved !== this.root && !resolved.startsWith(this.root + path.sep)) {
      throw new Error(`key escapes store root: ${JSON.stringify(key)}`)
    }
    return resolved
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.pathFor(key))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
  }

  // Content type and cache headers are an S3/CDN concern; the local frame server
  // derives them from the file extension.
  async put(key: string, body: Buffer | string, _options: PutOptions): Promise<void> {
    const target = this.pathFor(key)
    await mkdir(path.dirname(target), { recursive: true })
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`)
    try {
      await writeFile(tmp, body)
      await rename(tmp, target)
    } catch (err) {
      await rm(tmp, { force: true })
      throw err
    }
  }
}

/** The store selected by `LIFEBOARD_STORE`, defaulting to the S3 bucket in `BUCKET_NAME`. */
export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): BlobStore {
  const spec = env[STORE_ENV_VAR] ?? ''
  if (spec.startsWith(LOCAL_STORE_SCHEME)) return new LocalStore(spec.slice(LOCAL_STORE_SCHEME.length))
  const bucket = env.BUCKET_NAME
  if (!bucket) throw new Error(`BUCKET_NAME is not set (or set ${STORE_ENV_VAR}=local:<dir> for a local store)`)
  return new S3Store(bucket)
}
