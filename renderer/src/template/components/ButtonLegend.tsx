// Figma component set "Button Legend" (figma-history 021 + 022): what the Inky Impression's four hardware buttons
// do, drawn small in the footer between Sources and Status. Static (not in the payload).
//
// Horizontal, gap 12, centered; each item = key badge (black, padding 2/1, Label/XS letter) + 3 + 9×9 pixel
// icon (in a 9×10 slot) + 3 + Label/XS label. Paddings keep the height odd and the width even so it centers on
// whole pixels in the 45 px footer. Surface variants:
// - Paper: black on a light footer          - Dark: paper on a dark footer (black and paper swapped)
// - Paper Plate: own paper plate + 2 px black inside stroke, for footers over art with black text
// - Dark Plate: own black plate, for footers over art with paper text
//
// Button B changed after 021: tap switches the surf spot (Beach 90th / Beach 67th), hold switches dashboard vs
// picture view. The legend says "B SPOT" with a map-pin icon; "SPOT·HOLD VIEW" (75 px vs 23) would make the
// legend 301 px (plates 313) in the 292 px between Sources and Status on the sample footer, so it doesn't fit.
// Figma's legend still has "B VIEW" with the picture icon; LEGEND_ITEMS is what the device shows.

import type { CSSProperties } from 'react'
import { textWidth } from '../measure'
import { INK } from '../tokens'
import type { LegendSurface } from '../theme'
import { Text } from './Text'

type IconKey = 'theme' | 'spot' | 'poll' | 'model'

/**
 * 9×9 pixel icons: '#' black (paper on dark surfaces), R/Y/G/B inks, '.' empty (figma-history 021). `spot` is a
 * map pin like the map's active-spot marker: red head with a see-through eye, black outline, tapering to a point.
 */
export const LEGEND_ICONS: Record<IconKey, readonly string[]> = {
  theme: ['#########', '#RRR#YYY#', '#RRR#YYY#', '#RRR#YYY#', '#########', '#BBB#GGG#', '#BBB#GGG#', '#BBB#GGG#', '#########'],
  spot: ['..#####..', '.#RRRRR#.', '#RR###RR#', '#RR#.#RR#', '#RR###RR#', '.#RRRRR#.', '..#RRR#..', '...#R#...', '....#....'],
  poll: ['..#####..', '.#.....#.', '#...#...#', '#...#...#', '#...###.#', '#.......#', '#.......#', '.#.....#.', '..#####..'],
  model: ['.........', '......#..', '########.', '......#..', '.........', '..#......', '.########', '..#......', '.........'],
}

/** The four buttons as the device shows them. B: tap = spot, hold = view (see the header note for the label). */
export const LEGEND_ITEMS: ReadonlyArray<{ key: string; icon: IconKey; label: string }> = [
  { key: 'A', icon: 'theme', label: 'THEME' },
  { key: 'B', icon: 'spot', label: 'SPOT' },
  { key: 'C', icon: 'poll', label: 'POLL' },
  { key: 'D', icon: 'model', label: 'EURO/US' },
]

/** Horizontal gap between items, and inside an item between badge, icon and label (021). */
const ITEM_GAP = 12
const INNER_GAP = 3
/** Badge padding (2 px left/right, 1 px top/bottom) and the 9 px icon slot. */
const BADGE_PAD_X = 2
const ICON_W = 9

/**
 * Width of the base legend row (no parity padding): per item badge (letter + 4) + 3 + 9 + 3 + label, 12 px gaps.
 * Silkscreen 8 px advances are whole pixels, so this is an integer. Undefined until the fonts are registered.
 */
export function legendRowWidth(items: ReadonlyArray<{ key: string; label: string }> = LEGEND_ITEMS): number | undefined {
  let w = ITEM_GAP * (items.length - 1)
  for (const it of items) {
    const key = textWidth('Label/XS', it.key)
    const label = textWidth('Label/XS', it.label)
    if (key === undefined || label === undefined) return undefined
    w += key + 2 * BADGE_PAD_X + INNER_GAP + ICON_W + INNER_GAP + label
  }
  return w
}

/**
 * Parity padding of the base row (021): the row is 10 tall, so paddingBottom 1 makes it odd; paddingRight 1 when
 * the row width is odd. With "SPOT" the row is 249 wide → 250×11 (Paper, Dark), 262×17 (plates).
 */
function basePad(): { right: number; bottom: number } {
  const w = legendRowWidth()
  return { right: w !== undefined && Math.round(w) % 2 === 1 ? 1 : 0, bottom: 1 }
}

function iconPaths(rows: readonly string[], dark: boolean): Array<{ d: string; fill: string }> {
  const ink: Record<string, string> = {
    '#': dark ? INK.paper : INK.black,
    R: INK.red,
    Y: INK.yellow,
    G: INK.green,
    B: INK.blue,
  }
  const paths: Record<string, string> = {}
  rows.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      const c = row[x]
      if (ink[c]) {
        let e = x
        while (e < row.length && row[e] === c) e++
        paths[c] = (paths[c] ?? '') + `M${x} ${y}h${e - x}v1h-${e - x}z`
        x = e
      } else x++
    }
  })
  return Object.entries(paths).map(([c, d]) => ({ d, fill: ink[c] }))
}

export function LegendIcon({ icon, dark }: { icon: IconKey; dark: boolean }) {
  return (
    <div style={{ display: 'flex', flexShrink: 0, width: ICON_W, height: 10 }}>
      <svg width={ICON_W} height={9} viewBox="0 0 9 9" xmlns="http://www.w3.org/2000/svg">
        {iconPaths(LEGEND_ICONS[icon], dark).map((p, i) => (
          <path key={i} d={p.d} fill={p.fill} />
        ))}
      </svg>
    </div>
  )
}

export interface ButtonLegendProps {
  surface?: LegendSurface
  style?: CSSProperties
}

export function ButtonLegend({ surface = 'Paper', style }: ButtonLegendProps) {
  const dark = surface === 'Dark' || surface === 'Dark Plate'
  const fg = dark ? INK.paper : INK.black
  const badge = dark ? INK.paper : INK.black
  const plate = surface === 'Paper Plate' || surface === 'Dark Plate'
  const base = basePad()
  const pad = plate
    ? { top: 3, right: 6 + base.right, bottom: 3 + base.bottom, left: 6 }
    : { top: 0, right: base.right, bottom: base.bottom, left: 0 }
  return (
    <div
      style={{
        display: 'flex',
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: ITEM_GAP,
        position: 'relative',
        padding: `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`,
        ...(plate ? { backgroundColor: surface === 'Dark Plate' ? INK.black : INK.paper } : {}),
        ...style,
      }}
    >
      {LEGEND_ITEMS.map((it) => (
        <div key={it.key} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: INNER_GAP }}>
          <div style={{ display: 'flex', padding: `1px ${BADGE_PAD_X}px`, backgroundColor: badge }}>
            <Text s="Label/XS" color={dark ? INK.black : INK.paper}>
              {it.key}
            </Text>
          </div>
          <LegendIcon icon={it.icon} dark={dark} />
          <Text s="Label/XS" color={fg}>
            {it.label}
          </Text>
        </div>
      ))}
      {surface === 'Paper Plate' ? (
        <div
          style={{
            display: 'flex',
            position: 'absolute',
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            border: `2px solid ${INK.black}`,
          }}
        />
      ) : null}
    </div>
  )
}
