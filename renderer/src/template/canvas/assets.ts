import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The canvases read map/map-base-layers.svg, map/geometry.json and the TTFs; a folder with these is an asset root. */
function isCanvasAssetDir(dir: string): boolean {
  return existsSync(join(dir, 'map', 'map-base-layers.svg')) && existsSync(join(dir, 'fonts'))
}

let root: string | undefined

/**
 * The repo's `assets/` folder, found the same way as src/template/assets.ts resolveAssetRoot: $SURF_DASHBOARD_ASSETS
 * (the folder or its parent), then up to six folders up from this module, then $LAMBDA_TASK_ROOT, then the cwd.
 */
export function assetsDir(): string {
  if (root) return root
  const candidates: string[] = []
  const push = (d: string | undefined) => {
    if (d) candidates.push(resolve(d), resolve(d, 'assets'))
  }
  push(process.env.SURF_DASHBOARD_ASSETS)
  for (let d = dirname(fileURLToPath(import.meta.url)), i = 0; i < 6; d = dirname(d), i++) push(d)
  push(process.env.LAMBDA_TASK_ROOT)
  push(process.cwd())
  root = candidates.find(isCanvasAssetDir)
  if (!root) throw new Error(`canvas assets not found; tried ${[...new Set(candidates)].join(', ')}`)
  return root
}

const cache = new Map<string, unknown>()

/**
 * Use `dir` as the assets folder from now on, instead of searching for one. DashboardTemplate.load() calls this with
 * the folder it resolved, so an explicit assetRoot applies to the canvases too.
 */
export function setAssetsDir(dir: string): void {
  if (dir === root) return
  if (!isCanvasAssetDir(dir)) throw new Error(`${dir} has no map/map-base-layers.svg and fonts/`)
  root = dir
  cache.clear()
}

function cached<T>(key: string, load: () => T): T {
  if (!cache.has(key)) cache.set(key, load())
  return cache.get(key) as T
}

/** Reads `assets/<rel>` once per process. */
export function assetBytes(rel: string): Buffer {
  return cached(`bytes:${rel}`, () => readFileSync(join(assetsDir(), rel)))
}

export function assetText(rel: string): string {
  return cached(`text:${rel}`, () => assetBytes(rel).toString('utf8'))
}

export function assetJson<T>(rel: string): T {
  return cached(`json:${rel}`, () => JSON.parse(assetText(rel)) as T)
}

/** Font files the canvas SVGs reference by family name; pass these to resvg as `font.fontFiles`. */
export const CANVAS_FONT_FILES = [
  'fonts/Silkscreen-Regular.ttf',
  'fonts/Silkscreen-Bold.ttf',
  'fonts/JetBrainsMono-Regular.ttf',
  'fonts/JetBrainsMono-Medium.ttf',
  'fonts/JetBrainsMono-Bold.ttf',
  'fonts/Jersey10-Regular.ttf',
] as const

export function canvasFontPaths(): string[] {
  return CANVAS_FONT_FILES.map((f) => join(assetsDir(), f))
}
