// The theme registry and its resolution into inks: all 19 Figma themes, the figma-history choices (coded headers,
// wash, cyanotype, night, patterns, shadows, legend surfaces), the payload → theme mapping, and the legibility rule
// that decides which bars stay solid over art (HANDOFF §9).

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { THEME_IDS, type ThemeId } from '../../src/contract/variants'
import { decodePng, rasterizeSvg } from '../../src/template/raster'
import { legendSurface, resolveTheme, resolveThemeId, THEME_SPECS, THEMES, themeSpec } from '../../src/template/theme'
import { patternSvg } from '../../src/template/themes/patterns'
import { BOXED_PANELS, INK, isLightInk } from '../../src/template/tokens'
import { REPO } from './goldenHarness'
import { nearestInk } from './inkSnap'

describe('theme registry', () => {
  it('lists every THEME_ID once, in order, with its Figma name and node id', () => {
    expect(THEMES.map((t) => t.id)).toEqual([...THEME_IDS])
    expect(THEME_SPECS.map((t) => t.id)).toEqual([...THEME_IDS])
    expect(new Set(THEMES.map((t) => t.figmaNodeId)).size).toBe(THEME_IDS.length)
    expect(themeSpec('main')).toMatchObject({ figmaNodeId: '2:36', hasPicture: false })
    expect(themeSpec('c1-coded-headers')).toMatchObject({ name: 'Concept 1 — Coded headers', figmaNodeId: '19:602' })
    expect(themeSpec('c8-night-mode')).toMatchObject({ name: 'Concept 8 — Night mode', figmaNodeId: '19:2907' })
    expect(themeSpec('v4-model-run')).toMatchObject({ name: 'Vibe 4 — Model run', figmaNodeId: '23:3715', hasPicture: true })
    expect(themeSpec('v10-vapor-mesh')).toMatchObject({ name: 'Vibe 10 — Vapor mesh', figmaNodeId: '23:5281' })
  })

  it('has a picture exactly for the themes with full-bleed art or the swell-line pattern', () => {
    for (const t of THEME_SPECS) expect(t.hasPicture, t.id).toBe(t.page.kind === 'art' || (t.page.kind === 'pattern' && t.page.pattern === 'swell-lines'))
    for (const t of THEME_SPECS.filter((s) => s.page.kind === 'art')) {
      expect(fs.existsSync(path.join(REPO, 'assets/backgrounds', `${(t.page as { background: string }).background}.png`)), t.id).toBe(true)
    }
  })

  it('throws a clear error for an unknown id', () => {
    expect(() => themeSpec('v11-bogus' as ThemeId)).toThrow(/unknown theme id "v11-bogus"; expected one of main/)
    expect(() => resolveTheme('nope' as ThemeId)).toThrow(/unknown theme id/)
  })
})

describe('resolveThemeId (payload.theme → registry)', () => {
  it('maps each background to the theme built on it, and night without art to concept 8', () => {
    expect(resolveThemeId({ background: 'none', mode: 'day' })).toBe('main')
    expect(resolveThemeId({ background: 'none', mode: 'night' })).toBe('c8-night-mode')
    expect(resolveThemeId({ background: 'swell-lines', mode: 'day' })).toBe('c6-swell-lines')
    expect(resolveThemeId({ background: 'dithered-dawn', mode: 'day' })).toBe('c7-dithered-dawn')
    expect(resolveThemeId({ background: 'midnight', mode: 'day' })).toBe('v2-midnight-swell')
    expect(resolveThemeId({ background: 'midnight', mode: 'night' })).toBe('v2-midnight-swell')
    expect(resolveThemeId({ background: 'model-run', mode: 'day' })).toBe('v4-model-run')
    expect(resolveThemeId({ background: 'vapor', mode: 'day' })).toBe('v10-vapor-mesh')
    expect(resolveThemeId({ background: 'noreaster', mode: 'day' })).toBe('v9-noreaster')
  })

  it('covers every background derive can recommend', () => {
    const bgs = ['swell-lines', 'dithered-dawn', 'outrun', 'midnight', 'aurora', 'model-run', 'aerial-shore', 'riso-curl', 'sun-rays', 'marine-layer', 'noreaster', 'vapor'] as const
    const ids = bgs.map((b) => resolveThemeId({ background: b, mode: 'day' }))
    expect(new Set(ids).size).toBe(bgs.length)
    expect(ids).not.toContain('main')
  })

  it('falls back to main for missing or unknown input', () => {
    expect(resolveThemeId(undefined)).toBe('main')
    expect(resolveThemeId({ background: 'bogus' as never, mode: 'day' })).toBe('main')
  })
})

describe('resolveTheme (figma-history 014–017, 021–022)', () => {
  it('main: black header, paper footer, no shadows, Paper legend', () => {
    expect(resolveTheme('main')).toMatchObject({
      pageFill: INK.paper,
      headerFill: INK.black,
      footerFill: INK.paper,
      footerText: INK.black,
      shadow: null,
      legend: 'Paper',
    })
  })

  it('concept 1 codes the panel header bars; text on them takes the contrast ink', () => {
    const t = resolveTheme('c1-coded-headers')
    expect(t.panels.Map).toMatchObject({ headerFill: INK.blue, headerText: INK.paper })
    expect(t.panels.Conditions).toMatchObject({ headerFill: INK.yellow, headerText: INK.black })
    expect(t.panels.Tide.headerFill).toBe(INK.blue)
    expect(t.panels.Week).toMatchObject({ headerFill: INK.green, headerText: INK.paper })
    expect(t.panels['Slot (Todos)'].headerFill).toBe(INK.red)
    expect(t.headerFill).toBe(INK.black)
  })

  it("concept 2 washes the page and footer in today's call ink", () => {
    const now = (call: string) => ({ now: { call } }) as never
    expect(resolveTheme('c2-state-wash', now('WORTH A LOOK'))).toMatchObject({ pageFill: INK.yellow, footerFill: INK.yellow, footerText: INK.black, legend: 'Paper' })
    expect(resolveTheme('c2-state-wash', now('GO SURF'))).toMatchObject({ pageFill: INK.green, footerFill: INK.green, footerText: INK.paper, legend: 'Dark' })
    expect(resolveTheme('c2-state-wash', now("DON'T BOTHER")).pageFill).toBe(INK.red)
    expect(resolveTheme('c2-state-wash').pageFill).toBe(INK.yellow) // Figma's sample
  })

  it('concept 3 turns on color blocks everywhere; concept 4 remaps black to blue (canvases too)', () => {
    for (const p of BOXED_PANELS) expect(resolveTheme('c3-color-blocks').panels[p].colorBlocks).toBe(true)
    const c4 = resolveTheme('c4-cyanotype')
    expect(c4.pal).toMatchObject({ black: INK.blue, paper: INK.paper, onLight: INK.blue })
    expect(c4).toMatchObject({ headerFill: INK.blue, footerText: INK.blue, legend: 'Paper' })
    expect(c4.panels.Map.canvasInks).toEqual({ shape: { black: 'blue' }, text: { black: 'blue' } })
  })

  it('concept 5 lays a grid under clear panels (the map keeps its paper); concept 6 a swell pattern on blue', () => {
    const c5 = resolveTheme('c5-graph-paper')
    expect(c5.panels.Map.fill).toBe(INK.paper)
    for (const p of ['Conditions', 'Tide', 'Week', 'Slot (Todos)'] as const) expect(c5.panels[p].fill, p).toBeNull()
    expect(c5.panels.Tide.tideTransparent).toBe(true)
    expect(c5).toMatchObject({ pageFill: INK.paper, footerFill: null, footerText: INK.black, legend: 'Paper Plate' })
    expect(resolveTheme('c6-swell-lines')).toMatchObject({ pageFill: INK.blue, headerFill: INK.black, footerFill: INK.paper, shadow: null })
  })

  it('concept 8 swaps paper and black, canvases included', () => {
    const t = resolveTheme('c8-night-mode')
    expect(t.pal).toMatchObject({ mode: 'night', paper: INK.black, black: INK.paper })
    expect(t).toMatchObject({ pageFill: INK.black, headerFill: INK.paper, footerFill: INK.black, footerText: INK.paper, legend: 'Dark' })
    expect(t.panels.Tide.canvasInks?.shape).toEqual({ paper: 'black', black: 'paper' })
  })

  it('vibes: shadow inks from 017, model run keeps the plain chrome (v04 export)', () => {
    const shadow = (id: ThemeId) => resolveTheme(id).shadow
    expect(shadow('v1-outrun')).toBe(INK.red)
    expect(shadow('v2-midnight-swell')).toBe(INK.yellow)
    expect(shadow('v3-aurora')).toBe(INK.green)
    expect(shadow('v9-noreaster')).toBe(INK.red)
    for (const id of ['v4-model-run', 'v5-aerial-shore', 'v6-riso-curl', 'v7-sun-rays', 'v8-marine-layer', 'v10-vapor-mesh', 'c7-dithered-dawn'] as const)
      expect(shadow(id), id).toBe(INK.black)
    expect(resolveTheme('v4-model-run')).toMatchObject({ headerFill: INK.black, footerFill: INK.paper, legend: 'Paper' })
    expect(resolveTheme('v3-aurora')).toMatchObject({ headerFill: null, footerFill: null, footerText: INK.paper, legend: 'Dark Plate' })
    expect(resolveTheme('v8-marine-layer')).toMatchObject({ headerFill: INK.black, footerFill: null, legend: 'Dark Plate' })
  })

  it('busy art gets a solid footer strip (Dark legend) and says what Figma had', () => {
    for (const id of ['c7-dithered-dawn', 'v2-midnight-swell', 'v5-aerial-shore', 'v7-sun-rays', 'v9-noreaster', 'v10-vapor-mesh'] as const) {
      expect(resolveTheme(id), id).toMatchObject({ footerFill: INK.black, footerText: INK.paper, legend: 'Dark' })
      expect(themeSpec(id).figmaFooter, id).toMatch(/^clear/)
    }
    expect(themeSpec('v10-vapor-mesh')).toMatchObject({ header: 'solid', figmaHeader: 'clear' })
  })

  it('picks the legend surface from the footer fill and text like figma-history 022', () => {
    expect(legendSurface(INK.paper, INK.black)).toBe('Paper')
    expect(legendSurface(INK.yellow, INK.black)).toBe('Paper')
    expect(legendSurface(INK.black, INK.paper)).toBe('Dark')
    expect(legendSurface(INK.blue, INK.paper)).toBe('Dark')
    expect(legendSurface(null, INK.paper)).toBe('Dark Plate')
    expect(legendSurface(null, INK.black)).toBe('Paper Plate')
  })

  it('every solid bar and filled header has contrasting text', () => {
    for (const id of THEME_IDS) {
      const t = resolveTheme(id)
      if (t.headerFill) expect(isLightInk(t.headerFill), `${id} header`).not.toBe(isLightInk(t.headerPal.paper))
      if (t.footerFill) expect(isLightInk(t.footerFill), `${id} footer`).not.toBe(isLightInk(t.footerText))
      for (const p of BOXED_PANELS) expect(isLightInk(t.panels[p].headerFill), `${id} ${p}`).not.toBe(isLightInk(t.panels[p].headerText))
    }
  })
})

describe('legibility of bars over art and patterns (HANDOFF §9)', () => {
  // nearestInk index: 0 black, 1 paper, 2 red, 3 yellow, 4 green, 5 blue
  const light = new Set([1, 3])
  /** Worst share, over 48 px windows across the band, of page pixels in the same lightness class as the text. */
  const worst = (rgba: Uint8Array, y0: number, y1: number, textLight: boolean) => {
    let max = 0
    for (let wx = 0; wx + 48 <= 1600; wx += 16) {
      let bad = 0
      for (let y = y0; y < y1; y++)
        for (let x = wx; x < wx + 48; x++) {
          const i = (y * 1600 + x) * 4
          if (light.has(nearestInk(rgba[i], rgba[i + 1], rgba[i + 2])) === textLight) bad++
        }
      max = Math.max(max, bad / (48 * (y1 - y0)))
    }
    return max
  }
  const page = (id: ThemeId): Uint8Array | null => {
    const p = themeSpec(id).page
    if (p.kind === 'art') return decodePng(fs.readFileSync(path.join(REPO, 'assets/backgrounds', `${p.background}.png`))).rgba
    if (p.kind === 'pattern') return rasterizeSvg(patternSvg(p.pattern), []).rgba
    return null
  }

  it('only clears a bar where the page under it keeps the text legible', () => {
    for (const id of THEME_IDS) {
      const t = resolveTheme(id)
      const rgba = page(id)
      if (!rgba) continue
      // art: under 5% conflicting pixels (the rule the strips were measured with); patterns are thin 1–2 px lines
      // by design (graph paper: ~13% blue under black text), so they get 20%
      const limit = themeSpec(id).page.kind === 'art' ? 0.05 : 0.2
      if (!t.headerFill) expect(worst(rgba, 0, 64, true), `${id} header`).toBeLessThan(limit)
      if (!t.footerFill) expect(worst(rgba, 1155, 1200, isLightInk(t.footerText)), `${id} footer`).toBeLessThan(limit)
    }
  })

  it("Figma's clear bars fail that rule where the registry keeps a strip", () => {
    for (const t of THEME_SPECS) {
      if (!t.figmaFooter?.startsWith('clear')) continue
      if (t.footer === t.figmaFooter) continue
      const textLight = t.figmaFooter === 'clear-light'
      expect(worst(page(t.id)!, 1155, 1200, textLight), t.id).toBeGreaterThanOrEqual(0.05)
    }
    expect(worst(page('v10-vapor-mesh')!, 0, 64, true)).toBeGreaterThanOrEqual(0.05)
  })
})

/**
 * The constructions as the figma-history calls wrote them, transcribed: 017's SPEC rows for the vibes
 * ([background, header, footer, shadow ink]; header keep = solid bar, clear = fills removed; footer keep = paper,
 * light / dark = fills removed with paper / black text and rule), and 014's eight concepts.
 */
const FIGMA_017: Record<string, [string, 'clear' | 'keep', 'light' | 'dark' | 'keep', string]> = {
  'v1-outrun': ['outrun', 'clear', 'light', 'red'],
  'v2-midnight-swell': ['midnight', 'clear', 'light', 'yellow'],
  'v3-aurora': ['aurora', 'clear', 'light', 'green'],
  'v4-model-run': ['model-run', 'keep', 'keep', 'black'],
  'v5-aerial-shore': ['aerial-shore', 'clear', 'dark', 'black'],
  'v6-riso-curl': ['riso-curl', 'clear', 'light', 'black'],
  'v7-sun-rays': ['sun-rays', 'clear', 'light', 'black'],
  'v8-marine-layer': ['marine-layer', 'keep', 'light', 'black'],
  'v9-noreaster': ['noreaster', 'clear', 'light', 'red'],
  'v10-vapor-mesh': ['vapor', 'clear', 'light', 'black'],
}

describe('registry vs the figma-history constructions', () => {
  it('vibes (017): art, header and footer modes (Figma value where the registry deviates), shadow ink', () => {
    expect(Object.keys(FIGMA_017)).toEqual(THEME_IDS.filter((id) => id.startsWith('v')))
    for (const [id, [bg, hdr, foot, shadow]] of Object.entries(FIGMA_017)) {
      const t = themeSpec(id as ThemeId)
      expect(t.page, id).toEqual({ kind: 'art', background: bg })
      expect(t.figmaHeader ?? t.header, id).toBe(hdr === 'keep' ? 'solid' : 'clear')
      expect(t.figmaFooter ?? t.footer, id).toBe(foot === 'keep' ? 'paper' : foot === 'light' ? 'clear-light' : 'clear-dark')
      expect(t.shadow, id).toBe(shadow)
      expect(t.palette, id).toBe('day')
      expect(t.hasPicture, id).toBe(true)
    }
  })

  it('concepts (014–016): one change each on the plain frame', () => {
    const plain = { header: 'solid', footer: 'paper', shadow: null, palette: 'day', page: { kind: 'paper' } }
    const want: Record<string, Partial<Record<keyof typeof plain | 'panelHeaders' | 'colorBlocks' | 'clearPanels' | 'figmaFooter', unknown>>> = {
      main: {},
      'c1-coded-headers': { panelHeaders: { Map: 'blue', Conditions: 'yellow', Tide: 'blue', Week: 'green', 'Slot (Todos)': 'red' } },
      'c2-state-wash': { page: { kind: 'wash' }, footer: 'wash' },
      'c3-color-blocks': { colorBlocks: true },
      'c4-cyanotype': { palette: 'cyanotype' },
      'c5-graph-paper': { page: { kind: 'pattern', pattern: 'graph-grid' }, footer: 'clear', clearPanels: ['Conditions', 'Tide', 'Week', 'Slot (Todos)'] },
      'c6-swell-lines': { page: { kind: 'pattern', pattern: 'swell-lines' } },
      'c7-dithered-dawn': { page: { kind: 'art', background: 'dithered-dawn' }, header: 'clear', footer: 'strip', figmaFooter: 'clear-light', shadow: 'black' },
      'c8-night-mode': { palette: 'night' },
    }
    expect(Object.keys(want)).toEqual(THEME_IDS.filter((id) => !id.startsWith('v')))
    for (const [id, delta] of Object.entries(want)) {
      const t = themeSpec(id as ThemeId)
      const expected = { panelHeaders: undefined, colorBlocks: undefined, clearPanels: undefined, figmaFooter: undefined, ...plain, ...delta }
      for (const [k, v] of Object.entries(expected)) expect(t[k as keyof typeof t], `${id}.${k}`).toEqual(v)
    }
  })
})
