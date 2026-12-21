import { describe, expect, it } from 'vitest'
import {
  IMAGE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  pngSize,
  publishFrame,
  sha256Hex,
} from '../../src/lambda/publish.js'
import { fakePng, MemoryStore } from './memoryStore.js'

const T0 = new Date('2026-12-21T14:00:00Z')
const T1 = new Date('2026-12-21T14:02:00Z')

describe('publishFrame', () => {
  it('writes the PNG before the manifest, with the contract cache headers', async () => {
    const store = new MemoryStore()
    const png = fakePng(1200, 1600)

    const result = await publishFrame(store, 'device', png, T0)

    expect(result.changed).toBe(true)
    expect(store.puts).toEqual(['display/device/latest.png', 'display/device/frame.json'])
    expect(store.objects.get('display/device/latest.png')?.options).toEqual({
      contentType: 'image/png',
      cacheControl: IMAGE_CACHE_CONTROL,
    })
    expect(store.objects.get('display/device/frame.json')?.options).toEqual({
      contentType: 'application/json',
      cacheControl: MANIFEST_CACHE_CONTROL,
    })
    expect(store.json('display/device/frame.json')).toEqual({
      schema_version: 1,
      generated_at: '2026-12-21T14:00:00+00:00',
      rendered_at: '2026-12-21T14:00:00+00:00',
      sha256: sha256Hex(png),
      width: 1200,
      height: 1600,
      palette: 'spectra6',
      image: 'latest.png',
    })
  })

  it('skips the upload of an unchanged image but refreshes the heartbeat', async () => {
    const store = new MemoryStore()
    const png = fakePng(1200, 1600)
    await publishFrame(store, 'public', png, T0)
    store.puts.length = 0

    const result = await publishFrame(store, 'public', png, T1)

    expect(result.changed).toBe(false)
    expect(store.puts).toEqual(['display/public/frame.json'])
    expect(store.json('display/public/frame.json')).toMatchObject({
      generated_at: '2026-12-21T14:00:00+00:00',
      rendered_at: '2026-12-21T14:02:00+00:00',
    })
  })

  it('uploads a changed image and moves generated_at', async () => {
    const store = new MemoryStore()
    await publishFrame(store, 'device', fakePng(1200, 1600, 1), T0)

    const result = await publishFrame(store, 'device', fakePng(1200, 1600, 2), T1)

    expect(result.changed).toBe(true)
    expect(store.json('display/device/frame.json')).toMatchObject({ generated_at: '2026-12-21T14:02:00+00:00' })
  })
})

describe('pngSize', () => {
  it('reads IHDR', () => {
    expect(pngSize(fakePng(1200, 1600))).toEqual({ width: 1200, height: 1600 })
  })

  it('rejects non-PNG data', () => {
    expect(() => pngSize(Buffer.from('not a png at all, definitely not'))).toThrow(/PNG/)
  })
})
