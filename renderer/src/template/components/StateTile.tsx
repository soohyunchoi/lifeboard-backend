// Figma component set "State Tile" (15:355; figma-history 010, 012, 013): the big call tile in the Conditions
// panel, on NYC Surf Co's 5-level scale. Variants by State: Don't Bother (red, 1 bar), Worth a Look (yellow, 2),
// Go Surf (green, 3), Firing (blue, 4), All-Time (black, 5). Props Call, Window, Window Note.
//
// 708×96, horizontal, padding 20, gap 20, centred, 3 px black stroke (counted in layout, like every stroked
// auto-layout frame in this file); signal bars (66×44); state word (Display/L) over the call note (Label/M);
// spacer; right-aligned Best Window block: label, chip (black, or paper on the black tile), note (Data/XS).
// StateTileWrap adds the 6 px hard black shadow and is 714×102, the box the tile occupies in the panel.

import type { CSSProperties } from 'react'
import type { Call } from '../../contract/payload'
import { DAY, textOn, type Palette } from '../tokens'
import { CALLS, callInk, callRank } from './ink'
import { Text } from './Text'

export type TileState = "Don't Bother" | 'Worth a Look' | 'Go Surf' | 'Firing' | 'All-Time'

export const TILE_STATES: readonly TileState[] = ["Don't Bother", 'Worth a Look', 'Go Surf', 'Firing', 'All-Time']

/** The tile variant for a payload call. */
export function tileStateFor(call: Call | string): TileState {
  return TILE_STATES[callRank(call)]
}

export const STATE_TILE = { width: 708, height: 96, shadow: 6, border: 3, pad: 20, gap: 20 } as const

/**
 * Tile, text and Best Window chip inks: the call ink (All-Time: the palette's black) with contrast text; the chip is
 * black (paper on the black All-Time tile), both through the palette's remap (night mode turns the chip paper).
 */
export function tileInks(state: TileState, pal: Palette = DAY): { bg: string; fg: string; chipBg: string; chipFg: string } {
  const allTime = state === 'All-Time'
  // TILE_STATES and CALLS share the 5-level order
  const bg = allTime ? pal.black : pal.ink[callInk(CALLS[Math.max(0, TILE_STATES.indexOf(state))])]
  const chipBg = allTime ? pal.paper : pal.ink.black
  return { bg, fg: textOn(pal, bg), chipBg, chipFg: textOn(pal, chipBg) }
}

/** Signal bars: 5 bars 10 wide at 14 px pitch, heights 12..44; the first `level` filled, the rest 2 px outlines. */
export function SignalBars({ level, color }: { level: number; color: string }) {
  return (
    <div style={{ display: 'flex', position: 'relative', flexShrink: 0, width: 66, height: 44 }}>
      {[0, 1, 2, 3, 4].map((i) => {
        const h = 12 + 8 * i
        return (
          <div
            key={i}
            style={{
              display: 'flex',
              position: 'absolute',
              left: i * 14,
              top: 44 - h,
              width: 10,
              height: h,
              boxSizing: 'border-box',
              ...(i < level ? { backgroundColor: color } : { border: `2px solid ${color}` }),
            }}
          />
        )
      })}
    </div>
  )
}

export interface StateTileProps {
  state: TileState
  /** Figma prop Call: the call note, e.g. "QUICK ONE BEFORE DARK" */
  call: string
  /** Figma prop Window, e.g. "NOW–4:58P" */
  window: string
  /** Figma prop Window Note, e.g. "LAST LIGHT · RISING" */
  windowNote: string
  pal?: Palette
  style?: CSSProperties
}

export function StateTile({ state, call, window, windowNote, pal = DAY, style }: StateTileProps) {
  const c = tileInks(state, pal)
  const level = TILE_STATES.indexOf(state) + 1
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: STATE_TILE.gap,
        width: STATE_TILE.width,
        height: STATE_TILE.height,
        boxSizing: 'border-box',
        padding: `0 ${STATE_TILE.pad}px`,
        border: `${STATE_TILE.border}px solid ${pal.black}`,
        backgroundColor: c.bg,
        overflow: 'hidden',
        ...style,
      }}
    >
      <SignalBars level={level} color={c.fg} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
        <Text s="Display/L" color={c.fg}>
          {state.toUpperCase()}
        </Text>
        <Text s="Label/M" color={c.fg}>
          {call}
        </Text>
      </div>
      <div style={{ display: 'flex', flexGrow: 1, minWidth: 1 }} />
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
        <Text s="Label/M" color={c.fg}>
          BEST WINDOW
        </Text>
        <div style={{ display: 'flex', padding: '4px 8px', backgroundColor: c.chipBg }}>
          <Text s="Label/M" color={c.chipFg}>
            {window}
          </Text>
        </div>
        <Text s="Data/XS" color={c.fg}>
          {windowNote}
        </Text>
      </div>
    </div>
  )
}

/** The tile placed with its 6 px hard shadow: a 714×102 box (State Tile Wrap). */
export function StateTileWrap(props: StateTileProps) {
  const { style, ...rest } = props
  const pal = props.pal ?? DAY
  const s = STATE_TILE.shadow
  return (
    <div
      style={{
        display: 'flex',
        position: 'relative',
        width: STATE_TILE.width + s,
        height: STATE_TILE.height + s,
        ...style,
      }}
    >
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          left: s,
          top: s,
          width: STATE_TILE.width,
          height: STATE_TILE.height,
          backgroundColor: pal.black,
        }}
      />
      <StateTile {...rest} style={{ position: 'absolute', left: 0, top: 0 }} />
    </div>
  )
}
