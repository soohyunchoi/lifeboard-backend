// Payload strings in the hand-built canvas SVGs (map legend values, tide HI/LO labels) are untrusted text: they must
// be XML-escaped, survive characters XML can't carry, and not push boxes off the canvas. Also the theme ink remap.

import { describe, expect, it } from 'vitest'
import { legendLayout, legendValues, LEGEND_MAX_W, mapCanvasSvg } from '../../src/template/canvas/map'
import { CYANOTYPE_CANVAS, NIGHT_CANVAS, recolorSvg } from '../../src/template/canvas/recolor'
import { esc, fitText, measure, textLine, xmlSafe } from '../../src/template/canvas/svg'
import { EXTREME_LABEL_MAX_W, extremeLabels, curveRows, tideChartSvg, TIDE_W } from '../../src/template/canvas/tide'
import { INK } from '../../src/template/canvas/ink'
import { colorsIn, samplePayload } from './fixtures'
import { rasterize } from './raster'

const HOSTILE = [
  '<script>alert(1)</script>',
  'A & B && C',
  `"quoted" 'single' \`tick\``,
  ']]><!-- --><![CDATA[x]]>',
  '</text><rect width="9999" height="9999" fill="#C3352B"/><text>',
  '#141414 #F3F0E7',
  'x'.repeat(400),
  '🌊🏄‍♂️ surf 🌊',
  'גלים גבוהים · أمواج',
  '\u202Eevil\u202C RLO',
  'ctl\u0000\u0001\u0008\u000B\u001F end',
  'lone \uD800 surrogate \uDFFF',
  '\uFFFE\uFFFF',
]

/** Every <text> element's content, entity-decoded. */
function texts(svg: string): string[] {
  return [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) =>
    m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'),
  )
}

describe('XML escaping', () => {
  it('escapes markup characters and drops characters XML 1.0 cannot carry', () => {
    expect(esc(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;')
    expect(xmlSafe('a\u0000b\u0007c\td\ne\rf')).toBe('abc\td\ne\rf')
    expect(xmlSafe('x\uD800y\uDFFFz')).toBe('xyz')
    expect(xmlSafe('🌊')).toBe('🌊')
  })

  it.each(HOSTILE)('textLine keeps %j as inert text', (s) => {
    const el = textLine('Data/XS', 'black', s, { left: 0, top: 0 })
    expect(el.match(/<text\b/g)).toHaveLength(1)
    expect(el.match(/<\/text>/g)).toHaveLength(1)
    expect(el).not.toMatch(/<(?!\/?text\b)/)
    expect(texts(el)[0]).toBe(xmlSafe(s))
  })
})

describe('map legend with hostile labels', () => {
  it.each(HOSTILE)('renders, stays one legend and fits the canvas: %j', (s) => {
    const p = samplePayload()
    p.map = { ...p.map, swell_label: s, wind_label: s }
    const svg = mapCanvasSvg(p.map, p.spot)
    const img = rasterize(svg)
    expect([img.width, img.height]).toEqual([754, 505])
    expect(svg.match(/<g id="legend">/g)).toHaveLength(1)
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('width="9999"')
    const box = legendLayout(p.map)
    expect(box.w).toBeLessThanOrEqual(LEGEND_MAX_W)
    expect(box.x).toBeGreaterThanOrEqual(0)
    // the label text comes through (possibly cut with an ellipsis), escaped
    const v = legendValues(p.map)
    expect(texts(svg)).toContain(xmlSafe(v.swell))
  })

  it('cuts a runaway value with an ellipsis and leaves the sample alone', () => {
    const p = samplePayload()
    expect(legendValues(p.map)).toEqual({ swell: p.map.swell_label, wind: p.map.wind_label })
    const v = legendValues({ ...p.map, swell_label: 'SWELL '.repeat(50) })
    expect(v.swell.endsWith('…')).toBe(true)
    expect(fitText('Data/XS', 'SWELL '.repeat(50), 200)).toMatch(/…$/)
    expect(measure('Data/XS', fitText('Data/XS', 'W'.repeat(100), 200))).toBeLessThanOrEqual(200)
  })
})

describe('tide chart with hostile labels', () => {
  it.each(HOSTILE)('renders and keeps each HI/LO label inside the chart: %j', (s) => {
    const p = samplePayload()
    p.tide.extremes = p.tide.extremes.map((e) => ({ ...e, label: `${s}\n${s}` }))
    const svg = tideChartSvg(p.tide)
    expect(rasterize(svg).width).toBe(TIDE_W)
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('width="9999"')
    for (const e of extremeLabels(p.tide, curveRows(p.tide.curve_ft))) {
      expect(e.box.w).toBeLessThanOrEqual(EXTREME_LABEL_MAX_W + 1)
      expect(e.box.x).toBeGreaterThanOrEqual(0)
      expect(e.box.x + e.box.w).toBeLessThanOrEqual(TIDE_W)
    }
  })
})

describe('theme ink remap (recolorSvg)', () => {
  const p = samplePayload()

  it('night mode swaps paper and black in shapes and gives text the contrast ink', () => {
    const day = mapCanvasSvg(p.map, p.spot)
    const night = mapCanvasSvg(p.map, p.spot, { inks: NIGHT_CANVAS })
    const ink = (svg: string) => [...svg.matchAll(/<rect x="0" y="0" width="754" height="505" fill="(#[0-9A-F]{6})"/g)].map((m) => m[1])
    expect(ink(day)).toEqual([INK.paper])
    expect(ink(night)).toEqual([INK.black])
    // JAMAICA BAY is blue on a paper tag by day; at night the tag is black, so the text turns paper (016)
    const jb = (svg: string) => /<text[^>]*fill="(#[0-9A-F]{6})"[^>]*>JAMAICA BAY<\/text>/.exec(svg)?.[1]
    expect(jb(day)).toBe(INK.blue)
    expect(jb(night)).toBe(INK.paper)
    for (const c of colorsIn(night)) expect(Object.values(INK)).toContain(c)
  })

  it('keeps fixed text (the red NOW tag) and text content that looks like a color', () => {
    const tide = { ...p.tide, extremes: p.tide.extremes.map((e, i) => (i === 0 ? { ...e, label: '#141414' } : e)) }
    const night = tideChartSvg(tide, { inks: NIGHT_CANVAS })
    expect(/<text[^>]*data-ink="fixed"[^>]*>NOW [^<]*<\/text>/.exec(night)?.[0]).toContain(`fill="${INK.paper}"`)
    expect(texts(night)).toContain('#141414')
  })

  it('cyanotype leaves no black in either canvas', () => {
    expect(colorsIn(mapCanvasSvg(p.map, p.spot, { inks: CYANOTYPE_CANVAS })).has(INK.black)).toBe(false)
    expect(colorsIn(tideChartSvg(p.tide, { inks: CYANOTYPE_CANVAS })).has(INK.black)).toBe(false)
  })

  it('is the identity without a remap, and the tide chart can drop its ground', () => {
    const svg = tideChartSvg(p.tide)
    expect(recolorSvg(svg, undefined)).toBe(svg)
    expect(recolorSvg(svg, { shape: { red: 'red' } })).toBe(svg)
    expect(svg).toContain(`<rect x="0" y="0" width="468" height="236" fill="${INK.paper}"/>`)
    expect(tideChartSvg(p.tide, { transparent: true })).not.toContain('width="468" height="236" fill')
  })
})
