// Panel chrome helpers (not Figma components): the boxed panel frame every panel sits in, and PanelBody, the root
// element a panel component returns. Coordinates inside a panel are panel-relative, like the Figma frames
// (header bar at 0,0; usable content x 3..w-3, y 44..h-3).

import type { CSSProperties, ReactNode } from 'react'
import { DAY, RULES, type Palette } from '../tokens'

/**
 * Root element for a panel component: fills the panel box; children are positioned absolutely in panel
 * coordinates. DashboardTemplate places it at the panel's box and draws the 3 px border on top of it.
 */
export function PanelBody({ children, style }: { children?: ReactNode; style?: CSSProperties }) {
  return (
    <div style={{ display: 'flex', position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, ...style }}>
      {children}
    </div>
  )
}

/**
 * A boxed panel at [x, y, w, h]: paper fill, clipped content, then the 3 px inside border drawn over the content
 * (Figma draws frame strokes above children). Used by DashboardTemplate for the five boxed panels.
 */
export function PanelFrame({
  box,
  pal = DAY,
  fill = pal.paper,
  children,
  name,
}: {
  box: readonly [number, number, number, number]
  pal?: Palette
  /** panel fill; null leaves the panel see-through (graph paper) */
  fill?: string | null
  children?: ReactNode
  name?: string
}) {
  const [x, y, w, h] = box
  return (
    <div
      data-panel={name}
      style={{
        display: 'flex',
        position: 'absolute',
        left: x,
        top: y,
        width: w,
        height: h,
        ...(fill ? { backgroundColor: fill } : {}),
        overflow: 'hidden',
      }}
    >
      {children}
      <div
        style={{
          display: 'flex',
          position: 'absolute',
          left: 0,
          top: 0,
          width: w,
          height: h,
          boxSizing: 'border-box',
          border: `${RULES.panel_border_px}px solid ${pal.black}`,
        }}
      />
    </div>
  )
}

/** A solid rectangle (Figma RECTANGLE): absolute when x/y are given, else a flex item. */
export function Rect({
  x,
  y,
  w,
  h,
  fill,
  style,
}: {
  x?: number
  y?: number
  w: number
  h: number
  fill: string
  style?: CSSProperties
}) {
  const placed: CSSProperties = x !== undefined || y !== undefined ? { position: 'absolute', left: x ?? 0, top: y ?? 0 } : {}
  return <div style={{ display: 'flex', flexShrink: 0, width: w, height: h, backgroundColor: fill, ...placed, ...style }} />
}

/** A divider: 2 px black rule (RULES.divider_px). */
export function Divider({ x, y, w, h, pal = DAY }: { x?: number; y?: number; w: number; h?: number; pal?: Palette }) {
  return <Rect x={x} y={y} w={w} h={h ?? RULES.divider_px} fill={pal.black} />
}
