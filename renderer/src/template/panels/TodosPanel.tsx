// Todos panel (Figma 2:54 "Slot", 1160,664 408×472): a Things 3 Today list (figma-history 010, tightened in 011),
// or, when the payload has no todos, the idle slot placeholder from figma-history 009.
//
// List: a vertical stack at (19, 52), 370 wide, gap 4:
//   Today Bar (40 tall: 24 px star tile, gap 10, TODAY in Display/M, spacer, "1/6 DONE", 6 progress blocks)
//   2 px rule · up to 4 Today rows · 4 px gap · This Evening label (moon + Label/M) · 2 px rule · up to 2 rows
//   · "+N MORE" when items were cut.
// Header: TODOS, meta "N OPEN" (both Figma exports, 2026-12-11 and the 12-19 v04; figma-history 011's
// "THINGS 3 · N OPEN" was trimmed in the file afterwards). A feed other than Things 3 is named: "TODOIST · N OPEN".
//
// The payload's todos.today / todos.evening are capped at 4 and 2 items with titles of at most 34 characters by the
// schema; both empty with nothing reported in `todos.more` means no feed (HANDOFF §8: missing or stale export) and
// renders the placeholder. A list with no rows but a `more` count (a feed whose titles are withheld) shows the
// Today bar, the count and the open total, and no titles. The panel also
// copes with longer input: it cuts to 4 + 2, truncates titles at 34 characters, and counts what it cut. Hidden items
// the builder already dropped can be reported with the optional extra fields `todos.more` (count of items not
// listed) and `todos.open` (total open count for the header).

import type { ReactNode } from 'react'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import { Divider, PanelBody, PanelHeader, Pill, pixelPath, Rect, Text, TodoRow, TODO_ROW } from '../components'
import { BLOCK_PAD_LEFT } from '../components/TodoRow'
import { figmaTextWidth, truncateToWidth } from '../measure'
import { defaultLook, type PanelLook } from '../theme'
import { lineHeightPx, PANELS, type Palette } from '../tokens'

type Todos = RenderPayload['todos']
export type TodoItem = Todos['today'][number]

export const TODOS_TITLE = 'TODOS'
export const MAX_TODAY = 4
export const MAX_EVENING = 2
export const MAX_TITLE = 34

/** 8×10 star on a 2 px grid, yellow on a black 24×24 tile at offset (2, 4) (010 starRows). */
const STAR_ROWS = ['....##....', '...####...', '##########', '.########.', '..######..', '..######..', '.###..###.', '.##....##.']
/** Crescent moon, 16×14, blue (010 moonRows). */
const MOON_ROWS = ['..####..', '.###....', '###.....', '###.....', '###.....', '.###....', '..####..']

const BODY = { x: 19, y: 52, w: TODO_ROW.width, gap: 4 } as const
/** Vertical room for the list: the panel's inner bottom (472 − 3) minus the list top. */
const BODY_BUDGET = PANELS['Slot (Todos)'][3] - 3 - BODY.y
/** Title/meta column of a Todo Row: 370 − 18 checkbox − 12 gap. */
const TEXT_W = TODO_ROW.width - 30
const PROGRESS_BLOCKS = 6

/** Title cut to 34 characters (33 + "…" when longer), per HANDOFF §8. */
export function truncateTitle(title: string, max = MAX_TITLE): string {
  const chars = [...title]
  return chars.length <= max ? title : chars.slice(0, max - 1).join('').trimEnd() + '…'
}

/** "things3" → "THINGS 3"; other sources are upper-cased; default THINGS 3. */
export function sourceLabel(source: string | undefined): string {
  if (!source || /^things\s*3?$/i.test(source.trim())) return 'THINGS 3'
  return source.toUpperCase()
}

export interface TodoView {
  idle: boolean
  today: TodoItem[]
  evening: TodoItem[]
  /** items not shown (cut here or reported by the builder via todos.more) */
  more: number
  done: number
  total: number
  open: number
  meta: string
}

/** Everything the panel shows, derived from payload.todos. */
export function todoView(todos: Todos | undefined): TodoView {
  const today = [...(todos?.today ?? [])] as TodoItem[]
  const evening = [...(todos?.evening ?? [])] as TodoItem[]
  const extra = todos as (Todos & { more?: unknown; open?: unknown }) | undefined
  const reportedMore = typeof extra?.more === 'number' && extra.more > 0 ? Math.floor(extra.more) : 0
  const cut = Math.max(0, today.length - MAX_TODAY) + Math.max(0, evening.length - MAX_EVENING)
  const all = [...today, ...evening]
  const done = all.filter((t) => t.done).length
  const total = all.length + reportedMore
  // items the builder dropped are assumed open (Things hides completed items from Today once logged)
  const open = typeof extra?.open === 'number' ? Math.max(0, Math.floor(extra.open)) : total - done
  const shown = { today: today.slice(0, MAX_TODAY), evening: evening.slice(0, MAX_EVENING), more: cut + reportedMore }
  // Six rows with DUE TODAY pills plus the overflow line don't fit in 417 px: drop rows from the end into "+N MORE".
  while (listHeight(shown) > BODY_BUDGET && shown.today.length + shown.evening.length > 1) {
    if (shown.evening.length) shown.evening = shown.evening.slice(0, -1)
    else shown.today = shown.today.slice(0, -1)
    shown.more++
  }
  const src = sourceLabel(todos?.source)
  const meta = src === 'THINGS 3' ? `${open} OPEN` : `${src} · ${open} OPEN`
  return { idle: all.length === 0 && reportedMore === 0, ...shown, done, total, open, meta }
}

/** Height of the list column: Today Bar, rule, rows, the This Evening block, the overflow line (gap 4 between all). */
export function listHeight(v: { today: readonly TodoItem[]; evening: readonly TodoItem[]; more: number }): number {
  const g = BODY.gap
  let h = 40 + g + 2
  for (const t of v.today) h += g + todoRowHeight(t.due_today)
  if (v.evening.length) {
    h += g + 4 + g + 16 + g + 2
    for (const t of v.evening) h += g + todoRowHeight(t.due_today)
  }
  if (v.more > 0) h += g + lineHeightPx('Label/M')
  return h
}

/** Progress blocks: one per item (at most 6), the first round(6 · done / total) filled when there are more. */
export function progressBlocks(done: number, total: number): { blocks: number; filled: number } {
  if (total <= PROGRESS_BLOCKS) return { blocks: total, filled: done }
  return { blocks: PROGRESS_BLOCKS, filled: Math.round((PROGRESS_BLOCKS * done) / total) }
}

function PixelIcon({ w, h, rows, cell, ox = 0, oy = 0, fill, bg }: { w: number; h: number; rows: readonly string[]; cell: number; ox?: number; oy?: number; fill: string; bg?: string }) {
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} xmlns="http://www.w3.org/2000/svg" style={{ flexShrink: 0 }}>
      {bg ? <rect width={w} height={h} fill={bg} /> : null}
      <path d={pixelPath(rows, cell, ox, oy)} fill={fill} />
    </svg>
  )
}

function TodayBar({ view, pal }: { view: TodoView; pal: Palette }) {
  const { blocks, filled } = progressBlocks(view.done, view.total)
  return (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, width: BODY.w, flexShrink: 0 }}>
      {/* the tile is bound to the black ink in Figma, so the themes remap it (night: paper, cyanotype: blue) */}
      <PixelIcon w={24} h={24} rows={STAR_ROWS} cell={2} ox={2} oy={4} fill={pal.ink.yellow} bg={pal.ink.black} />
      <Text s="Display/M" color={pal.black}>
        TODAY
      </Text>
      <div style={{ display: 'flex', flexGrow: 1, minWidth: 1, height: 1 }} />
      <Text s="Label/M" color={pal.black}>
        {`${view.done}/${view.total} DONE`}
      </Text>
      {blocks > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 3 }}>
          {Array.from({ length: blocks }, (_, i) => (
            <div
              key={i}
              style={{
                display: 'flex',
                width: 10,
                height: 14,
                boxSizing: 'border-box',
                ...(i < filled ? { backgroundColor: pal.black } : { border: `2px solid ${pal.black}` }),
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Todo Row height, rounded: padding 3 + title line + gap 2 + meta line (the 24 px DUE TODAY pill when due) + 3.
 * Figma lays the 52.8 px due row out at whole pixels (the next checkbox lands at y 215, not 214.8), so rows are
 * fixed at the rounded height to keep the checkbox strokes crisp.
 */
export function todoRowHeight(due: boolean): number {
  const meta = due ? Math.max(lineHeightPx('Data/XS'), 24) : lineHeightPx('Data/XS')
  return Math.round(6 + lineHeightPx('Data/S') + 2 + meta)
}

/** DUE TODAY pill width: Label/M text + 8 px padding each side (measured at render time, once fonts are loaded). */
const duePillWidth = () => (figmaTextWidth('Label/M', 'DUE TODAY') ?? 0) + 16

/** Concept 3 turns the open rows that are due today into red blocks (figma-history 014). */
export function isBlockRow(item: Pick<TodoItem, 'done' | 'due_today'>, colorBlocks: boolean): boolean {
  return colorBlocks && item.due_today && !item.done
}

function Row({ item, pal, blocks }: { item: TodoItem; pal: Palette; blocks: boolean }) {
  const block = isBlockRow(item, blocks)
  return (
    <TodoRow
      state={item.done ? 'Done' : 'Open'}
      title={truncateTitle(item.title)}
      project={truncateToWidth('Data/XS', item.area, TEXT_W - (block ? BLOCK_PAD_LEFT : 0) - (item.due_today ? duePillWidth() + 8 : 0))}
      due={item.due_today}
      pal={pal}
      block={block}
      style={{ height: todoRowHeight(item.due_today) }}
    />
  )
}

function TodoList({ view, pal, blocks }: { view: TodoView; pal: Palette; blocks: boolean }) {
  const children: ReactNode[] = [
    <TodayBar key="bar" view={view} pal={pal} />,
    <Divider key="rule-today" w={BODY.w} pal={pal} />,
    ...view.today.map((t, i) => <Row key={`t${i}`} item={t} pal={pal} blocks={blocks} />),
  ]
  if (view.evening.length) {
    children.push(
      <div key="gap" style={{ display: 'flex', width: 10, height: 4 }} />,
      <div key="evening" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <PixelIcon w={16} h={14} rows={MOON_ROWS} cell={2} fill={pal.ink.blue} />
        <Text s="Label/M" color={pal.black}>
          THIS EVENING
        </Text>
      </div>,
      <Divider key="rule-evening" w={BODY.w} pal={pal} />,
      ...view.evening.map((t, i) => <Row key={`e${i}`} item={t} pal={pal} blocks={blocks} />),
    )
  }
  if (view.more > 0) {
    children.push(
      <div key="more" style={{ display: 'flex', paddingLeft: 30 }}>
        <Text s="Label/M" color={pal.black}>
          {`+${view.more} MORE`}
        </Text>
      </div>,
    )
  }
  return (
    <div style={{ display: 'flex', position: 'absolute', left: BODY.x, top: BODY.y, width: BODY.w, flexDirection: 'column', gap: BODY.gap }}>
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------
// Idle placeholder (figma-history 009 "Slot Body"): a terminal block over a dashed empty-slot box.

export const IDLE_TITLE = 'SLOT // OPEN'
export const IDLE_META = 'PLACEHOLDER'
export const IDLE_PROMPT = '> slot_03 awaiting module'
const IDLE = { x: 19, y: 60, w: 370, h: 393, gap: 16, candidates: ['NYC WEATHER', 'A/S TRAIN', 'FERRY', 'CALENDAR'] } as const

function DashedBox({ w, h, color, children }: { w: number; h: number; color: string; children: ReactNode }) {
  // Figma: 2 px INSIDE stroke, dash pattern [8, 6]. CSS dashes can't be sized, so the stroke is an SVG rect.
  return (
    <div style={{ display: 'flex', position: 'relative', width: w, height: h, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} xmlns="http://www.w3.org/2000/svg" style={{ position: 'absolute', left: 0, top: 0 }}>
        <rect x={1} y={1} width={w - 2} height={h - 2} fill="none" stroke={color} strokeWidth={2} strokeDasharray="8 6" />
      </svg>
      {children}
    </div>
  )
}

/** Rows the candidate pills wrap into at 370 px (Outline pill = text + 16 padding + 4 stroke, gap 8). */
export function pillRows(labels: readonly string[], maxW: number = IDLE.w, gap = 8): number {
  let rows = 0
  let x = 0
  for (const l of labels) {
    const w = (figmaTextWidth('Label/M', l) ?? 0) + 20
    if (rows === 0 || x + gap + w > maxW) {
      rows++
      x = w
    } else x += gap + w
  }
  return rows
}

/** Height of the terminal block (009 "Terminal": seven children, gap 6). */
function idleTerminalHeight(): number {
  const ds = lineHeightPx('Data/S')
  const rows = pillRows(IDLE.candidates)
  const pills = rows * 28 + Math.max(0, rows - 1) * 8
  const prompt = Math.max(lineHeightPx('Data/M'), 24)
  return ds + 3 * ds + 6 + ds + pills + 8 + prompt + 6 * 6
}

function IdleSlot({ pal }: { pal: Palette }) {
  const boxH = Math.max(60, Math.floor(IDLE.h - IDLE.gap - idleTerminalHeight()))
  return (
    <div style={{ display: 'flex', position: 'absolute', left: IDLE.x, top: IDLE.y, width: IDLE.w, height: IDLE.h, flexDirection: 'column', gap: IDLE.gap }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: IDLE.w }}>
        <Text s="Data/S" color={pal.black}>
          $ status slot_03
        </Text>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {['  state    idle', '  module   none', '  refresh  --:--'].map((l) => (
            <Text key={l} s="Data/S" color={pal.black}>
              {l}
            </Text>
          ))}
        </div>
        <div style={{ display: 'flex', width: 10, height: 6 }} />
        <Text s="Data/S" color={pal.black}>
          $ ls modules --candidates
        </Text>
        <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8, width: IDLE.w }}>
          {IDLE.candidates.map((m) => (
            <Pill key={m} ink="Outline" label={m} pal={pal} />
          ))}
        </div>
        <div style={{ display: 'flex', width: 10, height: 8 }} />
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center' }}>
          <Text s="Data/M" color={pal.black}>
            {IDLE_PROMPT}
          </Text>
          <Rect w={13} h={24} fill={pal.black} />
        </div>
      </div>
      <div style={{ display: 'flex', width: IDLE.w }}>
        <DashedBox w={IDLE.w} h={boxH} color={pal.black}>
          <Text s="Display/L" color={pal.black}>
            SLOT 03
          </Text>
          <Text s="Label/M" color={pal.black}>
            NO MODULE MOUNTED
          </Text>
          <Text s="Data/XS" color={pal.black}>
            402x425 PX · 6 INKS · DROP-IN
          </Text>
        </DashedBox>
      </div>
    </div>
  )
}

export function TodosPanel(props: { payload: RenderPayload; look?: PanelLook }) {
  const { payload } = props
  const look = props.look ?? defaultLook(payload, 'Slot (Todos)')
  const pal = look.pal
  const width = PANELS['Slot (Todos)'][2]
  const view = todoView(payload.todos)
  return (
    <PanelBody>
      {view.idle ? <IdleSlot pal={pal} /> : <TodoList view={view} pal={pal} blocks={look.colorBlocks} />}
      <PanelHeader
        title={view.idle ? IDLE_TITLE : TODOS_TITLE}
        meta={view.idle ? IDLE_META : view.meta}
        width={width}
        pal={pal}
        fill={look.headerFill}
        text={look.headerText}
      />
    </PanelBody>
  )
}
