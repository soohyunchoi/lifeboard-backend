import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  inputFingerprint,
  readRenderState,
  treeSha256,
  writeRenderState,
} from '../../src/lambda/renderState.js'
import { MemoryStore } from './memoryStore.js'

describe('inputFingerprint', () => {
  it('ignores object key order', () => {
    expect(inputFingerprint({ a: 1, b: { c: 2, d: 3 } }, 'v1')).toBe(inputFingerprint({ b: { d: 3, c: 2 }, a: 1 }, 'v1'))
  })

  it('changes with the payload and with the renderer version', () => {
    const base = inputFingerprint({ a: 1 }, 'v1')
    expect(inputFingerprint({ a: 2 }, 'v1')).not.toBe(base)
    expect(inputFingerprint({ a: 1 }, 'v2')).not.toBe(base)
  })

  it('keeps array order significant', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]))
  })
})

describe('render state', () => {
  it('round-trips through the store', async () => {
    const store = new MemoryStore()
    const state = { version: 1, fingerprint: 'f', sha256: 's' }

    await writeRenderState(store, 'device', 'b67', state)

    expect(store.puts).toEqual(['render-state/device/b67.json'])
    expect(await readRenderState(store, 'device', 'b67')).toEqual(state)
    expect(await readRenderState(store, 'device', 'b90')).toBeNull()
    expect(await readRenderState(store, 'public', 'b67')).toBeNull()
  })

  it('treats corrupt or foreign state as absent', async () => {
    const store = new MemoryStore()
    await store.put('render-state/device/b90.json', '{', { contentType: 'application/json' })
    await store.put('render-state/public/b90.json', '{"version":99,"fingerprint":"f","sha256":"s"}', {
      contentType: 'application/json',
    })

    expect(await readRenderState(store, 'device', 'b90')).toBeNull()
    expect(await readRenderState(store, 'public', 'b90')).toBeNull()
  })
})

describe('treeSha256', () => {
  it('changes when any file changes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'lifeboard-tree-'))
    await mkdir(path.join(root, 'src', 'nested'), { recursive: true })
    await writeFile(path.join(root, 'src', 'a.ts'), 'a')
    await writeFile(path.join(root, 'src', 'nested', 'b.ts'), 'b')
    await writeFile(path.join(root, 'lock.json'), '{}')
    const roots = [path.join(root, 'src'), path.join(root, 'lock.json')]

    const before = await treeSha256(roots)
    expect(await treeSha256(roots)).toBe(before)

    await writeFile(path.join(root, 'src', 'nested', 'b.ts'), 'b2')
    expect(await treeSha256(roots)).not.toBe(before)
  })
})
