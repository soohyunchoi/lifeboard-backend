import { INK, type InkName } from './ink'

/**
 * How a theme remaps the canvas inks, the way figma-history 014's swap() rebinds every ink variable in a cloned
 * frame (the map canvas and the tide chart included): cyanotype turns black into blue, night mode swaps paper and
 * black and then gives every text the contrast ink of its background (016).
 */
export interface CanvasInks {
  /** fills and strokes of everything but text */
  shape?: Partial<Record<InkName, InkName>>
  /** text fills; text marked `fixed` (it sits on a colored fill) keeps its ink */
  text?: Partial<Record<InkName, InkName>>
}

/** Concept 8: paper ↔ black; text on (former) paper turns paper, text on (former) black turns black. */
export const NIGHT_CANVAS: CanvasInks = {
  shape: { paper: 'black', black: 'paper' },
  text: { black: 'paper', paper: 'black', blue: 'paper' },
}

/** Concept 4: every black paint, text included, becomes blue. */
export const CYANOTYPE_CANVAS: CanvasInks = { shape: { black: 'blue' }, text: { black: 'blue' } }

const HEX_TO_INK = new Map<string, InkName>((Object.keys(INK) as InkName[]).map((k) => [INK[k].toUpperCase(), k]))

function remap(map: CanvasInks['shape'], hex: string): string {
  const from = HEX_TO_INK.get(hex.toUpperCase())
  const to = from && map?.[from]
  return to ? INK[to] : hex
}

/** True when the remap changes nothing. */
export function isIdentity(inks: CanvasInks | undefined): boolean {
  const changes = (m: CanvasInks['shape']) => !!m && Object.entries(m).some(([k, v]) => v && v !== k)
  return !inks || (!changes(inks.shape) && !changes(inks.text))
}

/**
 * Remap every ink in a canvas SVG document. Text elements are matched whole (their content is escaped, so it holds
 * no `<`) and only their opening tag is touched: a hex code inside a label is content, not a color.
 */
export function recolorSvg(svg: string, inks: CanvasInks | undefined): string {
  if (isIdentity(inks)) return svg
  return svg.replace(/<text\b[^>]*>[^<]*<\/text>|#[0-9A-Fa-f]{6}\b/g, (m) => {
    if (m[0] !== '<') return remap(inks!.shape, m)
    const open = m.indexOf('>') + 1
    const tag = m.slice(0, open)
    if (tag.includes('data-ink="fixed"')) return m
    return tag.replace(/#[0-9A-Fa-f]{6}\b/g, (h) => remap(inks!.text, h)) + m.slice(open)
  })
}
