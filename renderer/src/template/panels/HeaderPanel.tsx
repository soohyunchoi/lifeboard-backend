// Header panel (Figma 2:37, 0,0 1600×64): the active spot's name + subtitle on the left (payload.spot, so button B's
// spot switch renames it), its coordinates centred, LIVE/STALE chip,
// timestamp and next-refresh chip on the right (figma-history 009 "Status Line": x 32, 1536×64, centred row;
// left and right groups both FILL so the coordinates stay centred at x 800).

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { Rect } from '../components/Panel'
import { Text } from '../components/Text'
import { DAY, INK, PANELS, type Palette } from '../tokens'

/** JetBrains Mono advance: 600/1000 em. Data/S (16 px) fixed text boxes are ceil(chars × 9.6) wide. */
const MONO_ADVANCE = 0.6

/** "40.5842°N  73.8122°W" (4 dp, two spaces), from the spot's lat/lon. */
export function formatCoords(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S'
  const ew = lon >= 0 ? 'E' : 'W'
  return `${Math.abs(lat).toFixed(4)}°${ns}  ${Math.abs(lon).toFixed(4)}°${ew}`
}

/** A Data/S text in a fixed box ceil(width) × 22, vertically centred, as the header's Figma texts are. */
function MonoBox({ text, color }: { text: string; color: string }) {
  const w = Math.ceil([...text].length * 16 * MONO_ADVANCE)
  return (
    <Text s="Data/S" color={color} box={{ w, h: 22, valign: 'center' }}>
      {text}
    </Text>
  )
}

export interface HeaderPanelProps {
  payload: RenderPayload
  /** structural inks; pass DAY when the bar is cleared over art */
  pal?: Palette
  /** bar fill; null lets the background art show through */
  fill?: string | null
}

export function HeaderPanel({ payload, pal = DAY, fill = pal.black }: HeaderPanelProps) {
  const [x, y, w, h] = PANELS.Header
  const fg = fill ? pal.paper : INK.paper
  const live = payload.header.live
  return (
    <div
      data-panel="Header"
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
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          left: 32,
          top: 0,
          width: 1536,
          height: 64,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        {/* Spot: name + label, label nudged 16 px down so the baselines line up; a long name is clipped before the
            coordinates rather than drawn over them (spot.name allows 40 characters) */}
        <div style={{ display: 'flex', flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 16, minWidth: 0, overflow: 'hidden' }}>
          <Text s="Display/M" color={fg}>
            {payload.spot.name}
          </Text>
          <div style={{ display: 'flex', flexDirection: 'column', paddingTop: 16 }}>
            <Text s="Label/M" color={fg}>
              {payload.spot.subtitle ?? 'SURF REPORT'}
            </Text>
          </div>
        </div>
        <MonoBox text={formatCoords(payload.spot.lat, payload.spot.lon)} color={fg} />
        {/* Clock: right-aligned */}
        <div
          style={{
            display: 'flex',
            flex: 1,
            flexDirection: 'row',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: 16,
            minWidth: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexShrink: 0,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              backgroundColor: live ? INK.green : INK.red,
            }}
          >
            <Rect w={8} h={8} fill={INK.paper} />
            <Text s="Label/M" color={INK.paper}>
              {live ? 'LIVE' : 'STALE'}
            </Text>
          </div>
          <MonoBox text={`${payload.header.date_label} · ${payload.header.time_label}`} color={fg} />
          {/* 2 px paper stroke; like the Outline pill, Figma counts it in the chip's layout (130×28) */}
          <div
            style={{
              display: 'flex',
              flexShrink: 0,
              flexDirection: 'row',
              alignItems: 'center',
              padding: '4px 10px',
              backgroundColor: pal.black,
              border: `2px solid ${pal.paper}`,
            }}
          >
            <Text s="Label/M" color={pal.paper}>
              {`NEXT ${payload.header.next_refresh}`}
            </Text>
          </div>
        </div>
      </div>
    </div>
  )
}
