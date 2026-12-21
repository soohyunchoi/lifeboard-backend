// Runtime asset loading for the dashboard template: the TTFs as a Satori font list, the pre-dithered background
// PNGs and the map files. Tokens (inks, text styles, panel boxes) are inlined from assets/tokens.json in tokens.ts;
// this module loads the binary files, resolving paths relative to an asset root so the same code works from the
// repo (src/template → ../../assets) and from a bundle that ships an `assets/` folder next to it.

import fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../contract/payload'
import { setAssetsDir } from './canvas/assets'
import { registerFonts } from './measure'
import { FONT_FILES, type FontWeight } from './tokens'

export * from './tokens'

/** Satori's FontOptions shape. */
export interface SatoriFont {
  name: string
  data: Buffer
  weight: FontWeight
  style: 'normal'
  /** absolute path of the TTF (resvg loads fonts by path) */
  path: string
}

export type BackgroundName = RenderPayload['theme']['background']
export type ArtBackground = Exclude<BackgroundName, 'none'>
export const BACKGROUND_NAMES: readonly ArtBackground[] = [
  'swell-lines',
  'dithered-dawn',
  'outrun',
  'midnight',
  'aurora',
  'model-run',
  'aerial-shore',
  'riso-curl',
  'sun-rays',
  'marine-layer',
  'noreaster',
  'vapor',
]

/** True when `dir` looks like the assets folder (has tokens.json and fonts/). */
function isAssetDir(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'tokens.json')) && fs.existsSync(path.join(dir, 'fonts'))
}

/**
 * Find the assets folder. `assetRoot` may be the assets folder itself or a folder containing `assets/` (the repo
 * root, a Lambda task root). Without it: $SURF_DASHBOARD_ASSETS, then up to six folders up from this module (covers
 * src/template/ and a bundle shipping assets/ beside it), then $LAMBDA_TASK_ROOT, then the cwd.
 */
export function resolveAssetRoot(assetRoot?: string): string {
  const candidates: string[] = []
  const push = (d: string | undefined) => {
    if (d) candidates.push(path.resolve(d), path.resolve(d, 'assets'))
  }
  if (assetRoot) {
    push(assetRoot)
    const hit = candidates.find(isAssetDir)
    if (hit) return hit
    throw new Error(`assetRoot ${assetRoot}: no tokens.json + fonts/ in it or in its assets/ folder`)
  }
  push(process.env.SURF_DASHBOARD_ASSETS)
  let here: string | undefined
  try {
    here = path.dirname(fileURLToPath(import.meta.url))
  } catch {
    here = undefined
  }
  for (let d = here, i = 0; d && i < 6; d = path.dirname(d), i++) push(d)
  push(process.env.LAMBDA_TASK_ROOT)
  push(process.cwd())
  const hit = candidates.find(isAssetDir)
  if (hit) return hit
  throw new Error(`could not find the dashboard assets folder; tried ${[...new Set(candidates)].join(', ')}`)
}

export interface TemplateAssets {
  /** absolute path of the assets folder */
  root: string
  fonts: SatoriFont[]
  /** PNG bytes of a background, cached after the first read; `none` → null (plain paper) */
  background(name: BackgroundName): Promise<Buffer | null>
  /** absolute path of a file under the assets folder */
  file(...parts: string[]): string
}

export async function loadFonts(root: string): Promise<SatoriFont[]> {
  return Promise.all(
    FONT_FILES.map(async (f) => {
      const file = path.join(root, 'fonts', f.file)
      return { name: f.family, weight: f.weight, style: 'normal' as const, data: await readFile(file), path: file }
    }),
  )
}

let lastFonts: SatoriFont[] = []

/**
 * The fonts of the most recent loadAssets() / DashboardTemplate.load(), so code inside the JSX tree (e.g. a panel
 * rasterizing its chart SVG) can get them without threading them through props. Empty before any load.
 */
export function templateFonts(): SatoriFont[] {
  return lastFonts
}

export async function loadAssets(opts: { assetRoot?: string } = {}): Promise<TemplateAssets> {
  const root = resolveAssetRoot(opts.assetRoot)
  setAssetsDir(root)
  const fonts = await loadFonts(root)
  registerFonts(fonts) // text measurement for Figma-style text box widths (measure.ts)
  lastFonts = fonts
  const cache = new Map<ArtBackground, Promise<Buffer>>()
  return {
    root,
    fonts,
    file: (...parts) => path.join(root, ...parts),
    async background(name) {
      if (name === 'none') return null
      if (!BACKGROUND_NAMES.includes(name)) throw new Error(`unknown background ${String(name)}`)
      let p = cache.get(name)
      if (!p) {
        p = readFile(path.join(root, 'backgrounds', `${name}.png`))
        p.catch(() => cache.delete(name))
        cache.set(name, p)
      }
      return p
    },
  }
}
