// Header panel (Figma 2:37, 0,0 1600×64): the active spot's name + subtitle on the left (payload.spot, so button B's
// spot switch renames it), its coordinates centred; on the right the timestamp, the next-refresh chip, the LIVE/STALE
// chip and the battery slot (figma-history 009 "Status Line": x 32, 1536×64, centred row; left and right groups both
// FILL so the coordinates stay centred at x 800). The battery slot is the row's last item so its position is fixed
// whatever the text widths: the display unit draws its charge into it (batterySlot.ts).

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { Rect } from '../components/Panel'
import { BATTERY_BODY_STROKE, BATTERY_CHIP_BORDER, BATTERY_SLOT, type SlotRect } from '../batterySlot'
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

/** `rect` relative to the chip's top-left, for absolutely placed children. */
function inChip([x, y, w, h]: SlotRect): { x: number; y: number; w: number; h: number } {
  const [cx, cy] = BATTERY_SLOT.chip
  return { x: x - cx, y: y - cy, w, h }
}

/**
 * The blank battery chip (BATTERY_SLOT): fixed inks on every theme, so the firmware can paint paper and red into it
 * without knowing which theme is showing. Drawn as stacked rectangles rather than CSS borders so every edge lands on
 * the exact pixel the display contract names.
 */
function BatterySlot() {
  const [, , w, h] = BATTERY_SLOT.chip
  const b = BATTERY_CHIP_BORDER
  const body = inChip(BATTERY_SLOT.body)
  const s = BATTERY_BODY_STROKE
  return (
    <div data-slot="battery" style={{ display: 'flex', position: 'relative', flexShrink: 0, width: w, height: h }}>
      <Rect x={0} y={0} w={w} h={h} fill={INK.paper} />
      <Rect x={b} y={b} w={w - 2 * b} h={h - 2 * b} fill={INK.black} />
      <Rect x={body.x} y={body.y} w={body.w} h={body.h} fill={INK.paper} />
      <Rect x={body.x + s} y={body.y + s} w={body.w - 2 * s} h={body.h - 2 * s} fill={INK.black} />
      <Rect {...inChip(BATTERY_SLOT.nub)} fill={INK.paper} />
    </div>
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
        {/* Status: right-aligned, ending in the fixed battery slot */}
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
          <BatterySlot />
        </div>
      </div>
    </div>
  )
}
