// The 2026-12-19 "Model run" references: a raw Figma export and the P-mode PNG make_inky_png.py made from it.
// Snapping the raw export with snap 'nearest' must reproduce the reference indices exactly, and driverRgb() must give
// the reference's colours. The default 'blend' differs from the reference only where the reference has fringes.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { InkEncoder } from '../../src/encode/InkEncoder'

const ref = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../golden/${name}`, import.meta.url)))

const encoder = InkEncoder.fromDefaultTokens({ snap: 'nearest' })

function driverIndices(png: PNG, palette: Uint8Array): Uint8Array {
  const out = new Uint8Array(png.width * png.height)
  for (let p = 0; p < out.length; p++) {
    const [r, g, b] = [png.data[p * 4], png.data[p * 4 + 1], png.data[p * 4 + 2]]
    let found = -1
    for (let i = 0; i < 6; i++) {
      if (palette[i * 3] === r && palette[i * 3 + 1] === g && palette[i * 3 + 2] === b) found = i
    }
    if (found < 0) throw new Error(`pixel ${p} (${r},${g},${b}) is not a driver colour`)
    out[p] = found
  }
  return out
}

describe('golden: v04 model run', () => {
  const rawPng = ref('v04-model-run-figma-export-2026-12-19.png')
  const refPng = ref('v04-model-run-inky-P-mode-2026-12-19.png')

  it('snap() of the raw export reproduces make_inky_png.py exactly', () => {
    const raw = PNG.sync.read(rawPng)
    const expected = driverIndices(PNG.sync.read(refPng), encoder.driverPalette)
    const got = encoder.snap(raw.data, raw.width, raw.height)
    let diff = 0
    for (let p = 0; p < got.length; p++) if (got[p] !== expected[p]) diff++
    expect(diff).toBe(0)

    const ref = PNG.sync.read(refPng).data
    const rgb = encoder.driverRgb(got)
    let off = 0
    for (let p = 0; p < got.length; p++) {
      if (rgb[p * 3] !== ref[p * 4] || rgb[p * 3 + 1] !== ref[p * 4 + 1] || rgb[p * 3 + 2] !== ref[p * 4 + 2]) off++
    }
    expect(off).toBe(0)
  })
})
