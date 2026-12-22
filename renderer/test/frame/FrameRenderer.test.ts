// FrameRenderer end to end: the published frame must be the surf dashboard's own output, pixel for pixel, turned a
// quarter clockwise into the panel's portrait geometry, in exact Spectra 6 colours only.
//
// test/golden/surf-dashboard-sample-latest.png is the surf-dashboard app's device PNG for contract/sample-payload.json,
// made by that app's own renderer (`npm run render -- contract/sample-payload.json <dir>`, its latest.png: landscape
// 1600×1200, mode P with the six driver colours). That render predates the header's battery slot, so the header status
// cluster (HEADER_STATUS) is left out of the comparison.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { beforeAll, describe, expect, it } from 'vitest'
import { adapt } from '../../src/adapt/adapt'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../src/contract/payload'
import type { Box } from '../../src/template/tokens'
import { HEADER_STATUS } from '../template/goldenHarness'
import { FRAME_HEIGHT, FRAME_WIDTH, FrameRenderer, rotateClockwise, SPECTRA6_RGB } from '../../src/frame/FrameRenderer'

const file = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)))
const sample = () => JSON.parse(file('../../contract/sample-payload.json').toString('utf8')) as RenderPayload

const inBox = (x: number, y: number, [bx, by, bw, bh]: Box) => x >= bx && x < bx + bw && y >= by && y < by + bh

const SPECTRA6 = new Set(Object.values(SPECTRA6_RGB).map(([r, g, b]) => (r << 16) | (g << 8) | b))

describe('FrameRenderer', () => {
  let renderer: FrameRenderer
  let png: Buffer
  beforeAll(async () => {
    renderer = await FrameRenderer.load()
    png = await renderer.render(sample())
  })

  it('writes a 1200×1600 8-bit RGB PNG', () => {
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    // IHDR: width, height, bit depth 8, colour type 2 (truecolour)
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]]).toEqual([FRAME_WIDTH, FRAME_HEIGHT, 8, 2])
  })

  it("matches the surf dashboard's own render of the sample payload pixel for pixel, rotated 90° clockwise", () => {
    const mine = PNG.sync.read(png)
    const ref = PNG.sync.read(file('../golden/surf-dashboard-sample-latest.png'))
    expect([ref.width, ref.height]).toEqual([1600, 1200])
    let diff = 0
    for (let y = 0; y < FRAME_HEIGHT; y++) {
      for (let x = 0; x < FRAME_WIDTH; x++) {
        // portrait (x, y) shows landscape (y, 1199 − x), as PIL's ROTATE_270 does
        const m = (y * FRAME_WIDTH + x) * 4
        if (inBox(y, ref.height - 1 - x, HEADER_STATUS)) continue
        const r = ((ref.height - 1 - x) * ref.width + y) * 4
        if (mine.data[m] !== ref.data[r] || mine.data[m + 1] !== ref.data[r + 1] || mine.data[m + 2] !== ref.data[r + 2]) diff++
      }
    }
    expect(diff).toBe(0)
  })

  it('contains nothing but the six Spectra 6 colours', () => {
    const { data } = PNG.sync.read(png)
    const seen = new Set<number>()
    for (let i = 0; i < data.length; i += 4) seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
    for (const c of seen) expect(SPECTRA6.has(c), `colour #${c.toString(16).padStart(6, '0')}`).toBe(true)
  })

  it('is deterministic: the same payload gives the same bytes', async () => {
    expect((await renderer.render(sample())).equals(png)).toBe(true)
  })

  it('renders the NO DATA dashboard', async () => {
    const frame = await renderer.render(adapt({ surf: null, todos: null, now: new Date('2026-12-11T21:20:00Z'), timeZone: 'America/New_York' }))
    expect([frame.readUInt32BE(16), frame.readUInt32BE(20)]).toEqual([FRAME_WIDTH, FRAME_HEIGHT])
  })
})

describe('rotateClockwise', () => {
  it('turns a 3×2 image a quarter clockwise (PIL ROTATE_270)', () => {
    // landscape   a b c      portrait  d a
    //             d e f                e b
    //                                  f c
    const px = (v: number) => [v, v, v]
    const rgb = new Uint8Array([1, 2, 3, 4, 5, 6].flatMap(px))
    expect([...rotateClockwise(rgb, 3, 2)]).toEqual([4, 1, 5, 2, 6, 3].flatMap(px))
  })

  it('checks the buffer size', () => {
    expect(() => rotateClockwise(new Uint8Array(5), 3, 2)).toThrow(/18 RGB bytes/)
  })
})
