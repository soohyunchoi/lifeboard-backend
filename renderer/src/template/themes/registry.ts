// The registry of every Figma theme the template renders (button A cycles through all of them): the main frame,
// the eight color concepts (figma-history 014, fixed in 015/016) and the ten vibes (017), each reconstructed from the
// figma-history call that built it. Later calls override earlier ones; the Button Legend (021/022) is in every
// footer, its surface picked from the footer's own fill and text inks (theme.ts legendSurface).
//
// Where a Figma choice fails the legibility rule (HANDOFF §9: text over busy art needs a solid strip), the spec
// keeps the Figma value in `figmaHeader` / `figmaFooter` and says why; test/template/theme.test.ts re-measures it.
// Measured on the art PNGs, light pixels in the worst 48 px window under paper footer text: aurora, outrun,
// marine-layer 0%, riso-curl 3% (clear); vapor 6%, sun-rays 12%, noreaster 16%, dithered-dawn 18%, midnight 21%
// (moon glitter) → strip. aerial-shore has jetties crossing its footer (53% dark under black text) → strip.
// vapor's header band is 27% light under paper text → solid.

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { THEME_IDS, type ThemeId, type ThemeInfo } from '../../contract/variants'
import type { InkName, PanelName } from '../tokens'

export type BackgroundName = RenderPayload['theme']['background']
export type ArtBackground = Exclude<BackgroundName, 'none'>
export type BoxedPanel = Exclude<PanelName, 'Header' | 'Footer'>

/** Vector page patterns from figma-history 014 (themes/patterns.ts draws them). */
export type PatternName = 'graph-grid' | 'swell-lines'

/** What sits behind the panels. */
export type PageSpec =
  /** plain paper */
  | { kind: 'paper' }
  /** the page takes today's call ink (concept 2: "readable from across the room") */
  | { kind: 'wash' }
  /** a vector pattern (concepts 5 and 6) */
  | { kind: 'pattern'; pattern: PatternName }
  /** full-bleed 6-ink art, assets/backgrounds/<name>.png (concept 7 and the vibes) */
  | { kind: 'art'; background: ArtBackground }

/**
 * How the footer sits on the page:
 * - `paper`: solid paper footer, black text (the plain design)
 * - `wash`: filled with the page's wash ink, contrast text (concept 2)
 * - `clear`: no fill, black text over the page (graph paper)
 * - `clear-light` / `clear-dark`: no fill, paper / black text and rule over the art
 * - `strip`: a solid black strip with paper text, for art too busy to read text over
 */
export type FooterMode = 'paper' | 'wash' | 'clear' | 'clear-light' | 'clear-dark' | 'strip'

export interface ThemeSpec extends ThemeInfo {
  /** the payload theme.background (derive's recommendation) this theme renders, if any */
  background?: ArtBackground
  /** ink remap: day, night (concept 8: paper ↔ black + contrast text), cyanotype (concept 4: black → blue) */
  palette: 'day' | 'night' | 'cyanotype'
  page: PageSpec
  /** main header bar: solid, or cleared so the art shows through (paper text) */
  header: 'solid' | 'clear'
  footer: FooterMode
  /** Figma's own choice where `header` / `footer` deviate from it for legibility */
  figmaHeader?: 'solid' | 'clear'
  figmaFooter?: FooterMode
  /** 8 px hard offset shadow ink behind the five boxed panels, or null */
  shadow: InkName | null
  /** boxed panels drawn without their paper fill, so the page shows through (graph paper: all but the map) */
  clearPanels?: readonly BoxedPanel[]
  /** coded Panel/Header bar inks (concept 1); text on them takes the contrast ink */
  panelHeaders?: Readonly<Partial<Record<BoxedPanel, InkName>>>
  /** concept 3: calls fill the forecast rows, stat cells are solid ink blocks, the due todo goes red */
  colorBlocks?: boolean
  /** the note under the frame on the Figma board */
  note: string
}

const ART_ROWS: ReadonlyArray<Omit<ThemeSpec, 'palette' | 'page' | 'hasPicture'> & { background: ArtBackground }> = [
  {
    id: 'v1-outrun',
    name: 'Vibe 1 — Outrun B90',
    figmaNodeId: '23:2932',
    background: 'outrun',
    header: 'clear',
    footer: 'clear-light',
    shadow: 'red',
    note: 'Synthwave sun with cut stripes over a red/blue perspective grid sea.',
  },
  {
    id: 'v2-midnight-swell',
    name: 'Vibe 2 — Midnight swell',
    figmaNodeId: '23:3193',
    background: 'midnight',
    header: 'clear',
    footer: 'strip',
    figmaFooter: 'clear-light',
    shadow: 'yellow',
    note: 'Moon glow, star field, Rockaway skyline lights, moonlight glitter column.',
  },
  {
    id: 'v3-aurora',
    name: 'Vibe 3 — Aurora',
    figmaNodeId: '23:3454',
    background: 'aurora',
    header: 'clear',
    footer: 'clear-light',
    shadow: 'green',
    note: 'Green-to-blue curtains with a broken reflection on a black sea.',
  },
  {
    id: 'v4-model-run',
    name: 'Vibe 4 — Model run',
    figmaNodeId: '23:3715',
    background: 'model-run',
    header: 'solid',
    footer: 'paper',
    shadow: 'black',
    note: 'The swell as a wave-model heat map: blue to green to yellow to red, with contours; B90 in red.',
  },
  {
    id: 'v5-aerial-shore',
    name: 'Vibe 5 — Aerial shore',
    figmaNodeId: '23:3976',
    background: 'aerial-shore',
    header: 'clear',
    footer: 'strip',
    figmaFooter: 'clear-dark',
    shadow: 'black',
    note: 'Top-down beach: deep blue to turquoise, foam lines, two jetties, umbrellas on the sand.',
  },
  {
    id: 'v6-riso-curl',
    name: 'Vibe 6 — Riso curl',
    figmaNodeId: '23:4237',
    background: 'riso-curl',
    header: 'clear',
    footer: 'clear-light',
    shadow: 'black',
    note: 'Layered swells in risograph gradients under a hot sun, spray off each crest.',
  },
  {
    id: 'v7-sun-rays',
    name: 'Vibe 7 — Sun rays',
    figmaNodeId: '23:4498',
    background: 'sun-rays',
    header: 'clear',
    footer: 'strip',
    figmaFooter: 'clear-light',
    shadow: 'black',
    note: 'Rising-sun burst: alternating ray gradients from the horizon, paper-white core.',
  },
  {
    id: 'v8-marine-layer',
    name: 'Vibe 8 — Marine layer',
    figmaNodeId: '23:4759',
    background: 'marine-layer',
    header: 'solid',
    footer: 'clear-light',
    shadow: 'black',
    note: 'Soft fog banks over pale water, faint lifeguard stand and boardwalk rail.',
  },
  {
    id: 'v9-noreaster',
    name: "Vibe 9 — Nor'easter",
    figmaNodeId: '23:5020',
    background: 'noreaster',
    header: 'clear',
    footer: 'strip',
    figmaFooter: 'clear-light',
    shadow: 'red',
    note: 'Storm mode: cloud wall, red-edged lightning, rain slant, whitecaps.',
  },
  {
    id: 'v10-vapor-mesh',
    name: 'Vibe 10 — Vapor mesh',
    figmaNodeId: '23:5281',
    background: 'vapor',
    header: 'solid',
    figmaHeader: 'clear',
    footer: 'strip',
    figmaFooter: 'clear-light',
    shadow: 'black',
    note: 'Pure mesh gradient: all six inks blended and warped. Max vibe.',
  },
]

/** Every theme, in THEME_IDS order (main, concepts 1–8, vibes 1–10). */
export const THEME_SPECS: readonly ThemeSpec[] = [
  {
    id: 'main',
    name: 'Inky Impression 13.3 — Surf Dashboard (1600×1200 landscape)',
    figmaNodeId: '2:36',
    hasPicture: false,
    palette: 'day',
    page: { kind: 'paper' },
    header: 'solid',
    footer: 'paper',
    shadow: null,
    note: 'The plain paper design (golden export 2026-12-11).',
  },
  {
    id: 'c1-coded-headers',
    name: 'Concept 1 — Coded headers',
    figmaNodeId: '19:602',
    hasPicture: false,
    palette: 'day',
    page: { kind: 'paper' },
    header: 'solid',
    footer: 'paper',
    shadow: null,
    panelHeaders: { Map: 'blue', Conditions: 'yellow', Tide: 'blue', Week: 'green', 'Slot (Todos)': 'red' },
    note: "Title bars carry meaning: blue = water data, yellow = today's state, green = outlook, red = todos.",
  },
  {
    id: 'c2-state-wash',
    name: 'Concept 2 — State wash',
    figmaNodeId: '19:867',
    hasPicture: false,
    palette: 'day',
    page: { kind: 'wash' },
    header: 'solid',
    footer: 'wash',
    shadow: null,
    note: "The whole page takes today's call color, so you can read it from across the room.",
  },
  {
    id: 'c3-color-blocks',
    name: 'Concept 3 — Color blocks',
    figmaNodeId: '19:1122',
    hasPicture: false,
    palette: 'day',
    page: { kind: 'paper' },
    header: 'solid',
    footer: 'paper',
    shadow: null,
    colorBlocks: true,
    note: 'Calls fill whole forecast rows; stat cells are solid ink blocks; the due todo goes red.',
  },
  {
    id: 'c4-cyanotype',
    name: 'Concept 4 — Cyanotype',
    figmaNodeId: '19:1586',
    hasPicture: false,
    palette: 'cyanotype',
    page: { kind: 'paper' },
    header: 'solid',
    footer: 'paper',
    shadow: null,
    note: 'Every black stroke and bar becomes blue ink, like a blueprint; status colors stay.',
  },
  {
    id: 'c5-graph-paper',
    name: 'Concept 5 — Graph paper',
    figmaNodeId: '19:2132',
    hasPicture: false,
    palette: 'day',
    page: { kind: 'pattern', pattern: 'graph-grid' },
    header: 'solid',
    footer: 'clear',
    shadow: null,
    clearPanels: ['Conditions', 'Tide', 'Week', 'Slot (Todos)'],
    note: 'Pattern: a blue 16 px engineering grid runs under every panel except the map.',
  },
  {
    id: 'c6-swell-lines',
    name: 'Concept 6 — Swell lines',
    figmaNodeId: '19:2389',
    hasPicture: true,
    background: 'swell-lines',
    palette: 'day',
    page: { kind: 'pattern', pattern: 'swell-lines' },
    header: 'solid',
    footer: 'paper',
    shadow: null,
    note: 'Pattern: stepped pixel swell lines in paper on a blue page frame every panel.',
  },
  {
    id: 'c7-dithered-dawn',
    name: 'Concept 7 — Dithered dawn',
    figmaNodeId: '19:2646',
    hasPicture: true,
    background: 'dithered-dawn',
    palette: 'day',
    page: { kind: 'art', background: 'dithered-dawn' },
    header: 'clear',
    footer: 'strip',
    figmaFooter: 'clear-light',
    shadow: 'black',
    note: 'Image: a 6-ink dithered sunrise behind everything; panels float on hard 1-bit shadows.',
  },
  {
    id: 'c8-night-mode',
    name: 'Concept 8 — Night mode',
    figmaNodeId: '19:2907',
    hasPicture: false,
    palette: 'night',
    page: { kind: 'paper' },
    header: 'solid',
    footer: 'paper',
    shadow: null,
    note: 'Inverted: black paper, white type, inks glow. Swap at sunset.',
  },
  ...ART_ROWS.map((r): ThemeSpec => ({ ...r, hasPicture: true, palette: 'day', page: { kind: 'art', background: r.background } })),
]

/** The registry as the contract's ThemeInfo list (THEME_IDS order). */
export const THEMES: readonly ThemeInfo[] = THEME_SPECS.map(({ id, name, figmaNodeId, hasPicture }) => ({ id, name, figmaNodeId, hasPicture }))

const BY_ID = new Map<string, ThemeSpec>(THEME_SPECS.map((t) => [t.id, t]))

export function isThemeId(id: unknown): id is ThemeId {
  return typeof id === 'string' && BY_ID.has(id)
}

/** The spec of a theme; throws on an id that isn't in the registry. */
export function themeSpec(id: ThemeId): ThemeSpec {
  const t = BY_ID.get(id)
  if (!t) throw new Error(`unknown theme id ${JSON.stringify(id)}; expected one of ${THEME_IDS.join(', ')}`)
  return t
}

const BY_BACKGROUND = new Map<string, ThemeId>(THEME_SPECS.filter((t) => t.background).map((t) => [t.background!, t.id]))

/**
 * Map the payload's automatic theme recommendation (derive selectTheme: background + mode) onto a registry theme:
 * an art or pattern background → the theme built on it (swell-lines → concept 6, dithered-dawn → concept 7, the rest
 * → their vibe); no background → main by day, concept 8 (night mode) by night. The art themes are day designs, so
 * `mode` only matters without a background. Unknown or missing input → main.
 */
export function resolveThemeId(theme: RenderPayload['theme'] | undefined): ThemeId {
  const bg = theme?.background
  if (bg && bg !== 'none') return BY_BACKGROUND.get(bg) ?? 'main'
  return theme?.mode === 'night' ? 'c8-night-mode' : 'main'
}
