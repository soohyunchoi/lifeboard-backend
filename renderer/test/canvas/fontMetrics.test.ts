import { describe, expect, it } from 'vitest'
import { STYLE, baselineOffset, fontFace, glyphOffsets, textWidth } from '../../src/template/canvas/fontMetrics'
import { textLine } from '../../src/template/canvas/svg'

describe('font metrics', () => {
  it('reads advances from the bundled TTFs', () => {
    expect(fontFace('JetBrainsMono-Regular.ttf').unitsPerEm).toBe(1000)
    expect(textWidth(STYLE['Data/XS'], '1.3FT 11s SE 135°')).toBeCloseTo(17 * 8.4) // monospace, 600/1000 em
    expect(fontFace('Silkscreen-Regular.ttf').advance('A'.codePointAt(0)!)).toBe(750)
  })

  it('measures like a hugging Figma text node: spacing between glyphs, none trailing', () => {
    // SWELL in Label/M: 12 + 14 + 10 + 10 + 10 px of advances, 4 × 0.96 px spacing.
    expect(textWidth(STYLE['Label/M'], 'SWELL')).toBeCloseTo(59.84)
    expect(glyphOffsets(STYLE['Label/M'], 'SW')).toEqual([0, 12.96, 26.96])
    expect(textWidth(STYLE['Label/M'], '')).toBe(0)
  })

  it('puts the baseline where Figma does inside the line box', () => {
    expect(baselineOffset(STYLE['Label/M'])).toBeCloseTo(14.24)
    expect(baselineOffset(STYLE['Label/L'])).toBeCloseTo(21.36)
    expect(baselineOffset(STYLE['Data/XS'])).toBeCloseTo(14.04)
  })

  it('snaps Silkscreen glyph origins to whole pixels and leaves JetBrains Mono exact', () => {
    expect(textLine('Label/M', 'black', 'SWELL', { left: 523, top: 21 })).toContain('x="523 536 551 562 573" y="35"')
    expect(textLine('Data/XS', 'black', '1.3', { left: 590.84, top: 20 })).toContain('x="590.84 599.24 607.64" y="34"')
    expect(textLine('Label/M', 'black', 'AB', { left: 0.5, top: 0, snap: false })).toContain('y="14.24"')
  })
})
