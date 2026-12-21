// Figma component set "Pill" (2:35): status chip, Label/M text, padding 4/8. Variants by Ink.
// Red = onshore / poor, Yellow = cross / fair, Green = offshore / good, Blue = swell, Black = neutral tag,
// Outline = secondary (paper with a 2 px black stroke that counts in layout, so it is 4 px taller and wider).

import type { CSSProperties } from 'react'
import { DAY, textOn, type Palette } from '../tokens'
import type { PillInk } from './ink'
import { Text } from './Text'

export interface PillProps {
  ink: PillInk
  label: string
  pal?: Palette
  /**
   * Vertical padding override. The Conditions AIR tag trims its Outline pill to 2 px so it matches the 24 px height
   * of the other tags (research/header-conditions-remaining.js).
   */
  padY?: number
  style?: CSSProperties
}

/**
 * Fill and text inks per variant: fills through the palette's ink remap (night swaps the Black and Outline pills,
 * cyanotype turns black blue), text in the contrast ink of its fill.
 */
export function pillColors(ink: PillInk, pal: Palette = DAY): { bg: string; fg: string; border?: string } {
  const on = (bg: string) => ({ bg, fg: textOn(pal, bg) })
  switch (ink) {
    case 'Red':
      return on(pal.ink.red)
    case 'Yellow':
      return on(pal.ink.yellow)
    case 'Green':
      return on(pal.ink.green)
    case 'Blue':
      return on(pal.ink.blue)
    case 'Black':
      return on(pal.black)
    case 'Outline':
      return { ...on(pal.paper), border: pal.black }
  }
}

export function Pill({ ink, label, pal = DAY, padY = 4, style }: PillProps) {
  const c = pillColors(ink, pal)
  return (
    <div
      style={{
        display: 'flex',
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        padding: `${padY}px 8px`,
        backgroundColor: c.bg,
        ...(c.border ? { border: `2px solid ${c.border}` } : {}),
        ...style,
      }}
    >
      <Text s="Label/M" color={c.fg}>
        {label}
      </Text>
    </div>
  )
}
