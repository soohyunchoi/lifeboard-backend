// Figma component set "Swell Row" (8:62), variants Primary / Standard: one swell component in the Conditions
// panel. A left bar (Primary: 6 px blue; Standard: 2 px black) runs the full row height; the content starts 18 px
// in either way. Content: a line with Values (Data/L, e.g. "1.3FT 11s"), the travel arrow and Dir (Data/M,
// e.g. "SE 135°", on the Values baseline), then Role (Label/M) 2 px below. The values line is 35 px (Figma's
// 35.2 px Data/L line, which the golden shows rounded: the role labels sit on whole pixels); rows 53 px at a
// 59 px pitch.

import type { CSSProperties } from 'react'
import { BASELINE_FIX, DAY, figmaBaseline, lineHeightPx, type Palette } from '../tokens'
import { GlyphArrow } from './GlyphArrow'
import { Text } from './Text'

export interface SwellRowProps {
  variant: 'Primary' | 'Standard'
  /** e.g. "1.3FT 11s"; pad the period so rows line up ("0.5FT  5s") */
  values: string
  /** e.g. "SE 135°" */
  dir: string
  /** e.g. "PRIMARY", "SECONDARY", "WIND WAVE" */
  role: string
  /** arrow bearing: the direction of travel (from + 180) */
  toward: number
  pal?: Palette
  style?: CSSProperties
}

/** Geometry measured on the golden export. */
export const SWELL_ROW = { height: 53, contentX: 18, valuesLine: 35, valuesToArrow: 18, arrowToDir: 14, roleGap: 2 } as const

/** Dir sits on the Values baseline: bottom-aligned in the line, then nudged by the difference in descent room. */
const DIR_DY =
  BASELINE_FIX['Data/M'] -
  (lineHeightPx('Data/L') - figmaBaseline('Data/L') - (lineHeightPx('Data/M') - figmaBaseline('Data/M')))

export function SwellRow({ variant, values, dir, role, toward, pal = DAY, style }: SwellRowProps) {
  const primary = variant === 'Primary'
  return (
    <div
      style={{
        display: 'flex',
        position: 'relative',
        flexDirection: 'column',
        gap: SWELL_ROW.roleGap,
        paddingLeft: SWELL_ROW.contentX,
        ...style,
      }}
    >
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: primary ? 6 : 2,
          backgroundColor: primary ? pal.ink.blue : pal.black,
        }}
      />
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', height: SWELL_ROW.valuesLine }}>
        <Text s="Data/L" color={pal.black}>
          {values}
        </Text>
        <GlyphArrow toward={toward} pal={pal} style={{ marginLeft: SWELL_ROW.valuesToArrow, marginTop: 1 }} />
        <Text s="Data/M" color={pal.black} style={{ marginLeft: SWELL_ROW.arrowToDir, alignSelf: 'flex-end', top: DIR_DY }}>
          {dir}
        </Text>
      </div>
      <Text s="Label/M" color={pal.black}>
        {role}
      </Text>
    </div>
  )
}
