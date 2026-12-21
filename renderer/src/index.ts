// Lifeboard renderer: widget payloads → the surf-dashboard frame the e-ink display shows.
//
//   const renderer = await FrameRenderer.load()                       // once per container
//   const png = await renderer.render(adapt({ surf, todos, now, timeZone }))
//
// adapt() is pure and cheap; FrameRenderer.render() is the expensive step (Satori + resvg), so callers can skip it
// when the adapted payload has not changed.

export { adapt, adaptTodos, BUOY_MAX_AGE_MS, NO_DATA, STALE_AFTER_MS, SURF_REFRESH_MS, type FrameInput } from './adapt/adapt'
export type { SurfData, TodosData, WidgetPayload } from './adapt/widgets'
export type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from './contract/payload'
export { isValidPayload, payloadErrors, validatePayload, PayloadValidationError } from './contract/validate'
export {
  FRAME_HEIGHT,
  FRAME_WIDTH,
  FrameRenderer,
  LANDSCAPE_HEIGHT,
  LANDSCAPE_WIDTH,
  rotateClockwise,
  SPECTRA6_RGB,
  type FrameRendererOptions,
} from './frame/FrameRenderer'
