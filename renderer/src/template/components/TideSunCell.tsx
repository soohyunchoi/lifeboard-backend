// Figma component "Tide/Sun Cell" (10:168, figma-history 009): vertical, gap 4: Label (Label/M) over Value
// (Data/M), both hugging their text.

import type { CSSProperties } from 'react'
import { DAY, type Palette } from '../tokens'
import { Text } from './Text'

export interface TideSunCellProps {
  label: string
  value: string
  pal?: Palette
  style?: CSSProperties
}

export function TideSunCell({ label, value, pal = DAY, style }: TideSunCellProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0, ...style }}>
      <Text s="Label/M" color={pal.black}>
        {label}
      </Text>
      <Text s="Data/M" color={pal.black}>
        {value}
      </Text>
    </div>
  )
}
