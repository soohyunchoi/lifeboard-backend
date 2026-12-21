// Figma component "Week/Day Row" (10:150; figma-history 009, resized to 570×58 in 012, bar fix in 013): one day
// of the Week Ahead. Horizontal, no gap: Rating Bar (8 px, ink of the day's best call), Day column (96 wide,
// padding-left 14, gap 2, centred: Day Display/M in 72×40, Date Label/M in 80×16), then the AM and PM Half Cells
// stacked with a 2 px gap, centred.

import type { CSSProperties } from 'react'
import type { Call } from '../../contract/payload'
import { DAY, type Palette } from '../tokens'
import { callInk, callRank } from './ink'
import { Text } from './Text'
import { WEEK_HALF, WeekHalfCell } from './WeekHalfCell'

export const WEEK_DAY = { width: 570, height: 58, bar: 8, dayCol: 96 } as const

export interface WeekHalf {
  surf: string
  wind: string
  call: Call
}

export interface WeekDayRowProps {
  /** e.g. "FRI" */
  day: string
  /** e.g. "TODAY", "DEC 12" */
  date: string
  am: WeekHalf
  pm: WeekHalf
  pal?: Palette
  /** concept 3 (color blocks): each half is filled with its call's ink */
  blocks?: boolean
  style?: CSSProperties
}

/** Rating bar ink: the better of the AM and PM calls (013), through the palette's remap. */
export function ratingBarInk(am: Call, pm: Call, pal: Palette = DAY): string {
  const best = callRank(am) >= callRank(pm) ? am : pm
  return pal.ink[callInk(best)]
}

export function WeekDayRow({ day, date, am, pm, pal = DAY, blocks = false, style }: WeekDayRowProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'row', width: WEEK_DAY.width, height: WEEK_DAY.height, flexShrink: 0, ...style }}>
      <div style={{ display: 'flex', width: WEEK_DAY.bar, height: WEEK_DAY.height, flexShrink: 0, backgroundColor: ratingBarInk(am.call, pm.call, pal) }} />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 2,
          width: WEEK_DAY.dayCol,
          height: WEEK_DAY.height,
          boxSizing: 'border-box',
          paddingLeft: 14,
          flexShrink: 0,
        }}
      >
        <Text s="Display/M" color={pal.black} box={{ w: 72, h: 40 }}>
          {day}
        </Text>
        <Text s="Label/M" color={pal.black} box={{ w: 80, h: 16, valign: 'center' }}>
          {date}
        </Text>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2, flexGrow: 1 }}>
        <WeekHalfCell period="AM" {...am} width={WEEK_HALF.width} pal={pal} block={blocks} />
        <WeekHalfCell period="PM" {...pm} width={WEEK_HALF.width} pal={pal} block={blocks} />
      </div>
    </div>
  )
}
