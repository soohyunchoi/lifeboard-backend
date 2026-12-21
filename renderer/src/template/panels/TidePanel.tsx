// Tide + Light panel (Figma 2:46, 32,664 496×472; built in figma-history 009). Panel-relative layout:
//
//   y 52       the tide chart (tideChartSvg, 468×236 at x 12), rasterized and embedded as a PNG
//   y 298      2 px rule (x 16, 464 wide)
//   y 308      Sun Row: four Tide/Sun Cells, each fixed at its ceil'd hug width, spaced floor((464 − Σw) / 3)
//   y 366      2 px rule
//   y 376      Next Tides: "NEXT TIDES" label, gap 8, then up to four Tide/Next Cells spaced like the sun row

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { tideChartSvg } from '../canvas/tide'
import { Divider, PanelBody, PanelHeader, Text, TideNextCell, TideSunCell } from '../components'
import { figmaTextWidth } from '../measure'
import { svgToPngDataUri } from '../raster'
import { defaultLook, type PanelLook } from '../theme'
import { PANELS, TIDE_TOKENS } from '../tokens'

type Tide = RenderPayload['tide']

export const TIDE_TITLE = 'TIDE + LIGHT'

/** CO-OPS names for payloads without tide.station_name ("8516881 E ROCKAWAY INLET", figma-history 003). */
const STATION_NAMES: Record<string, string> = { '8516881': 'E ROCKAWAY INLET' }
const DEFAULT_STATION = '8516881'
/** Narrowest gap left between the title and the meta; the golden's "8516881 E ROCKAWAY INLET" leaves 13. */
const MIN_META_GAP = 12

const ROW = { x: 16, w: 464 } as const
const G = {
  ruleSun: 298,
  sunY: 308,
  ruleTides: 366,
  nextY: 376,
  nextGap: 8,
  /** "NEXT TIDES" is a Label/M text box resized to ceil(16) = 16 tall */
  nextLabelH: 16,
} as const

/** Figma's box width of a text (0 before the fonts are registered). */
const w = (s: Parameters<typeof figmaTextWidth>[0], t: string) => figmaTextWidth(s, t) ?? 0

/**
 * Header meta: "<station id> <station name>" (e.g. "8516881 E ROCKAWAY INLET"). The name is tide.station_name when
 * the payload has one, else a known CO-OPS name for the id. When both don't fit beside the title (station_name
 * allows 24 characters) the name alone is used, then the id alone. A missing id is the default CO-OPS station.
 */
export function tideMeta(station: string | undefined, stationName?: string): string {
  const id = station?.trim() || DEFAULT_STATION
  const name = stationName?.trim() || STATION_NAMES[id]
  if (!name) return id
  const room = PANELS.Tide[2] - 32 - w('Display/M', TIDE_TITLE) - MIN_META_GAP
  const both = name.startsWith(`${id} `) || name === id ? name : `${id} ${name}`
  for (const meta of [both, name]) if (w('Label/M', meta) <= room) return meta
  return id
}

/** The four sun cells, in row order. */
export function sunCells(sun: Tide['sun']): Array<{ label: string; value: string }> {
  return [
    { label: 'FIRST LIGHT', value: sun.first_light },
    { label: 'SUNRISE', value: sun.sunrise },
    { label: 'SUNSET', value: sun.sunset },
    { label: 'LAST LIGHT', value: sun.last_light },
  ]
}

/** Hug width of a Tide/Sun Cell (Label/M over Data/M), as the fixed width Figma resized the instance to. */
export function sunCellWidth(c: { label: string; value: string }): number {
  return Math.ceil(Math.max(w('Label/M', c.label), w('Data/M', c.value)))
}

/** Hug width of a Tide/Next Cell: max(pill + 6 + time, detail). HI is a Blue pill, LO an Outline pill (+2 px stroke each side). */
export function nextCellWidth(c: { type: 'HI' | 'LO'; time: string; detail: string }): number {
  const pill = w('Label/M', c.type) + 16 + (c.type === 'LO' ? 4 : 0)
  return Math.ceil(Math.max(pill + 6 + w('Data/M', c.time), w('Data/S', c.detail)))
}

/**
 * Gap that spreads fixed-width items over the row like Figma's floor((464 − Σw) / 3) for four cells. With fewer
 * cells (tide.next may hold 0–4) the missing ones count at the average width, so the cells keep a four-column
 * pitch instead of flying to the row ends.
 */
export function spreadGap(widths: readonly number[], rowW: number = ROW.w, columns = 4): number {
  const n = widths.length
  if (n === 0) return 0
  const sum = widths.reduce((a, b) => a + b, 0)
  const full = n >= columns ? sum : (sum * columns) / n
  const slots = Math.max(n, columns) - 1
  return Math.max(0, Math.floor((rowW - full) / slots))
}

/** Narrowest gap between Next Tides cells before the last cells are dropped (the golden sample uses 6 px). */
export const MIN_NEXT_GAP = 6

/**
 * How many Next Tides cells fit the row with at least `minGap` between them. Four long times ("10:09A", "10:06P")
 * are wider than the 464 px row, and overlapping cells read as garbage, so later tides drop off the end instead.
 */
export function fittingCells(widths: readonly number[], rowW: number = ROW.w, minGap = MIN_NEXT_GAP): number {
  let n = widths.length
  while (n > 1 && widths.slice(0, n).reduce((a, b) => a + b, 0) + minGap * (n - 1) > rowW) n--
  return n
}

/**
 * The chart as a PNG data URI in a panel look's inks, or undefined if the canvas fails (the panel then renders
 * without it rather than taking the whole dashboard down).
 */
export function tideChartSrc(tide: Tide, look?: Pick<PanelLook, 'canvasInks' | 'tideTransparent'>): string | undefined {
  try {
    return svgToPngDataUri(tideChartSvg(tide, { inks: look?.canvasInks, transparent: look?.tideTransparent }))
  } catch (err) {
    console.error('tide chart failed; rendering the tide panel without it', err)
    return undefined
  }
}

/**
 * `chartSrc`: the pre-rendered chart (DashboardTemplate caches one per look); omitted → rendered here, null → none.
 */
export function TidePanel(props: { payload: RenderPayload; look?: PanelLook; chartSrc?: string | null }) {
  const { payload } = props
  const look = props.look ?? defaultLook(payload, 'Tide')
  const tide = payload.tide
  const pal = look.pal
  const [cx, cy, cw, ch] = TIDE_TOKENS.frameInPanel
  const src = props.chartSrc === undefined ? tideChartSrc(tide, look) : (props.chartSrc ?? undefined)
  const sun = sunCells(tide.sun)
  const sunW = sun.map(sunCellWidth)
  const allNext = tide.next as ReadonlyArray<{ type: 'HI' | 'LO'; time: string; detail: string }>
  const allNextW = allNext.map(nextCellWidth)
  const shown = fittingCells(allNextW)
  const next = allNext.slice(0, shown)
  const nextW = allNextW.slice(0, shown)
  return (
    <PanelBody>
      {src ? <img src={src} width={cw} height={ch} style={{ position: 'absolute', left: cx, top: cy, width: cw, height: ch }} /> : null}

      <Divider x={ROW.x} y={G.ruleSun} w={ROW.w} pal={pal} />
      <div style={{ display: 'flex', position: 'absolute', left: ROW.x, top: G.sunY, flexDirection: 'row', gap: spreadGap(sunW) }}>
        {sun.map((c, i) => (
          <TideSunCell key={c.label} label={c.label} value={c.value} pal={pal} style={{ width: sunW[i] }} />
        ))}
      </div>

      <Divider x={ROW.x} y={G.ruleTides} w={ROW.w} pal={pal} />
      <div style={{ display: 'flex', position: 'absolute', left: ROW.x, top: G.nextY, width: ROW.w, flexDirection: 'column', gap: G.nextGap }}>
        <Text s="Label/M" color={pal.black} box={{ h: G.nextLabelH, valign: 'center' }}>
          NEXT TIDES
        </Text>
        <div style={{ display: 'flex', flexDirection: 'row', gap: Math.max(MIN_NEXT_GAP, spreadGap(nextW)) }}>
          {next.map((c, i) => (
            <TideNextCell key={i} type={c.type} time={c.time} detail={c.detail} pal={pal} style={{ width: nextW[i] }} />
          ))}
        </div>
      </div>

      <PanelHeader title={TIDE_TITLE} meta={tideMeta(tide.station, tide.station_name)} width={PANELS.Tide[2]} pal={pal} fill={look.headerFill} text={look.headerText} />
    </PanelBody>
  )
}
