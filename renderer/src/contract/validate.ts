// Render payload validation against contract/render-payload.schema.json (JSON Schema 2020-12, ajv).
// adapt() output is checked against it in tests; callers that build payloads by other means can fail closed here.
// Validation never mutates the payload (no defaults, no coercion, no removal of extra properties), so optional
// extras the template reads (todos.more, todos.open) survive.

import Ajv2020 from 'ajv/dist/2020.js'
import type { ErrorObject, ValidateFunction } from 'ajv'
import addFormats from 'ajv-formats'
import schema from '../../contract/render-payload.schema.json' with { type: 'json' }
import type { Inky133SurfDashboardRenderPayloadV1 as RenderPayload } from './payload'

export type { RenderPayload }

export class PayloadValidationError extends Error {
  constructor(readonly errors: readonly ErrorObject[]) {
    super(`render payload failed schema validation: ${formatErrors(errors)}`)
    this.name = 'PayloadValidationError'
  }
}

let compiled: ValidateFunction<RenderPayload> | undefined

function validator(): ValidateFunction<RenderPayload> {
  if (!compiled) {
    const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true })
    addFormats(ajv)
    compiled = ajv.compile<RenderPayload>(schema)
  }
  return compiled
}

/** "/now/call_note must NOT have more than 28 characters; /week must NOT have fewer than 7 items" */
export function formatErrors(errors: readonly ErrorObject[] | null | undefined, max = 8): string {
  if (!errors?.length) return 'no errors'
  const lines = errors.slice(0, max).map((e) => `${e.instancePath || '/'} ${e.message ?? e.keyword}`)
  if (errors.length > max) lines.push(`… and ${errors.length - max} more`)
  return lines.join('; ')
}

/** The schema errors for a candidate payload, or [] when it is valid. */
export function payloadErrors(payload: unknown): ErrorObject[] {
  const v = validator()
  return v(payload) ? [] : [...(v.errors ?? [])]
}

export function isValidPayload(payload: unknown): payload is RenderPayload {
  return validator()(payload)
}

/** Throws PayloadValidationError unless `payload` matches the schema. */
export function validatePayload(payload: unknown): asserts payload is RenderPayload {
  const errors = payloadErrors(payload)
  if (errors.length) throw new PayloadValidationError(errors)
}
