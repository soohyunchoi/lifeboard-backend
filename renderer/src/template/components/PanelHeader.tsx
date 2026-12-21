// Figma component "Panel/Header" (2:20): the 44 px black title bar at the top of every boxed panel.
// Horizontal auto-layout, space-between, centered, padding 0 16, gap 16. Title Display/M, Meta Label/M, both paper.

import type { ReactNode } from 'react'
import { DAY, RULES, type Palette } from '../tokens'
import { Text } from './Text'

export interface PanelHeaderProps {
  /** Figma prop Title */
  title: string
  /** Figma prop Meta. A string renders as Label/M; pass nodes for a meta with an icon (e.g. the green AS OF dot). */
  meta: ReactNode
  /** panel width (the header spans the panel); default 760 */
  width?: number
  pal?: Palette
  /** bar fill (default the palette's black; coded headers recolor it) */
  fill?: string
  /** title and string-meta ink (default the palette's paper) */
  text?: string
}

export function PanelHeader({ title, meta, width = 760, pal = DAY, fill = pal.black, text = pal.paper }: PanelHeaderProps) {
  return (
    <div
      style={{
        display: 'flex',
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height: RULES.panel_header_h,
        boxSizing: 'border-box',
        padding: '0 16px',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        // Figma's SPACE_BETWEEN ignores itemSpacing (16 in the component): a long meta may come closer than 16 px
        // (the Tide header's gap is 13 on the golden), so no flex gap here.
        backgroundColor: fill,
        overflow: 'hidden',
      }}
    >
      <Text s="Display/M" color={text}>
        {title}
      </Text>
      {typeof meta === 'string' ? (
        <Text s="Label/M" color={text}>
          {meta}
        </Text>
      ) : (
        <div style={{ display: 'flex', flexShrink: 0, flexDirection: 'row', alignItems: 'center' }}>{meta}</div>
      )}
    </div>
  )
}
