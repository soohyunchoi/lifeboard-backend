// Figma component "Tide/Next Cell" (10:171, figma-history 009): vertical, gap 2: a 28 px row (gap 6, centred)
// with the Type pill (HI blue, LO outline, which is 28 tall) and Time (Data/M), then Detail (Data/S).

import type { CSSProperties } from 'react'
import { DAY, type Palette } from '../tokens'
import { Pill } from './Pill'
import { Text } from './Text'

export interface TideNextCellProps {
  /** "HI" → blue pill, "LO" → outline pill */
  type: 'HI' | 'LO'
  /** e.g. "7:49P" */
  time: string
  /** e.g. "3.6FT WED" */
  detail: string
  pal?: Palette
  style?: CSSProperties
}

export function TideNextCell({ type, time, detail, pal = DAY, style }: TideNextCellProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0, ...style }}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, height: 28 }}>
        <Pill ink={type === 'HI' ? 'Blue' : 'Outline'} label={type} pal={pal} />
        <Text s="Data/M" color={pal.black}>
          {time}
        </Text>
      </div>
      <Text s="Data/S" color={pal.black}>
        {detail}
      </Text>
    </div>
  )
}
