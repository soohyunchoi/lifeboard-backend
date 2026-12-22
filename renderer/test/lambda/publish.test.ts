import { describe, expect, it } from 'vitest'
import {
  HEARTBEAT_INTERVAL_MS,
  heartbeatDue,
  IMAGE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  pngSize,
  publishFrame,
  publishSpotIndex,
  sha256Hex,
  type SpotIndex,
} from '../../src/lambda/publish.js'
import type { FrameSlot } from '../../src/lambda/storage.js'
import { fakePng, MemoryStore } from './memoryStore.js'

const DEVICE: FrameSlot = { audience: 'device', spot: null }
const PUBLIC: FrameSlot = { audience: 'public', spot: null }
const DEVICE_B67: FrameSlot = { audience: 'device', spot: 'b67' }

const T0 = new Date('2026-12-21T14:00:00Z')
const T1 = new Date('2026-12-21T14:02:00Z')

describe('publishFrame', () => {
  it('writes the PNG before the manifest, with the contract cache headers', async () => {
    const store = new MemoryStore()
    const png = fakePng(1200, 1600)

    const result = await publishFrame(store, DEVICE, png, T0)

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
    await publishFrame(store, PUBLIC, png, T0)
    store.puts.length = 0

    const result = await publishFrame(store, PUBLIC, png, T1)

    expect(result.changed).toBe(false)
    expect(store.puts).toEqual(['display/public/frame.json'])
    expect(store.json('display/public/frame.json')).toMatchObject({
      generated_at: '2026-12-21T14:00:00+00:00',
      rendered_at: '2026-12-21T14:02:00+00:00',
    })
  })

  it('uploads a changed image and moves generated_at', async () => {
    const store = new MemoryStore()
    await publishFrame(store, DEVICE, fakePng(1200, 1600, 1), T0)

    const result = await publishFrame(store, DEVICE, fakePng(1200, 1600, 2), T1)

    expect(result.changed).toBe(true)
    expect(store.json('display/device/frame.json')).toMatchObject({ generated_at: '2026-12-21T14:02:00+00:00' })
  })
})

describe('publishFrame at a spot', () => {
  it('writes under the spot directory with the same manifest shape', async () => {
    const store = new MemoryStore()

    await publishFrame(store, DEVICE_B67, fakePng(1200, 1600), T0)

    expect(store.puts).toEqual(['display/device/spots/b67/latest.png', 'display/device/spots/b67/frame.json'])
    expect(store.json('display/device/spots/b67/frame.json')).toMatchObject({ schema_version: 1, image: 'latest.png' })
  })
})

describe('heartbeatDue', () => {
  const manifest = (rendered_at: string) =>
    ({ rendered_at }) as Parameters<typeof heartbeatDue>[0]

  it('is due once the heartbeat interval has passed, and for an unreadable time', () => {
    const at = T0.toISOString()
    expect(heartbeatDue(manifest(at), new Date(T0.getTime() + HEARTBEAT_INTERVAL_MS - 1))).toBe(false)
    expect(heartbeatDue(manifest(at), new Date(T0.getTime() + HEARTBEAT_INTERVAL_MS))).toBe(true)
    expect(heartbeatDue(manifest('garbage'), T0)).toBe(true)
  })

  it('keeps every manifest well inside the 10-minute stall threshold clients use', () => {
    // a heartbeat is rewritten on the first 2-minute run at or after the interval
    expect(HEARTBEAT_INTERVAL_MS + 2 * 60_000).toBeLessThan(10 * 60_000)
  })
})

describe('publishSpotIndex', () => {
  const index: SpotIndex = {
    schema_version: 1,
    default: 'b90',
    spots: [{ id: 'b90', short: 'B90', name: 'ROCKAWAY 90TH', manifest: 'spots/b90/frame.json' }],
  }

  it('writes the index only when it changes', async () => {
    const store = new MemoryStore()

    expect(await publishSpotIndex(store, 'public', index)).toBe(true)
    expect(await publishSpotIndex(store, 'public', index)).toBe(false)
    expect(await publishSpotIndex(store, 'public', { ...index, default: 'b67' })).toBe(true)

    expect(store.puts).toEqual(['display/public/spots.json', 'display/public/spots.json'])
    expect(store.objects.get('display/public/spots.json')?.options).toEqual({
      contentType: 'application/json',
      cacheControl: MANIFEST_CACHE_CONTROL,
    })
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
