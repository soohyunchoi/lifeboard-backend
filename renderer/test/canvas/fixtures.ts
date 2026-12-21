import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from '../../src/contract/payload'

/** contract/sample-payload.json: the data the golden Figma export was made with. Fresh copy per call. */
export function samplePayload(): RenderPayload {
  const path = fileURLToPath(new URL('../../contract/sample-payload.json', import.meta.url))
  return JSON.parse(readFileSync(path, 'utf8')) as RenderPayload
}

/** Every `#rrggbb` color used in an SVG string, upper-cased. */
export function colorsIn(svg: string): Set<string> {
  return new Set([...svg.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toUpperCase()))
}

/** Every font-family used in an SVG string. */
export function fontFamiliesIn(svg: string): Set<string> {
  return new Set([...svg.matchAll(/font-family="([^"]+)"/g)].map((m) => m[1]!))
}
