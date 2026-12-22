import { mkdtemp, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3'
import { describe, expect, it } from 'vitest'
import {
  frameImageKey,
  frameManifestKey,
  LocalStore,
  renderStateKey,
  type S3ClientLike,
  spotIndexKey,
  spotManifestPath,
  S3Store,
  storeFromEnv,
  widgetKey,
} from '../../src/lambda/storage.js'

const tempDir = () => mkdtemp(path.join(os.tmpdir(), 'lifeboard-store-'))

describe('keys', () => {
  it('match lifeboard.common.storage and the display contract', () => {
    expect(widgetKey('surf')).toBe('widgets/surf.json')
    expect(frameImageKey({ audience: 'public', spot: null })).toBe('display/public/latest.png')
    expect(frameManifestKey({ audience: 'device', spot: null })).toBe('display/device/frame.json')
    expect(frameImageKey({ audience: 'public', spot: 'b67' })).toBe('display/public/spots/b67/latest.png')
    expect(frameManifestKey({ audience: 'device', spot: 'b90' })).toBe('display/device/spots/b90/frame.json')
    expect(spotIndexKey('public')).toBe('display/public/spots.json')
  })

  it('list each spot manifest relative to the spot index', () => {
    expect(`display/device/${spotManifestPath('b67')}`).toBe(frameManifestKey({ audience: 'device', spot: 'b67' }))
  })

  it('keep render state outside the CDN-served display/ prefix', () => {
    expect(renderStateKey('device', 'b67')).toBe('render-state/device/b67.json')
  })
})

describe('LocalStore', () => {
  it('round-trips objects and leaves no temp files behind', async () => {
    const store = new LocalStore(await tempDir())
    await store.put('display/device/frame.json', '{"a":1}', { contentType: 'application/json' })

    expect((await store.get('display/device/frame.json'))?.toString()).toBe('{"a":1}')
    expect(await readdir(path.join(store.root, 'display', 'device'))).toEqual(['frame.json'])
  })

  it('returns null for a missing key', async () => {
    expect(await new LocalStore(await tempDir()).get('widgets/none.json')).toBeNull()
  })

  it('rejects keys outside the root', async () => {
    const store = new LocalStore(await tempDir())
    await expect(store.get('../escape.json')).rejects.toThrow(/escapes/)
  })
})

describe('storeFromEnv', () => {
  it('selects a local store with LIFEBOARD_STORE=local:<dir>', async () => {
    const dir = await tempDir()
    const store = storeFromEnv({ LIFEBOARD_STORE: `local:${dir}` })
    expect(store).toBeInstanceOf(LocalStore)
    expect((store as LocalStore).root).toBe(path.resolve(dir))
  })

  it('defaults to S3 and requires BUCKET_NAME', () => {
    expect(storeFromEnv({ BUCKET_NAME: 'bucket' })).toBeInstanceOf(S3Store)
    expect(() => storeFromEnv({})).toThrow(/BUCKET_NAME/)
  })
})

describe('S3Store', () => {
  const body = (text: string) => ({ transformToByteArray: async () => new TextEncoder().encode(text) })

  it('gets and puts with content type and cache control', async () => {
    const sent: unknown[] = []
    const client: S3ClientLike = {
      send: async (command) => {
        sent.push(command)
        return command instanceof GetObjectCommand ? { Body: body('hello') } : {}
      },
    }
    const store = new S3Store('bucket', client)

    expect((await store.get('widgets/surf.json'))?.toString()).toBe('hello')
    await store.put('display/public/latest.png', Buffer.from('png'), { contentType: 'image/png', cacheControl: 'max-age=60' })

    const put = sent[1] as PutObjectCommand
    expect(put).toBeInstanceOf(PutObjectCommand)
    expect(put.input).toMatchObject({
      Bucket: 'bucket',
      Key: 'display/public/latest.png',
      ContentType: 'image/png',
      CacheControl: 'max-age=60',
    })
  })

  it('omits CacheControl when none is given', async () => {
    let input: Record<string, unknown> = {}
    const client: S3ClientLike = {
      send: async (command) => {
        input = { ...command.input }
        return {}
      },
    }
    await new S3Store('bucket', client).put('render-state/device.json', '{}', { contentType: 'application/json' })
    expect(input).not.toHaveProperty('CacheControl')
  })

  it('maps NoSuchKey to null but surfaces access errors', async () => {
    const missing = new S3Store('bucket', {
      send: async () => {
        throw new NoSuchKey({ message: 'missing', $metadata: { httpStatusCode: 404 } })
      },
    })
    expect(await missing.get('widgets/surf.json')).toBeNull()

    const denied = new S3Store('bucket', {
      send: async () => {
        throw new S3ServiceException({
          name: 'AccessDenied',
          $fault: 'client',
          message: 'denied',
          $metadata: { httpStatusCode: 403 },
        })
      },
    })
    await expect(denied.get('widgets/surf.json')).rejects.toThrow(/denied/)
  })
})
