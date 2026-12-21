// Figma component set "Todo Row" (14:333; figma-history 010): a Things 3 Today item. Variants State = Open / Done;
// props Title, Project, Due (boolean). Horizontal, 370 wide, padding 3/0, gap 12, top-aligned: an 18×18 pixel
// checkbox (2 px down), then Title (Data/S; Data/S Done = strikethrough when done) over a meta row (gap 8,
// centred): Project (Data/XS) and the red DUE TODAY pill when due.

import type { CSSProperties } from 'react'
import { DAY, textOn, type Palette } from '../tokens'
import { Pill } from './Pill'
import { Text } from './Text'

/** 9×9 check mark on a 2 px grid, paper on black (010 checkRows). */
const CHECK_ROWS = ['.........', '.......#.', '......##.', '.#...##..', '.##.##...', '..###....', '...#.....', '.........', '.........']

/** Pixel-art rows → one SVG path of cell×cell squares. */
export function pixelPath(rows: readonly string[], cell: number, ox = 0, oy = 0): string {
  let d = ''
  rows.forEach((r, y) => {
    for (let x = 0; x < r.length; x++) if (r[x] === '#') d += `M${ox + x * cell} ${oy + y * cell}h${cell}v${cell}h-${cell}z`
  })
  return d
}

export function Checkbox({ done, pal = DAY }: { done: boolean; pal?: Palette }) {
  if (!done)
    return (
      <div
        style={{
          display: 'flex',
          width: 18,
          height: 18,
          boxSizing: 'border-box',
          backgroundColor: pal.paper,
          border: `2px solid ${pal.black}`,
        }}
      />
    )
  return (
    <svg width={18} height={18} viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
      <rect width={18} height={18} fill={pal.black} />
      <path d={pixelPath(CHECK_ROWS, 2)} fill={pal.paper} />
    </svg>
  )
}

export const TODO_ROW = { width: 370 } as const

export interface TodoRowProps {
  state: 'Open' | 'Done'
  title: string
  project: string
  due?: boolean
  width?: number
  pal?: Palette
  /**
   * Concept 3 (color blocks): the row is a red block (6 px left padding), its texts paper, its DUE TODAY pill
   * Black; the checkbox keeps its own inks.
   */
  block?: boolean
  style?: CSSProperties
}

/** Left padding of a color-block row (figma-history 014: due.paddingLeft = 6). */
export const BLOCK_PAD_LEFT = 6

export function TodoRow({ state, title, project, due = false, width = TODO_ROW.width, pal = DAY, block = false, style }: TodoRowProps) {
  const done = state === 'Done'
  const fill = block ? pal.ink.red : undefined
  const fg = fill ? textOn(pal, fill) : pal.black
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        width,
        boxSizing: 'border-box',
        padding: `3px 0 3px ${fill ? BLOCK_PAD_LEFT : 0}px`,
        flexShrink: 0,
        ...(fill ? { backgroundColor: fill } : {}),
        ...style,
      }}
    >
      <div style={{ display: 'flex', paddingTop: 2, flexShrink: 0 }}>
        <Checkbox done={done} pal={pal} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexGrow: 1, minWidth: 0 }}>
        <Text s={done ? 'Data/S Done' : 'Data/S'} color={fg}>
          {title}
        </Text>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text s="Data/XS" color={fg}>
            {project}
          </Text>
          {due ? <Pill ink={block ? 'Black' : 'Red'} label="DUE TODAY" pal={pal} /> : null}
        </div>
      </div>
    </div>
  )
}

