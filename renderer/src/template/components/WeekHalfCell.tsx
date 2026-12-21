// Figma component "Week/Half Cell" (10:144; figma-history 009, resized to 466×28 in 012): one AM or PM line of a
// Week Ahead day. Horizontal, padding 0 4 0 8, gap 12, centred: Period (Label/M in a 28×16 box), Surf (Data/M,
// 124×27), Wind (Data/S, 100×21), then the Call pill. Concept 3 (color blocks, figma-history 015) fills the half
// with its call's ink, sets the pill to Black and gives the texts the contrast ink (black on yellow, else paper).

import type { CSSProperties } from 'react'
import type { Call } from '../../contract/payload'
import { DAY, textOn, type Palette } from '../tokens'
import { callInk, callPillInk } from './ink'
import { Pill } from './Pill'
import { Text } from './Text'

export const WEEK_HALF = { width: 466, height: 28 } as const

export interface WeekHalfCellProps {
  /** "AM" | "PM" */
  period: string
  /** e.g. "1-2+FT" */
  surf: string
  /** e.g. "14MPH NNW" */
  wind: string
  /** nested Pill "Call": ink and label follow the call */
  call: Call
  width?: number
  pal?: Palette
  /** concept 3: fill the half with the call's ink */
  block?: boolean
  style?: CSSProperties
}

export function WeekHalfCell({ period, surf, wind, call, width = WEEK_HALF.width, pal = DAY, block = false, style }: WeekHalfCellProps) {
  const fill = block ? pal.ink[callInk(call)] : undefined
  const fg = fill ? textOn(pal, fill) : pal.black
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        width,
        height: WEEK_HALF.height,
        boxSizing: 'border-box',
        padding: '0 4px 0 8px',
        flexShrink: 0,
        ...(fill ? { backgroundColor: fill } : {}),
        ...style,
      }}
    >
      <Text s="Label/M" color={fg} box={{ w: 28, h: 16, valign: 'center' }}>
        {period}
      </Text>
      <Text s="Data/M" color={fg} box={{ w: 124, h: 27, valign: 'center' }}>
        {surf}
      </Text>
      <Text s="Data/S" color={fg} box={{ w: 100, h: 21, valign: 'center' }}>
        {wind}
      </Text>
      <Pill ink={block ? 'Black' : callPillInk(call)} label={call} pal={pal} />
    </div>
  )
}
