// Shared contract for the render matrix: every Figma theme (button A), dashboard vs picture view (button B),
// and the Euro vs US forecast model (button D). Button C (poll length) is device-side only.
// Button B: tap = switch spot (Beach 90th / Beach 67th), long-press = dashboard vs picture view.

/** The 19 themes in the Figma file, by slug. `main` is the plain paper design (frame 2:36). */
export const THEME_IDS = [
  'main',
  'c1-coded-headers', 'c2-state-wash', 'c3-color-blocks', 'c4-cyanotype',
  'c5-graph-paper', 'c6-swell-lines', 'c7-dithered-dawn', 'c8-night-mode',
  'v1-outrun', 'v2-midnight-swell', 'v3-aurora', 'v4-model-run', 'v5-aerial-shore',
  'v6-riso-curl', 'v7-sun-rays', 'v8-marine-layer', 'v9-noreaster', 'v10-vapor-mesh',
] as const
export type ThemeId = (typeof THEME_IDS)[number]

export interface ThemeInfo {
  id: ThemeId
  /** display name as in Figma, e.g. "Vibe 4 — Model run" */
  name: string
  /** Figma frame node id, e.g. "23:3715" */
  figmaNodeId: string
  /** true when the theme has full-bleed art the picture view (button B) can show on its own */
  hasPicture: boolean
}

/** Button D: which wave model drives the forecast fields. `euro` = ECMWF, `us` = NOAA GFS-Wave / WaveWatch III. */
export const MODEL_VARIANTS = ['euro', 'us'] as const
export type ModelVariant = (typeof MODEL_VARIANTS)[number]

/** Button B tap: which surf spot. Both sit on one map frame; the active one gets the solid red pin. */
export const SPOT_IDS = ['b90', 'b67'] as const
export type SpotId = (typeof SPOT_IDS)[number]
/** The spot shown when none is chosen: first in the surf payload, and the one at the original frame paths. */
export const DEFAULT_SPOT_ID: SpotId = 'b90'

export interface RenderOptions {
  /** render this theme instead of the payload's own theme recommendation */
  themeId?: ThemeId
}

export interface BuildOptions {
  /** which forecast model the payload's forecast-derived fields come from (default 'euro') */
  model?: ModelVariant
  /** which surf spot the payload is for (default 'b90') */
  spot?: SpotId
}
