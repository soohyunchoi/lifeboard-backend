// DashboardTemplate: the Figma dashboard frame (2:36) as a Satori template, in any of the 19 Figma themes.
//
//   const tpl = await DashboardTemplate.load()                        // fonts + assets, once per Lambda container
//   const svg = await tpl.renderSvg(payload, { themeId })             // complete 1600×1200 SVG (art embedded)
//   const { rgba } = await tpl.render(payload, { themeId })           // RGBA pixels, ready for the InkEncoder
//   const pic = await tpl.renderPicture('v4-model-run')               // button B hold: the theme's art alone
//
// Without a themeId the payload's own recommendation (payload.theme, from derive) picks the theme
// (resolveThemeId). Layers, bottom to top (as in the Figma concepts): the page (paper, the wash, a pattern or the
// full-bleed art), the 8 px hard panel shadows (themes that have them), the header, the five boxed panels at their
// tokens.json boxes (fill, content, 3 px border on top), the footer.

import { createHash } from 'node:crypto'
import type { ReactElement } from 'react'
import satori from 'satori'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../contract/payload'
import type { RenderOptions, ThemeId } from '../contract/variants'
import { loadAssets, type SatoriFont, type TemplateAssets } from './assets'
import { mapCanvasSvg } from './canvas/map'
import type { CanvasInks } from './canvas/recolor'
import { tideChartSvg } from './canvas/tide'
import { PanelFrame, Rect } from './components/Panel'
import { ConditionsPanel } from './panels/ConditionsPanel'
import { FooterPanel } from './panels/FooterPanel'
import { HeaderPanel } from './panels/HeaderPanel'
import { MapPanel } from './panels/MapPanel'
import { TidePanel } from './panels/TidePanel'
import { TodosPanel } from './panels/TodosPanel'
import { WeekPanel } from './panels/WeekPanel'
import { decodePng, pngDataUri, rasterizeSvg } from './raster'
import { isThemeId, resolveTheme, resolveThemeId, themeSpec, type PageSpec, type ResolvedTheme } from './theme'
import { patternSvg } from './themes/patterns'
import { BOXED_PANELS, CANVAS, PANELS, RULES, type PanelName } from './tokens'

export interface RenderedDashboard {
  width: 1600
  height: 1200
  /** RGBA, row-major, 4 bytes per pixel, opaque */
  rgba: Uint8Array
}

/** Everything the tree needs besides the payload; computed (and partly cached) per render. */
export interface RenderContext {
  theme: ResolvedTheme
  /** page art or pattern as a PNG data URI, or null for a flat page */
  pageSrc: string | null
  /** the rasterized map canvas as a PNG data URI, or undefined if it failed */
  mapCanvasSrc?: string
  /** the rasterized tide chart as a PNG data URI, or null if it failed */
  tideChartSrc?: string | null
}

export interface DashboardTemplateOptions {
  assetRoot?: string
}

/**
 * Canvas rasters kept per template (map and tide, keyed by their inputs and inks), least recently used out. A run
 * renders 19 themes for each of 2 spots × 2 models, interleaved; each spot/model needs up to 7 rasters (map in the
 * day, night and cyanotype inks; tide in those plus transparent day), so 4 × 7 = 28 stay warm.
 */
const CANVAS_CACHE_SIZE = 32

/** The theme to render: opts.themeId, else the payload's recommendation. Throws a clear error on a bad id. */
export function pickTheme(payload: RenderPayload, opts: RenderOptions = {}): ThemeId {
  if (opts.themeId === undefined) return resolveThemeId(payload.theme)
  if (!isThemeId(opts.themeId)) themeSpec(opts.themeId) // throws "unknown theme id …"
  return opts.themeId
}

export class DashboardTemplate {
  /** page images (art PNGs and rasterized patterns) as data URIs, by page key */
  private readonly pageCache = new Map<string, Promise<string | null>>()
  private readonly canvasCache = new Map<string, string | null>()
  private readonly pictureCache = new Map<ThemeId, Promise<Uint8Array>>()

  private constructor(readonly assets: TemplateAssets) {}

  /** Load fonts and resolve the asset folder. Reuse the instance across renders. */
  static async load(opts: DashboardTemplateOptions = {}): Promise<DashboardTemplate> {
    return new DashboardTemplate(await loadAssets(opts))
  }

  /** The Satori font list (also what rasterizeSvg needs for SVGs with <text>). */
  get fonts(): SatoriFont[] {
    return this.assets.fonts
  }

  /** Build the render context: the resolved theme, the page image (cached), the map and tide canvases (cached). */
  async context(payload: RenderPayload, opts: RenderOptions = {}): Promise<RenderContext> {
    const theme = resolveTheme(pickTheme(payload, opts), payload)
    const map = theme.panels.Map
    const tide = theme.panels.Tide
    return {
      theme,
      pageSrc: await this.pageSrc(theme.page),
      mapCanvasSrc: this.mapCanvasSrc(payload, map.canvasInks) ?? undefined,
      tideChartSrc: this.tideChartSrc(payload, tide.canvasInks, tide.tideTransparent),
    }
  }

  /** The whole dashboard as a Satori element tree. */
  element(payload: RenderPayload, ctx: RenderContext): ReactElement {
    const { theme } = ctx
    const panel = (name: Exclude<PanelName, 'Header' | 'Footer'>) => {
      const look = theme.panels[name]
      switch (name) {
        case 'Map':
          return <MapPanel payload={payload} canvasSrc={ctx.mapCanvasSrc} pal={look.pal} look={look} />
        case 'Conditions':
          return <ConditionsPanel payload={payload} look={look} />
        case 'Tide':
          return <TidePanel payload={payload} look={look} chartSrc={ctx.tideChartSrc} />
        case 'Week':
          return <WeekPanel payload={payload} look={look} />
        case 'Slot (Todos)':
          return <TodosPanel payload={payload} look={look} />
      }
    }
    const shadow = theme.shadow
    const off = RULES.hard_shadow_px
    return (
      <div
        style={{
          display: 'flex',
          position: 'relative',
          width: CANVAS.width,
          height: CANVAS.height,
          backgroundColor: theme.pageFill,
          overflow: 'hidden',
        }}
      >
        {ctx.pageSrc ? (
          <img
            src={ctx.pageSrc}
            width={CANVAS.width}
            height={CANVAS.height}
            style={{ position: 'absolute', left: 0, top: 0, width: CANVAS.width, height: CANVAS.height }}
          />
        ) : null}
        {shadow
          ? BOXED_PANELS.map((name) => {
              const [x, y, w, h] = PANELS[name]
              return <Rect key={`shadow-${name}`} x={x + off} y={y + off} w={w} h={h} fill={shadow} />
            })
          : null}
        <HeaderPanel payload={payload} pal={theme.headerPal} fill={theme.headerFill} />
        {BOXED_PANELS.map((name) => (
          <PanelFrame key={name} name={name} box={PANELS[name]} pal={theme.pal} fill={theme.panels[name].fill}>
            {panel(name)}
          </PanelFrame>
        ))}
        <FooterPanel payload={payload} fill={theme.footerFill} text={theme.footerText} legend={theme.legend} />
      </div>
    )
  }

  /** Render the payload to a complete 1600×1200 SVG string (glyphs as paths, page art embedded). */
  async renderSvg(payload: RenderPayload, opts: RenderOptions = {}): Promise<string> {
    return (await this.svgAndTheme(payload, opts)).svg
  }

  /** Render the payload to RGBA pixels (1600×1200, opaque) in a theme (default: the payload's recommendation). */
  async render(payload: RenderPayload, opts: RenderOptions = {}): Promise<RenderedDashboard> {
    const { svg, theme } = await this.svgAndTheme(payload, opts)
    // Satori already turned every glyph into a path, so no fonts are needed here
    const r = rasterizeSvg(svg, [], { background: theme.pageFill })
    if (r.width !== CANVAS.width || r.height !== CANVAS.height) {
      throw new Error(`rendered ${r.width}×${r.height}, expected ${CANVAS.width}×${CANVAS.height}`)
    }
    return { width: 1600, height: 1200, rgba: r.rgba }
  }

  /**
   * Picture view (button B long-press): the theme's full-bleed art alone (the art PNG, or concept 6's swell-line
   * pattern), 1600×1200 opaque. Cached per theme; each call returns a fresh copy. Throws for themes without a
   * picture (ThemeInfo.hasPicture false: the main frame and the concepts drawn on paper).
   */
  async renderPicture(themeId: ThemeId): Promise<RenderedDashboard> {
    const spec = themeSpec(themeId)
    if (!spec.hasPicture) {
      throw new Error(`theme ${themeId} (${spec.name}) has no full-bleed picture (hasPicture is false); only art themes do`)
    }
    let p = this.pictureCache.get(themeId)
    if (!p) {
      p = this.pictureRgba(spec.page)
      p.catch(() => this.pictureCache.delete(themeId))
      this.pictureCache.set(themeId, p)
    }
    return { width: 1600, height: 1200, rgba: new Uint8Array(await p) }
  }

  /**
   * A stable hash of everything renderPicture(themeId) draws from: the art PNG's bytes, or the pattern's SVG. The
   * render matrix re-renders a picture only when this changes.
   */
  async pictureArtHash(themeId: ThemeId): Promise<string> {
    const page = themeSpec(themeId).page
    const h = createHash('sha256').update(`picture-v1|${themeId}|${JSON.stringify(page)}|`)
    if (page.kind === 'art') h.update((await this.assets.background(page.background)) ?? Buffer.alloc(0))
    else if (page.kind === 'pattern') h.update(patternSvg(page.pattern))
    return h.digest('hex')
  }

  private async svgAndTheme(payload: RenderPayload, opts: RenderOptions): Promise<{ svg: string; theme: ResolvedTheme }> {
    const ctx = await this.context(payload, opts)
    const svg = await satori(this.element(payload, ctx), {
      width: CANVAS.width,
      height: CANVAS.height,
      fonts: this.assets.fonts,
      // Figma draws text and boxes where the layout puts them (half-pixel baselines included); don't snap
      pointScaleFactor: 0,
    })
    return { svg, theme: ctx.theme }
  }

  private async pictureRgba(page: PageSpec): Promise<Uint8Array> {
    if (page.kind === 'art') {
      const buf = await this.assets.background(page.background)
      if (!buf) throw new Error(`no art for ${page.background}`)
      const img = decodePng(buf)
      if (img.width !== CANVAS.width || img.height !== CANVAS.height) {
        throw new Error(`backgrounds/${page.background}.png is ${img.width}×${img.height}, expected 1600×1200`)
      }
      // the art PNGs are opaque RGB; make sure the alpha is too
      const rgba = new Uint8Array(img.rgba)
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255
      return rgba
    }
    if (page.kind === 'pattern') return new Uint8Array(rasterizeSvg(patternSvg(page.pattern), []).rgba)
    throw new Error(`page ${page.kind} has no picture`)
  }

  /** The page image as a data URI: art PNG bytes as they are, a pattern rasterized once. Null for flat pages. */
  private pageSrc(page: PageSpec): Promise<string | null> {
    if (page.kind !== 'art' && page.kind !== 'pattern') return Promise.resolve(null)
    const key = page.kind === 'art' ? `art:${page.background}` : `pattern:${page.pattern}`
    let p = this.pageCache.get(key)
    if (!p) {
      p =
        page.kind === 'art'
          ? this.assets.background(page.background).then((buf) => (buf ? pngDataUri(buf) : null))
          : Promise.resolve(pngDataUri(rasterizeSvg(patternSvg(page.pattern), []).png))
      p.catch(() => this.pageCache.delete(key))
      this.pageCache.set(key, p)
    }
    return p
  }

  /** A canvas raster from the LRU cache, or made (and cached) by `make`; null when the canvas failed. */
  private cachedCanvas(key: string, make: () => string): string | null {
    const hit = this.canvasCache.get(key)
    if (hit !== undefined) {
      // refresh recency: Map keeps insertion order, so the first key is always the least recently used
      this.canvasCache.delete(key)
      this.canvasCache.set(key, hit)
      return hit
    }
    let src: string | null
    try {
      src = make()
    } catch (err) {
      console.error(`${key.split('|')[0]} canvas failed; rendering the panel without it`, err)
      src = null
    }
    if (this.canvasCache.size >= CANVAS_CACHE_SIZE) this.canvasCache.delete(this.canvasCache.keys().next().value!)
    this.canvasCache.set(key, src)
    return src
  }

  /**
   * Rasterize the map canvas SVG (754×505) with the template fonts (its labels are <text>), in the theme's inks.
   * payload.spot goes to the canvas unchanged (its id picks the active pin) and is part of the cache key. A canvas
   * failure must not take the whole dashboard down, so it falls back to an empty canvas and logs.
   */
  private mapCanvasSrc(payload: RenderPayload, inks: CanvasInks | undefined): string | null {
    const key = `map|${JSON.stringify([payload.map, payload.spot, inks ?? null])}`
    return this.cachedCanvas(key, () => pngDataUri(rasterizeSvg(mapCanvasSvg(payload.map, payload.spot, { inks }), this.assets.fonts).png))
  }

  /** The tide chart (468×236) in the theme's inks, transparent where the panel has no fill. */
  private tideChartSrc(payload: RenderPayload, inks: CanvasInks | undefined, transparent: boolean): string | null {
    const key = `tide|${JSON.stringify([payload.tide, inks ?? null, transparent])}`
    return this.cachedCanvas(key, () => pngDataUri(rasterizeSvg(tideChartSvg(payload.tide, { inks, transparent }), this.assets.fonts).png))
  }
}
