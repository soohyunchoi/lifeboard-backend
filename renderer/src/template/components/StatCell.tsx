// Figma component "Stat Cell" (8:63): one of the four cells in the Conditions strip (WIND, TIDE, WATER, AIR).
// Vertical, gap 2, padding 8 top / 20 left (golden: cells 187×120). Label (Label/M); a 38 px value row with Value
// (Display/L, centred in the row), Unit (Data/M on the Value's baseline, 4 px after it) and an optional travel arrow
// (centred, 10 px after the unit); the Tag pill; Sub (Data/XS in a 22 px box, centred). Measured on the golden.

import type { CSSProperties, ReactNode } from 'react'
import { BASELINE_FIX, DAY, figmaBaseline, lineHeightPx, textOn, type Palette } from '../tokens'
import { GlyphArrow } from './GlyphArrow'
import type { PillInk } from './ink'
import { Pill } from './Pill'
import { Text } from './Text'

export interface StatCellProps {
  label: string
  value: string
  unit: string
  sub: string
  /** Figma "Show Arrow" + "Arrow": arrow bearing (direction of travel); omit for no arrow */
  arrow?: number
  /** Figma "Show Tag" + nested Pill "Tag"; omit for no tag */
  tag?: { ink: PillInk; label: string; padY?: number }
  /** cell width (default 187) */
  width?: number
  /** concept 3 (color blocks): a solid ink block behind the cell (187×120); its text takes the contrast ink */
  fill?: string
  pal?: Palette
  style?: CSSProperties
  /** extra nodes after the unit (rare) */
  children?: ReactNode
}

export const STAT_CELL = { width: 187, height: 120, padTop: 8, padLeft: 20, gap: 2, valueRowH: 38, unitGap: 4, arrowGap: 10, subH: 22 } as const

/** Vertical offset that puts the Unit's baseline on the Value's when both are centred in the value row. */
const UNIT_DY =
  figmaBaseline('Display/L') - lineHeightPx('Display/L') / 2 - (figmaBaseline('Data/M') - lineHeightPx('Data/M') / 2)

export function StatCell({ label, value, unit, sub, arrow, tag, width = STAT_CELL.width, fill, pal = DAY, style, children }: StatCellProps) {
  const fg = fill ? textOn(pal, fill) : pal.black
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: STAT_CELL.gap,
        width,
        padding: `${STAT_CELL.padTop}px 0 0 ${STAT_CELL.padLeft}px`,
        boxSizing: 'border-box',
        ...(fill ? { backgroundColor: fill, height: STAT_CELL.height } : {}),
        ...style,
      }}
    >
      <Text s="Label/M" color={fg}>
        {label}
      </Text>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', height: STAT_CELL.valueRowH }}>
        <Text s="Display/L" color={fg}>
          {value}
        </Text>
        <Text s="Data/M" color={fg} style={{ marginLeft: STAT_CELL.unitGap, top: UNIT_DY + BASELINE_FIX['Data/M'] }}>
          {unit}
        </Text>
        {children}
        {arrow !== undefined ? <GlyphArrow toward={arrow} color={fg} style={{ marginLeft: STAT_CELL.arrowGap }} /> : null}
      </div>
      {tag ? (
        <div style={{ display: 'flex' }}>
          <Pill ink={tag.ink} label={tag.label} padY={tag.padY} pal={pal} />
        </div>
      ) : null}
      <Text s="Data/XS" color={fg} box={{ h: STAT_CELL.subH, valign: 'center' }}>
        {sub}
      </Text>
    </div>
  )
}
