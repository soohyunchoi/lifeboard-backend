import type { BlobStore, PutOptions } from '../../src/lambda/storage.js'

export interface StoredObject {
  body: Buffer
  options: PutOptions
}

/** An in-memory BlobStore that records every write, in order. */
export class MemoryStore implements BlobStore {
  readonly objects = new Map<string, StoredObject>()
  readonly puts: string[] = []
  readonly gets: string[] = []

  async get(key: string): Promise<Buffer | null> {
    this.gets.push(key)
    return this.objects.get(key)?.body ?? null
  }

  async put(key: string, body: Buffer | string, options: PutOptions): Promise<void> {
    this.puts.push(key)
    this.objects.set(key, { body: Buffer.from(body), options })
  }

  text(key: string): string | undefined {
    return this.objects.get(key)?.body.toString()
  }

  json(key: string): Record<string, unknown> {
    const text = this.text(key)
    if (text === undefined) throw new Error(`no object at ${key}`)
    return JSON.parse(text) as Record<string, unknown>
  }
}

/** A minimal valid PNG header of the given size (enough for pngSize and hashing). */
export function fakePng(width: number, height: number, seed = 0): Buffer {
  const png = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0)
  png.writeUInt32BE(13, 8)
  png.write('IHDR', 12, 'ascii')
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  png.writeUInt32BE(seed >>> 0, 29)
  return png
}
