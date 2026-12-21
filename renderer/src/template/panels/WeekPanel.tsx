// Week Ahead panel (Figma 2:50, 544,664 600×472; rebuilt in figma-history 012 from NYC Surf Co's 7-day forecast,
// rating-bar fix in 013): the panel header, then a vertical Day List at (15, 47), 570 wide: seven Week/Day Rows
// (58 px) with a 2 px black divider between consecutive days (7 × 58 + 6 × 2 = 418 px, bottom at 465).

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import type { ModelVariant } from '../../contract/variants'
import { Divider, PanelBody, PanelHeader, WEEK_DAY, WeekDayRow } from '../components'
import { textWidth } from '../measure'
import { defaultLook, type PanelLook } from '../theme'
import { PANELS } from '../tokens'

export const WEEK_TITLE = 'THE WEEK AHEAD'

const LIST = { x: 15, y: 47 } as const

/**
 * Where the week's calls come from, for the header meta. The payload has no field for it, so it follows the
 * PayloadBuilder precedence over the sources the footer credits: NYC Surf Co, then Surfline, else the computed score.
 */
export function weekSource(footerSources: string | undefined): string {
  const s = (footerSources ?? '').toUpperCase()
  if (s.includes('NYC SURF CO')) return 'NYC SURF CO'
  if (s.includes('SURFLINE')) return 'SURFLINE'
  return 'MODEL'
}

/** Button D's label for each wave model, as the footer legend spells it (EURO/US). */
export const MODEL_LABEL: Record<ModelVariant, string> = { euro: 'EURO', us: 'US' }

/** The payload's optional forecast_model ('euro' | 'us'), if it has a valid one. */
export function forecastModel(payload: unknown): ModelVariant | undefined {
  const m = (payload as { forecast_model?: unknown } | null)?.forecast_model
  return m === 'euro' || m === 'us' ? m : undefined
}

/** Room for the header meta: panel width − 2 × 16 padding − the title − a 16 px gap. */
const metaRoom = () => PANELS.Week[2] - 32 - (textWidth('Display/M', WEEK_TITLE) ?? 0) - 16

/**
 * Header meta: "7 DAYS · NYC SURF CO", plus the wave model when the payload names one ("7 DAYS · NYC SURF CO ·
 * EURO"). When that is too long for the bar the day count goes first ("NYC SURF CO · EURO").
 */
export function weekMeta(days: number, source = 'NYC SURF CO', model?: ModelVariant): string {
  const base = `${days} DAYS · ${source}`
  if (!model) return base
  const full = `${base} · ${MODEL_LABEL[model]}`
  const w = textWidth('Label/M', full)
  return w === undefined || w <= metaRoom() ? full : `${source} · ${MODEL_LABEL[model]}`
}

export function WeekPanel(props: { payload: RenderPayload; look?: PanelLook }) {
  const { payload } = props
  const look = props.look ?? defaultLook(payload, 'Week')
  const pal = look.pal
  const days = payload.week
  return (
    <PanelBody>
      <div style={{ display: 'flex', position: 'absolute', left: LIST.x, top: LIST.y, width: WEEK_DAY.width, flexDirection: 'column' }}>
        {days.flatMap((d, i) => {
          const row = <WeekDayRow key={`d${i}`} day={d.dow} date={d.date} am={d.am} pm={d.pm} pal={pal} blocks={look.colorBlocks} />
          return i === 0 ? [row] : [<Divider key={`r${i}`} w={WEEK_DAY.width} pal={pal} />, row]
        })}
      </div>
      <PanelHeader
        title={WEEK_TITLE}
        meta={weekMeta(days.length, weekSource(payload.footer?.sources), forecastModel(payload))}
        width={PANELS.Week[2]}
        pal={pal}
        fill={look.headerFill}
        text={look.headerText}
      />
    </PanelBody>
  )
}
