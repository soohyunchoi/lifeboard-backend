// Versioned JSON documents shared with the Python side of Lifeboard.
//
// - Widget payloads (`widgets/<name>.json`) are written by the Python widgets
//   (lifeboard.common.contract.WidgetPayload) and only read here.
// - Frame manifests (`display/<audience>/frame.json`) are written here and read by
//   the firmware and the website simulator. Their shape is the public contract in
//   docs/display-contract.md, and their serialization is byte-for-byte the one
//   lifeboard.common.contract.FrameManifest.to_json produces, so the two
//   implementations can never disagree about a frame.

import type { WidgetPayload } from '../index.js'

export type { WidgetPayload }

/** Envelope version the renderer understands; mirrors SCHEMA_VERSION in Python. */
export const WIDGET_SCHEMA_VERSION = 1

/** Version of the frame.json document; part of the public display contract. */
export const FRAME_SCHEMA_VERSION = 1

export const PALETTE_NAME = 'spectra6'
export const FRAME_IMAGE_NAME = 'latest.png'

export interface FrameManifest {
  schema_version: number
  /** When the image content last changed (Python-style UTC ISO 8601). */
  generated_at: string
  /** When the renderer last ran, changed or not; clients use it as a heartbeat. */
  rendered_at: string
  /** Hex SHA-256 of the PNG. */
  sha256: string
  width: number
  height: number
  palette: string
  image: string
}

// Offsets must be explicit: a timestamp without one is ambiguous, and Python
// rejects naive datetimes in the envelope for the same reason.
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/
const PYTHON_UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?\+00:00$/

/** Parse an ISO 8601 timestamp that carries a UTC offset; throws otherwise. */
export function parseTimestamp(value: unknown, field: string): Date {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) {
    throw new Error(`${field} must be an ISO 8601 timestamp with a UTC offset, got ${JSON.stringify(value)}`)
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error(`${field} is not a valid timestamp: ${value}`)
  return date
}

/**
 * Format `date` exactly as Python's `datetime.astimezone(UTC).isoformat()` does:
 * `2026-01-01T12:00:00+00:00`, with a six-digit fraction only when it is non-zero.
 */
export function formatPythonUtc(date: Date): string {
  const base = date.toISOString() // 2026-01-01T12:00:00.000Z
  const seconds = base.slice(0, 19)
  const millis = date.getUTCMilliseconds()
  const fraction = millis === 0 ? '' : `.${String(millis).padStart(3, '0')}000`
  return `${seconds}${fraction}+00:00`
}

/**
 * Re-express a timestamp in Python's UTC format. A value already in that format is
 * returned unchanged, so microseconds written by Python survive a round trip.
 */
function normalizeUtc(value: string, field: string): string {
  return PYTHON_UTC_ISO.test(value) ? value : formatPythonUtc(parseTimestamp(value, field))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse a widget envelope. Throws on malformed JSON, a missing field, or an
 * unsupported schema version, so the caller can treat the widget as missing.
 */
export function parseWidgetPayload(raw: Buffer | string): WidgetPayload {
  const doc: unknown = JSON.parse(raw.toString())
  if (!isRecord(doc)) throw new Error('widget payload must be a JSON object')
  if (doc.schema_version !== WIDGET_SCHEMA_VERSION) {
    throw new Error(`unsupported widget schema_version: ${JSON.stringify(doc.schema_version)}`)
  }
  if (typeof doc.widget !== 'string' || doc.widget === '') throw new Error('widget payload has no widget name')
  parseTimestamp(doc.generated_at, 'generated_at')
  const data = doc.data ?? {}
  if (!isRecord(data)) throw new Error('widget payload data must be a JSON object')
  return { ...doc, data } as WidgetPayload
}

/** When `payload` was generated. Only valid for envelopes from `parseWidgetPayload`. */
export function payloadGeneratedAt(payload: WidgetPayload): Date {
  return parseTimestamp((payload as { generated_at: unknown }).generated_at, 'generated_at')
}

/** Serialize a manifest exactly as `FrameManifest.to_json` does in Python. */
export function manifestToJson(manifest: FrameManifest): string {
  // Key order is part of the byte-for-byte contract; build the object explicitly.
  // Every value is ASCII, so JSON.stringify matches Python's ensure_ascii output.
  return JSON.stringify({
    schema_version: manifest.schema_version,
    generated_at: normalizeUtc(manifest.generated_at, 'generated_at'),
    rendered_at: normalizeUtc(manifest.rendered_at, 'rendered_at'),
    sha256: manifest.sha256,
    width: manifest.width,
    height: manifest.height,
    palette: manifest.palette,
    image: manifest.image,
  })
}

/** Parse a manifest; throws on an unsupported schema version or a missing field. */
export function parseManifest(raw: Buffer | string): FrameManifest {
  const doc: unknown = JSON.parse(raw.toString())
  if (!isRecord(doc)) throw new Error('frame manifest must be a JSON object')
  if (doc.schema_version !== FRAME_SCHEMA_VERSION) {
    throw new Error(`unsupported frame schema_version: ${JSON.stringify(doc.schema_version)}`)
  }
  const { sha256, width, height, palette, image } = doc
  if (typeof sha256 !== 'string' || typeof palette !== 'string' || typeof image !== 'string') {
    throw new Error('frame manifest is missing a string field')
  }
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error('frame manifest size must be integers')
  return {
    schema_version: FRAME_SCHEMA_VERSION,
    generated_at: normalizeUtc(String(doc.generated_at), 'generated_at'),
    rendered_at: normalizeUtc(String(doc.rendered_at), 'rendered_at'),
    sha256,
    width: width as number,
    height: height as number,
    palette,
    image,
  }
}
