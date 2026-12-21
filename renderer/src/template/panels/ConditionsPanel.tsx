// Conditions panel (Figma 2:42, 808,88 760×552). Panel-relative layout, measured on the golden export and the
// figma-history calls that touched it (009 AIR tag + buoy gap, 010/012 State Tile):
//
//   y 44..264  surf height (x 23: label, hero range + FT, descriptor) | 2 px rule at x 331 | swell rows (x 351)
//   y 264      2 px rule, full width
//   y 266..386 four Stat Cells (x 3/192/381/570) split by 2 px rules at x 190/379/568
//   y 386      2 px rule, full width
//   y 400      State Tile Wrap (714×102 at x 23)
//   y 514      2 px rule, full width; then the one-line buoy check (x 23, 714 px max)
//
// Unknown readings arrive as NaN and are drawn as a dash (an unknown stat drops its arrow and tag too). Two optional
// extras on `now` relabel the panel when it shows a forecast instead of current conditions: `title` replaces
// CURRENT CONDITIONS and `as_of_label` replaces the "AS OF <as_of>" meta.
//
// Concept 3 (color blocks, figma-history 014) makes WIND, TIDE and WATER solid ink blocks: WIND takes its relation's
// ink (the sample's cross-shore yellow) with a Black tag, TIDE and WATER go blue with paper text, TIDE's Blue tag
// turning Outline.

import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../contract/payload'
import {
  Divider,
  GlyphArrow,
  PanelBody,
  PanelHeader,
  Rect,
  STAT_CELL,
  StatCell,
  StateTileWrap,
  SwellRow,
  Text,
  tileStateFor,
  towardFrom,
  windPillInk,
  type PillInk,
  type StatCellProps,
} from '../components'
import { truncateToWidth, textWidth } from '../measure'
import { defaultLook, type PanelLook } from '../theme'
import { figmaBaseline, PANELS, textOn, type InkName, type Palette, type TextStyleName } from '../tokens'

type Now = RenderPayload['now']
type Swell = Now['swells'][number]

export const CONDITIONS_TITLE = 'CURRENT CONDITIONS'

/** What an unknown reading shows. */
export const UNKNOWN_VALUE = '—'

/** Content left edge (inner 3 px border + 20 px padding) and width (the State Tile Wrap / buoy line). */
const LEFT = 23
const CONTENT_W = 714

const G = {
  label: { y: 56 },
  /** hero range and its "FT" (Display/L, 8 px after it) share this baseline; Display/Hero's line top is then 86 */
  hero: { baseline: 193, unitGap: 8, maxRight: 319 },
  descriptor: { y: 228 },
  colRule: { x: 331, y: 56, h: 196 },
  swell: { x: 351, labelY: 56, rowY: [81, 140, 199] },
  ruleTop: 264,
  stats: { y: 266, x: [3, 192, 381, 570], rulesX: [190, 379, 568] },
  ruleBottom: 386,
  tile: { x: LEFT, y: 400 },
  ruleBuoy: 514,
  buoy: { y: 524, gap: 8 },
} as const

/** 1 → "1", 1.5 → "1.5", 202.5 → "202.5" (one decimal at most, no trailing ".0"). */
export function trimNum(n: number): string {
  return String(Math.round(n * 10) / 10)
}

/** Hero surf range "1–1.5" (en dash), or a single number when lo == hi; a dash when unknown. */
export function surfRange([lo, hi]: readonly [number, number]): string {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return UNKNOWN_VALUE
  return lo === hi ? trimNum(hi) : `${trimNum(lo)}–${trimNum(hi)}`
}

export interface HeroLayout {
  text: string
  style: Extract<TextStyleName, 'Display/Hero' | 'Display/XL'>
  /** line box top of the range */
  y: number
  /** "FT" placement (Display/L) */
  unitX: number
  unitY: number
}

/**
 * The hero range in Display/Hero with "FT" after it on the same baseline. Wide ranges ("1.5–2.5" is 343 px at
 * 160 px) would run into the swell column, so they drop to Display/XL (the design has no size in between).
 */
export function heroLayout(range: readonly [number, number]): HeroLayout {
  const text = surfRange(range)
  const unitW = textWidth('Display/L', 'FT') ?? 0
  const fits = (s: HeroLayout['style']) => LEFT + (textWidth(s, text) ?? 0) + G.hero.unitGap + unitW <= G.hero.maxRight
  const style: HeroLayout['style'] = fits('Display/Hero') ? 'Display/Hero' : 'Display/XL'
  return {
    text,
    style,
    y: G.hero.baseline - figmaBaseline(style),
    unitX: LEFT + Math.round(textWidth(style, text) ?? 0) + G.hero.unitGap,
    unitY: G.hero.baseline - figmaBaseline('Display/L'),
  }
}

/** Swell Row Values: "1.3FT 11s", period right-aligned to two digits so the rows line up ("0.5FT  5s"). */
export function swellValues(s: Pick<Swell, 'ht_ft' | 'period_s'>): string {
  return `${s.ht_ft.toFixed(1)}FT ${String(Math.round(s.period_s)).padStart(2, ' ')}s`
}

/** Swell Row Dir: "SE 135°", "SSW 202.5°". */
export function swellDir(s: Pick<Swell, 'compass' | 'dir_deg'>): string {
  return `${s.compass} ${trimNum(s.dir_deg)}°`
}

/** The four Stat Cells (WIND, TIDE, WATER, AIR) from the payload, in strip order. */
export function statCells(now: Now): StatCellProps[] {
  const { wind, tide } = now
  const next = tide.next
  const nextSub =
    next && next.type && next.time ? `${next.type}${next.ft !== undefined ? ` ${next.ft.toFixed(1)}FT` : ''} ${next.time}` : ''
  const cells: Array<[reading: number, cell: StatCellProps]> = [
    [
      wind.mph,
      {
        label: 'WIND',
        value: String(Math.round(wind.mph)),
        unit: `MPH ${wind.compass}`,
        arrow: towardFrom(wind.dir_deg),
        tag: { ink: windPillInk(wind.relation), label: wind.relation.toUpperCase() },
        sub: wind.gust_mph !== undefined ? `GUSTS ${Math.round(wind.gust_mph)} MPH` : '',
      },
    ],
    [
      tide.ft,
      {
        label: 'TIDE',
        value: tide.ft.toFixed(1),
        unit: 'FT',
        arrow: tide.trend === 'rising' ? 0 : 180,
        tag: { ink: 'Blue', label: tide.trend.toUpperCase() },
        sub: nextSub,
      },
    ],
    [
      now.water_f,
      {
        label: 'WATER',
        value: String(Math.round(now.water_f)),
        unit: '°F',
        tag: { ink: 'Black', label: now.wetsuit },
        sub: now.wetsuit_extra ?? '',
      },
    ],
    [
      now.air_f,
      {
        label: 'AIR',
        value: String(Math.round(now.air_f)),
        unit: '°F',
        // the Outline pill is trimmed to 2 px vertical padding so it is 24 px tall like the others (009)
        tag: { ink: 'Outline', label: now.sky, padY: 2 },
        sub: Number.isFinite(now.feels_f) ? `FEELS ${Math.round(now.feels_f)}°` : '',
      },
    ],
  ]
  // an unknown reading keeps only its unit (no compass point, arrow or tag that would claim a direction or state)
  return cells.map(([reading, cell]) =>
    Number.isFinite(reading) ? cell : { ...cell, value: UNKNOWN_VALUE, unit: cell.unit.split(' ')[0], arrow: undefined, tag: undefined },
  )
}

/**
 * Arrow gap for a Stat Cell's value row (padding 20 + value + 4 + unit + gap + 24 px arrow). The Figma cell hugs its
 * content, so "23 MPH SSE" plus the arrow would run into the next cell: the gap tightens from 10 to 4 px and then
 * the arrow drops (the compass point still says where the wind comes from). Undefined = no arrow.
 */
export function statArrowGap(c: Pick<StatCellProps, 'value' | 'unit' | 'arrow'>, cellW: number = STAT_CELL.width): number | undefined {
  if (c.arrow === undefined) return undefined
  const row = STAT_CELL.padLeft + (textWidth('Display/L', c.value) ?? 0) + STAT_CELL.unitGap + (textWidth('Data/M', c.unit) ?? 0)
  for (const gap of [STAT_CELL.arrowGap, 4]) if (row + gap + 24 <= cellW) return gap
  return undefined
}

/**
 * Concept 3's stat blocks: the block ink per cell (WIND its relation's ink, TIDE and WATER blue, AIR none) and the
 * tag variant on it.
 */
export function statBlock(cell: Pick<StatCellProps, 'label' | 'tag'>): { ink: InkName; tag?: PillInk } | undefined {
  switch (cell.label) {
    case 'WIND':
      return { ink: (cell.tag?.ink.toLowerCase() ?? 'yellow') as InkName, tag: 'Black' }
    case 'TIDE':
      return { ink: 'blue', tag: cell.tag?.ink === 'Blue' ? 'Outline' : cell.tag?.ink }
    case 'WATER':
      return { ink: 'blue', tag: cell.tag?.ink }
    default:
      return undefined
  }
}

function FittedStatCell({ cell: c0, pal, x, y, blocks }: { cell: StatCellProps; pal: Palette; x: number; y: number; blocks: boolean }) {
  const style = { position: 'absolute' as const, left: x, top: y }
  const block = blocks ? statBlock(c0) : undefined
  const cell: StatCellProps = block
    ? { ...c0, fill: pal.ink[block.ink], tag: c0.tag && block.tag ? { ...c0.tag, ink: block.tag } : c0.tag }
    : c0
  const gap = statArrowGap(cell)
  // the standard gap is the component's own Show Arrow; a tighter fit passes the arrow in as the trailing child
  if (gap === STAT_CELL.arrowGap) return <StatCell {...cell} pal={pal} style={style} />
  const { arrow, ...rest } = cell
  return (
    <StatCell {...rest} pal={pal} style={style}>
      {gap !== undefined && arrow !== undefined ? (
        <GlyphArrow toward={arrow} color={cell.fill ? textOn(pal, cell.fill) : pal.black} style={{ marginLeft: gap }} />
      ) : null}
    </StatCell>
  )
}

export function ConditionsPanel(props: { payload: RenderPayload; look?: PanelLook }) {
  const { payload } = props
  const look = props.look ?? defaultLook(payload, 'Conditions')
  const now = payload.now
  const pal = look.pal
  const width = PANELS.Conditions[2]
  const hero = heroLayout(now.surf_ft)
  const buoyLabelW = textWidth('Label/M', 'BUOY CHECK') ?? 0
  const buoy = truncateToWidth('Data/XS', now.buoy_check, CONTENT_W - Math.ceil(buoyLabelW) - G.buoy.gap)
  const asOf = now.as_of ?? payload.header.time_label
  const title = typeof now.title === 'string' ? now.title : CONDITIONS_TITLE
  const meta = typeof now.as_of_label === 'string' ? now.as_of_label : `AS OF ${asOf}`
  return (
    <PanelBody>
      {/* surf height */}
      <Text s="Label/M" color={pal.black} x={LEFT} y={G.label.y}>
        SURF HEIGHT
      </Text>
      <Text s={hero.style} color={pal.black} x={LEFT} y={hero.y}>
        {hero.text}
      </Text>
      <Text s="Display/L" color={pal.black} x={hero.unitX} y={hero.unitY}>
        FT
      </Text>
      <Text s="Label/L" color={pal.black} x={LEFT} y={G.descriptor.y}>
        {now.descriptor}
      </Text>
      <Rect x={G.colRule.x} y={G.colRule.y} w={2} h={G.colRule.h} fill={pal.black} />

      {/* swell */}
      <Text s="Label/M" color={pal.black} x={G.swell.x} y={G.swell.labelY}>
        SWELL
      </Text>
      {now.swells.slice(0, G.swell.rowY.length).map((s, i) => (
        <SwellRow
          key={i}
          variant={s.role === 'PRIMARY' ? 'Primary' : 'Standard'}
          values={swellValues(s)}
          dir={swellDir(s)}
          role={s.role}
          toward={towardFrom(s.dir_deg)}
          pal={pal}
          style={{ position: 'absolute', left: G.swell.x, top: G.swell.rowY[i] }}
        />
      ))}

      {/* stat strip */}
      <Divider x={0} y={G.ruleTop} w={width} pal={pal} />
      {statCells(now).map((c, i) => (
        <FittedStatCell key={c.label} cell={c} pal={pal} x={G.stats.x[i]} y={G.stats.y} blocks={look.colorBlocks} />
      ))}
      {G.stats.rulesX.map((x) => (
        <Rect key={x} x={x} y={G.ruleTop} w={2} h={G.ruleBottom + 2 - G.ruleTop} fill={pal.black} />
      ))}
      <Divider x={0} y={G.ruleBottom} w={width} pal={pal} />

      {/* call */}
      <StateTileWrap
        state={tileStateFor(now.call)}
        call={now.call_note}
        window={now.best_window.label}
        windowNote={now.best_window.note}
        pal={pal}
        style={{ position: 'absolute', left: G.tile.x, top: G.tile.y }}
      />

      {/* buoy check */}
      <Divider x={0} y={G.ruleBuoy} w={width} pal={pal} />
      <Text s="Label/M" color={pal.black} x={LEFT} y={G.buoy.y}>
        BUOY CHECK
      </Text>
      <Text s="Data/XS" color={pal.black} x={LEFT + Math.ceil(buoyLabelW) + G.buoy.gap} y={G.buoy.y}>
        {buoy}
      </Text>

      <PanelHeader
        title={title}
        width={width}
        pal={pal}
        fill={look.headerFill}
        text={look.headerText}
        meta={
          <>
            <Rect w={10} h={10} fill={pal.ink.green} style={{ position: 'relative', top: 1, marginRight: 8 }} />
            <Text s="Label/M" color={look.headerText}>
              {meta}
            </Text>
          </>
        }
      />
    </PanelBody>
  )
}
