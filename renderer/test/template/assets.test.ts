import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKGROUND_NAMES, loadAssets, resolveAssetRoot } from '../../src/template/assets'
import { figmaTextWidth, textWidth } from '../../src/template/measure'
import { BASELINE_FIX, PANELS, TS } from '../../src/template/tokens'
import { REPO } from './goldenHarness'

describe('assets', () => {
  it('resolves the assets folder from the repo root, the folder itself, or by walking up', () => {
    const assets = path.join(REPO, 'assets')
    expect(resolveAssetRoot(REPO)).toBe(assets)
    expect(resolveAssetRoot(assets)).toBe(assets)
    expect(resolveAssetRoot()).toBe(assets)
    expect(() => resolveAssetRoot(os.tmpdir())).toThrow(/no tokens.json/)
  })

  it('loads the six fonts and every background', async () => {
    const a = await loadAssets({ assetRoot: REPO })
    expect(a.fonts.map((f) => `${f.name} ${f.weight}`).sort()).toEqual([
      'Jersey 10 400',
      'JetBrains Mono 400',
      'JetBrains Mono 500',
      'JetBrains Mono 700',
      'Silkscreen 400',
      'Silkscreen 700',
    ])
    for (const f of a.fonts) expect(fs.existsSync(f.path)).toBe(true)
    expect(await a.background('none')).toBeNull()
    for (const b of BACKGROUND_NAMES) expect((await a.background(b))!.subarray(1, 4).toString()).toBe('PNG')
  })

  it('exposes tokens as px text styles and panel boxes', () => {
    expect(TS['Label/M']).toMatchObject({ fontFamily: 'Silkscreen', fontSize: 16, lineHeight: '16px', letterSpacing: 0.96 })
    expect(TS['Data/S Done'].textDecoration).toBe('line-through')
    expect(TS['Label/XS']).toMatchObject({ fontSize: 8, lineHeight: '8px', letterSpacing: 0 })
    expect(PANELS.Map).toEqual([32, 88, 760, 552])
    // Figma vs Satori baseline: Jersey 10/40 and the 16/22 px JetBrains styles need +1 px
    expect(BASELINE_FIX['Display/M']).toBe(1)
    expect(BASELINE_FIX['Label/M']).toBe(0)
  })

  it('measures text like Figma (advances + inner tracking, rounded up when tracked)', async () => {
    await loadAssets()
    expect(textWidth('Label/M', 'HI')).toBeCloseTo(18.96, 2)
    expect(figmaTextWidth('Label/M', 'HI')).toBe(19) // HI pill: 8 + 19 + 8 = 35 px in the golden
    expect(figmaTextWidth('Label/M', 'NEXT 4:45')).toBe(106) // NEXT chip: 106 + 20 + 4 = 130 px
    expect(figmaTextWidth('Display/M', 'ROCKAWAY 90TH')).toBe(227)
    expect(figmaTextWidth('Data/XS', 'ABC')).toBeCloseTo(25.2, 5) // untracked: exact
  })
})

describe('truncateToWidth', () => {
  it('cuts with an ellipsis only when the text is too wide', async () => {
    const { truncateToWidth } = await import('../../src/template/measure')
    await loadAssets()
    expect(truncateToWidth('Data/XS', 'SHORT', 714)).toBe('SHORT')
    const cut = truncateToWidth('Data/XS', 'X'.repeat(200), 84)
    expect(cut.endsWith('…')).toBe(true)
    expect(textWidth('Data/XS', cut)!).toBeLessThanOrEqual(84)
  })
})
