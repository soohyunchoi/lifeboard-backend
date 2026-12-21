// Footer panel (Figma 2:58, 0,1152 1600×48): a 3 px rule, then a 1536×45 row at x 32 with space-between:
// Sources (SRC + list), the Button Legend (figma-history 021/022), Status (UPDATED + detail).

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { ButtonLegend } from '../components/ButtonLegend'
import { Rect } from '../components/Panel'
import { Text } from '../components/Text'
import type { LegendSurface } from '../theme'
import { DAY, PANELS, RULES } from '../tokens'

export interface FooterPanelProps {
  payload: RenderPayload
  /** footer fill; null lets the art show through (default paper) */
  fill?: string | null
  /** text and rule ink (default black) */
  text?: string
  legend?: LegendSurface
}

/** The status line: "4:30P · NEXT 4:45P · INKY IMPRESSION 13.3 · SPECTRA 6". */
export function footerStatus(footer: RenderPayload['footer']): string {
  return `${footer.updated} · NEXT ${footer.next} · INKY IMPRESSION 13.3 · SPECTRA 6`
}

export function FooterPanel({ payload, fill = DAY.paper, text = DAY.black, legend = 'Paper' }: FooterPanelProps) {
  const [x, y, w, h] = PANELS.Footer
  return (
    <div
      data-panel="Footer"
      style={{
        display: 'flex',
        position: 'absolute',
        left: x,
        top: y,
        width: w,
        height: h,
        ...(fill ? { backgroundColor: fill } : {}),
      }}
    >
      <Rect x={0} y={0} w={w} h={RULES.panel_border_px} fill={text} />
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          left: 32,
          top: 3,
          width: 1536,
          height: 45,
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1, minWidth: 0 }}>
          <Text s="Label/M" color={text}>
            SRC
          </Text>
          <Text s="Data/XS" color={text}>
            {payload.footer.sources}
          </Text>
        </div>
        <ButtonLegend surface={legend} />
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <Text s="Label/M" color={text}>
            UPDATED
          </Text>
          <Text s="Data/XS" color={text}>
            {footerStatus(payload.footer)}
          </Text>
        </div>
      </div>
    </div>
  )
}
