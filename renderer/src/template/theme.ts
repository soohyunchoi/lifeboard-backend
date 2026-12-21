// Theme resolution: a registry theme (themes/registry.ts) turned into the concrete inks every part of the
// dashboard draws with: page, header and footer bars, the button legend surface, panel fills and Panel/Header
// bars, the hard shadows, and the ink remap for the map and tide canvases.

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../contract/payload'
import type { ThemeId } from '../contract/variants'
import { CYANOTYPE_CANVAS, NIGHT_CANVAS, type CanvasInks } from './canvas/recolor'
import { callInk } from './components/ink'
import { PATTERN_GROUND } from './themes/patterns'
import { resolveThemeId, themeSpec, type BoxedPanel, type PageSpec, type ThemeSpec } from './themes/registry'
import { BOXED_PANELS, CYANOTYPE, DAY, INK, isLightInk, NIGHT, textOn, type Palette } from './tokens'

export { resolveThemeId, THEMES, THEME_SPECS, themeSpec, isThemeId } from './themes/registry'
export type { ThemeSpec, FooterMode, PageSpec, BoxedPanel } from './themes/registry'

/** Surface variants of the Button Legend (figma-history 022). */
export type LegendSurface = 'Paper' | 'Dark' | 'Paper Plate' | 'Dark Plate'

/** How one boxed panel draws: its inks, its fill and its Panel/Header bar. */
export interface PanelLook {
  pal: Palette
  /** panel fill, or null to let the page show through (graph paper) */
  fill: string | null
  /** Panel/Header bar fill and the ink of its title and meta */
  headerFill: string
  headerText: string
  /** concept 3: calls fill the forecast rows, stat cells are ink blocks, the due todo goes red */
  colorBlocks: boolean
  /** ink remap for the map and tide canvases */
  canvasInks?: CanvasInks
  /** draw the tide chart without its paper ground (the panel has no fill) */
  tideTransparent: boolean
}

export interface ResolvedTheme {
  id: ThemeId
  spec: ThemeSpec
  pal: Palette
  page: PageSpec
  /** page fill under everything: paper, the wash ink, the pattern's ground (art covers it) */
  pageFill: string
  /** header bar fill, or null when the art shows through */
  headerFill: string | null
  /** header bar inks: the theme's palette on a solid bar, DAY (paper text) over art */
  headerPal: Palette
  /** footer fill, or null when the page shows through */
  footerFill: string | null
  /** footer text and rule ink */
  footerText: string
  legend: LegendSurface
  /** shadow ink hex, or null (no shadows) */
  shadow: string | null
  panels: Record<BoxedPanel, PanelLook>
}

const PALETTES: Record<ThemeSpec['palette'], Palette> = { day: DAY, night: NIGHT, cyanotype: CYANOTYPE }
const CANVAS_INKS: Record<ThemeSpec['palette'], CanvasInks | undefined> = {
  day: undefined,
  night: NIGHT_CANVAS,
  cyanotype: CYANOTYPE_CANVAS,
}

/**
 * The legend variant for a footer, picked from the footer's own fill and text inks as figma-history 022 does:
 * light fill → Paper, dark fill → Dark, no fill → a plate of its own (Dark Plate under paper text, else Paper Plate).
 */
export function legendSurface(footerFill: string | null, footerText: string): LegendSurface {
  if (footerFill) return isLightInk(footerFill) ? 'Paper' : 'Dark'
  return footerText.toUpperCase() === INK.paper ? 'Dark Plate' : 'Paper Plate'
}

/** Concept 2's wash ink: today's call (yellow, Figma's sample, when there is no payload). */
function washInk(pal: Palette, payload?: Pick<RenderPayload, 'now'>): string {
  const call = payload?.now?.call
  return pal.ink[call ? callInk(call) : 'yellow']
}

/**
 * Resolve a registry theme into concrete inks. `payload` is only read by data-driven themes (concept 2's wash
 * follows today's call). Throws on an unknown theme id.
 */
export function resolveTheme(id: ThemeId, payload?: Pick<RenderPayload, 'now'>): ResolvedTheme {
  const spec = themeSpec(id)
  const pal = PALETTES[spec.palette]
  const page = spec.page
  const wash = page.kind === 'wash' ? washInk(pal, payload) : null
  const pageFill = wash ?? (page.kind === 'pattern' ? pal.ink[PATTERN_GROUND[page.pattern]] : pal.paper)

  let footerFill: string | null
  let footerText: string
  switch (spec.footer) {
    case 'paper':
      footerFill = pal.paper
      footerText = pal.black
      break
    case 'wash':
      footerFill = wash ?? pal.paper
      footerText = textOn(pal, footerFill)
      break
    case 'clear':
      footerFill = null
      footerText = pal.black
      break
    case 'clear-light':
      footerFill = null
      footerText = INK.paper
      break
    case 'clear-dark':
      footerFill = null
      footerText = INK.black
      break
    case 'strip':
      footerFill = pal.black
      footerText = pal.paper
      break
  }

  const panels = {} as Record<BoxedPanel, PanelLook>
  for (const name of BOXED_PANELS) {
    const coded = spec.panelHeaders?.[name]
    const headerFill = coded ? pal.ink[coded] : pal.black
    const clear = spec.clearPanels?.includes(name) ?? false
    panels[name] = {
      pal,
      fill: clear ? null : pal.paper,
      headerFill,
      headerText: textOn(pal, headerFill),
      colorBlocks: spec.colorBlocks ?? false,
      canvasInks: CANVAS_INKS[spec.palette],
      tideTransparent: name === 'Tide' && clear,
    }
  }

  const headerFill = spec.header === 'solid' ? pal.black : null
  return {
    id,
    spec,
    pal,
    page,
    pageFill,
    headerFill,
    headerPal: headerFill ? pal : DAY,
    footerFill,
    footerText,
    legend: legendSurface(footerFill, footerText),
    shadow: spec.shadow ? pal.ink[spec.shadow] : null,
    panels,
  }
}

/** The look of one panel when the payload renders on its own recommended theme (a panel rendered standalone). */
export function defaultLook(payload: RenderPayload, panel: BoxedPanel): PanelLook {
  return resolveTheme(resolveThemeId(payload.theme), payload).panels[panel]
}
