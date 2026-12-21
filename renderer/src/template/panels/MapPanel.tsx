// Map panel (Figma 2:38, 32,88 760×552): Panel/Header, then the map canvas (754×505 at 3,44) as a pre-rendered
// PNG. The canvas SVG comes from mapCanvasSvg (src/template/canvas/map.ts), which gets payload.spot as it is (id
// included: one map frame shows both spots, the active one with the solid red pin); DashboardTemplate rasterizes
// it with resvg and the template fonts and passes the PNG data URI in. The title names the active spot.

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { PanelBody } from '../components/Panel'
import { PanelHeader } from '../components/PanelHeader'
import { textWidth } from '../measure'
import type { PanelLook } from '../theme'
import { DAY, MAP_TOKENS, PANELS, type Palette } from '../tokens'

/** The spot code used when the payload names none (the original single-spot design). */
export const DEFAULT_SPOT_SHORT = 'B90'
const TITLE_SUFFIX = ' // SWELL + WIND FIELD'
/** The Figma title, i.e. mapTitle for Beach 90th. */
export const MAP_TITLE = `${DEFAULT_SPOT_SHORT}${TITLE_SUFFIX}`
export const MAP_META = 'NORTH UP · 3 M/PX · © OSM'
/** Narrowest gap left between the title and the meta (Panel/Header's itemSpacing). */
const MIN_TITLE_GAP = 16

type Spot = Pick<RenderPayload['spot'], 'id' | 'short'>

/**
 * "<code> // SWELL + WIND FIELD" for the payload's spot: spot.short (e.g. B67), else the spot id upper-cased, else
 * B90. A code too wide to leave MIN_TITLE_GAP before the meta (short allows 6 wide glyphs) falls through to the
 * next one, so the title never runs into the meta.
 */
export function mapTitle(spot: Spot | undefined): string {
  const room = PANELS.Map[2] - 32 - (textWidth('Label/M', MAP_META) ?? 0) - MIN_TITLE_GAP
  const codes = [spot?.short?.trim(), typeof spot?.id === 'string' ? spot.id.toUpperCase() : undefined, DEFAULT_SPOT_SHORT]
  for (const code of codes) {
    if (!code) continue
    const title = `${code}${TITLE_SUFFIX}`
    const w = textWidth('Display/M', title)
    if (w === undefined || w <= room) return title
  }
  return MAP_TITLE
}

export interface MapPanelProps {
  payload: RenderPayload
  /** PNG data URI of the 754×505 map canvas; omitted → the canvas area stays panel paper */
  canvasSrc?: string
  pal?: Palette
  /** header bar inks (coded headers); default the palette's */
  look?: Pick<PanelLook, 'headerFill' | 'headerText'>
}

export function MapPanel({ payload, canvasSrc, pal = DAY, look }: MapPanelProps) {
  const [vw, vh] = MAP_TOKENS.viewport
  const [ox, oy] = MAP_TOKENS.offsetInPanel
  return (
    <PanelBody>
      {canvasSrc ? (
        <img
          src={canvasSrc}
          width={vw}
          height={vh}
          style={{ position: 'absolute', left: ox, top: oy, width: vw, height: vh }}
        />
      ) : null}
      <PanelHeader
        title={mapTitle(payload.spot)}
        meta={MAP_META}
        width={PANELS.Map[2]}
        pal={pal}
        fill={look?.headerFill}
        text={look?.headerText}
      />
    </PanelBody>
  )
}
