// Battery slot: a fixed, blank battery chip in the header's top-right corner that the display unit fills in with its
// own charge level. The renderer only knows the frame, not the device's battery, so it draws the static chrome (chip,
// battery outline, nub) and leaves the segments and the percentage blank; the firmware paints them over the decoded
// frame before refreshing the panel.
//
// Everything here is a cross-repo interface (docs/display-contract.md, "Device overlay: battery"): the geometry is in
// absolute landscape design pixels and must not move, because the firmware hard-codes it. drawBatteryLevel() is the
// reference implementation of what the firmware draws; the mockup script and tests use it.

import type { InkName } from './tokens'

/** An axis-aligned rectangle, [x, y, w, h] in pixels. */
export type SlotRect = readonly [x: number, y: number, w: number, h: number]

/**
 * Slot geometry in landscape design pixels (the upright 1600×1200 dashboard). The chip's right edge is the header
 * row's right edge (x 1568) and it is vertically centred in the 64 px header, so its position never depends on the
 * header's text.
 */
export const BATTERY_SLOT = {
  /** whole chip: 2 px paper frame around a black interior */
  chip: [1474, 18, 94, 28],
  /** battery body: 2 px paper outline; the 26×10 inside stays black */
  body: [1482, 25, 30, 14],
  /** positive terminal, right of the body */
  nub: [1512, 29, 2, 6],
  /** where the device draws the charge segments (black until filled) */
  segmentArea: [1485, 28, 24, 8],
  /** where the device draws the percentage, left-aligned (black until filled) */
  textBox: [1520, 27, 40, 10],
} as const satisfies Record<string, SlotRect>

export const BATTERY_SEGMENT_COUNT = 5
export const BATTERY_SEGMENT_WIDTH = 4
export const BATTERY_SEGMENT_GAP = 1

/** Width of the chip's paper frame. */
export const BATTERY_CHIP_BORDER = 2
/** Width of the battery body's outline. */
export const BATTERY_BODY_STROKE = 2

/** Charge at or below which the single remaining segment is drawn red instead of paper. */
export const BATTERY_LOW_PERCENT = 20

/** Segment `i` (0 = leftmost, filled first) in landscape design pixels. */
export function batterySegmentRect(i: number): SlotRect {
  const [x, y, , h] = BATTERY_SLOT.segmentArea
  return [x + i * (BATTERY_SEGMENT_WIDTH + BATTERY_SEGMENT_GAP), y, BATTERY_SEGMENT_WIDTH, h]
}

/** Filled segments for a charge percentage: ceil(percent / 20), so any charge above 0 shows at least one. */
export function batterySegments(percent: number): number {
  const p = clampPercent(percent)
  return Math.ceil((p * BATTERY_SEGMENT_COUNT) / 100)
}

// ---------------------------------------------------------------------------------------------------------------
// Percentage glyphs

/** Glyph pixels are drawn as SCALE×SCALE blocks, matching Silkscreen at Label/M size (16 px = 2× its 8 px grid). */
export const BATTERY_GLYPH_SCALE = 2
/** Unscaled gap between glyphs. */
export const BATTERY_GLYPH_SPACING = 1

/**
 * The percentage font: Silkscreen Regular's own 8 px bitmaps for 0–9 and '%', so the device's digits match the
 * frame's pixel type. Each glyph is 5 rows tall, '#' is ink, '.' is untouched.
 */
export const BATTERY_GLYPHS: Readonly<Record<string, readonly string[]>> = {
  '0': ['.##.', '#..#', '#..#', '#..#', '.##.'],
  '1': ['##..', '.#..', '.#..', '.#..', '###.'],
  '2': ['###.', '...#', '.##.', '#...', '####'],
  '3': ['###.', '...#', '.##.', '...#', '###.'],
  '4': ['#.#.', '#.#.', '####', '..#.', '..#.'],
  '5': ['####', '#...', '###.', '...#', '###.'],
  '6': ['.##.', '#...', '###.', '#..#', '.##.'],
  '7': ['####', '...#', '..#.', '.#..', '.#..'],
  '8': ['.##.', '#..#', '.##.', '#..#', '.##.'],
  '9': ['.##.', '#..#', '.###', '...#', '.##.'],
  '%': ['##.#.', '##.#.', '..#..', '.#.##', '.#.##'],
}

/** The label the device draws, e.g. "87%". */
export function batteryLabel(percent: number): string {
  return `${Math.round(clampPercent(percent))}%`
}

/** Scaled width of a label in pixels; "100%", the widest, is exactly the text box's 40 px. */
export function batteryLabelWidth(label: string): number {
  const cols = [...label].reduce((sum, ch) => sum + glyph(ch)[0].length, 0)
  return (cols + BATTERY_GLYPH_SPACING * (label.length - 1)) * BATTERY_GLYPH_SCALE
}

// ---------------------------------------------------------------------------------------------------------------
// Reference drawing

/** Paints one landscape design pixel in an ink; the caller maps it to its own buffer and orientation. */
export type SetPixel = (x: number, y: number, ink: InkName) => void

/**
 * Draw a charge level into the blank slot, exactly as the firmware should: `segments` filled from the left in paper
 * (red when the charge is low), then the percentage left-aligned in the text box in paper. Only pixels inside
 * segmentArea and textBox are touched, so the frame's chrome is never overdrawn.
 */
export function drawBatteryLevel(percent: number, setPixel: SetPixel): void {
  const filled = batterySegments(percent)
  const segmentInk: InkName = clampPercent(percent) <= BATTERY_LOW_PERCENT ? 'red' : 'paper'
  for (let i = 0; i < filled; i++) fillRect(batterySegmentRect(i), segmentInk, setPixel)

  const [tx, ty] = BATTERY_SLOT.textBox
  let x = tx
  for (const ch of batteryLabel(percent)) {
    const rows = glyph(ch)
    rows.forEach((row, gy) => {
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] !== '#') continue
        const px = x + gx * BATTERY_GLYPH_SCALE
        const py = ty + gy * BATTERY_GLYPH_SCALE
        fillRect([px, py, BATTERY_GLYPH_SCALE, BATTERY_GLYPH_SCALE], 'paper', setPixel)
      }
    })
    x += (rows[0].length + BATTERY_GLYPH_SPACING) * BATTERY_GLYPH_SCALE
  }
}

/**
 * A landscape design rectangle in the published frame's coordinates (the 1200×1600 PNG, rotated 90° clockwise):
 * landscape (x, y) lands at frame (1199 − y, x), so [x, y, w, h] becomes [1200 − y − h, x, h, w].
 */
export function toFrameRect([x, y, w, h]: SlotRect, landscapeHeight = 1200): SlotRect {
  return [landscapeHeight - y - h, x, h, w]
}

function fillRect([x, y, w, h]: SlotRect, ink: InkName, setPixel: SetPixel): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) setPixel(xx, yy, ink)
}

function glyph(ch: string): readonly string[] {
  const g = BATTERY_GLYPHS[ch]
  if (!g) throw new Error(`no battery glyph for ${JSON.stringify(ch)}`)
  return g
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) throw new RangeError(`battery percent must be finite, got ${percent}`)
  return Math.min(100, Math.max(0, percent))
}
