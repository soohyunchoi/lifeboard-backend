import { describe, expect, it } from 'vitest'
import {
  formatPythonUtc,
  type FrameManifest,
  manifestToJson,
  parseManifest,
  parseWidgetPayload,
  payloadGeneratedAt,
} from '../../src/lambda/contract.js'

const MANIFEST: FrameManifest = {
  schema_version: 1,
  generated_at: '2026-11-27T23:10:00+00:00',
  rendered_at: '2026-11-27T23:14:00+00:00',
  sha256: '9a5104a9888b2130748a1567a7df8e9ce5d80e33155d85a7777255aa49d9ef5d',
  width: 1200,
  height: 1600,
  palette: 'spectra6',
  image: 'latest.png',
}

describe('formatPythonUtc', () => {
  it('matches datetime.isoformat() for whole seconds', () => {
    expect(formatPythonUtc(new Date('2026-01-01T12:00:00Z'))).toBe('2026-01-01T12:00:00+00:00')
  })

  it('writes a six-digit fraction when there are milliseconds', () => {
    expect(formatPythonUtc(new Date('2026-01-01T12:00:00.123Z'))).toBe('2026-01-01T12:00:00.123000+00:00')
    expect(formatPythonUtc(new Date('2026-01-01T12:00:00.004Z'))).toBe('2026-01-01T12:00:00.004000+00:00')
  })
})

describe('manifestToJson', () => {
  it('is byte-identical to FrameManifest.to_json in Python', () => {
    // Output of lifeboard.common.contract.FrameManifest(...).to_json() for the same fields.
    expect(manifestToJson(MANIFEST)).toBe(
      '{"schema_version":1,"generated_at":"2026-11-27T23:10:00+00:00","rendered_at":"2026-11-27T23:14:00+00:00",' +
        '"sha256":"9a5104a9888b2130748a1567a7df8e9ce5d80e33155d85a7777255aa49d9ef5d","width":1200,"height":1600,' +
        '"palette":"spectra6","image":"latest.png"}',
    )
  })

  it('normalizes other offsets to UTC and keeps Python microseconds', () => {
    const json = manifestToJson({
      ...MANIFEST,
      generated_at: '2026-11-27T18:10:00-05:00',
      rendered_at: '2026-11-27T23:14:00.123456+00:00',
    })
    expect(JSON.parse(json)).toMatchObject({
      generated_at: '2026-11-27T23:10:00+00:00',
      rendered_at: '2026-11-27T23:14:00.123456+00:00',
    })
  })

  it('round-trips through parseManifest', () => {
    expect(parseManifest(manifestToJson(MANIFEST))).toEqual(MANIFEST)
  })
})

describe('parseManifest', () => {
  it('rejects an unknown schema version', () => {
    expect(() => parseManifest(JSON.stringify({ ...MANIFEST, schema_version: 2 }))).toThrow(/schema_version/)
  })
})

describe('parseWidgetPayload', () => {
  const envelope = { schema_version: 1, widget: 'surf', generated_at: '2026-01-01T12:00:00+00:00', data: { a: 1 } }

  it('accepts a Python-written envelope', () => {
    const payload = parseWidgetPayload(JSON.stringify(envelope))
    expect(payload).toEqual(envelope)
    expect(payloadGeneratedAt(payload).toISOString()).toBe('2026-01-01T12:00:00.000Z')
  })

  it('defaults missing data to an empty object', () => {
    const { data: _data, ...rest } = envelope
    expect(parseWidgetPayload(JSON.stringify(rest)).data).toEqual({})
  })

  it.each([
    ['an unknown schema version', { ...envelope, schema_version: 999 }, /schema_version/],
    ['a naive timestamp', { ...envelope, generated_at: '2026-01-01T12:00:00' }, /UTC offset/],
    ['no widget name', { ...envelope, widget: '' }, /widget name/],
    ['non-object data', { ...envelope, data: [1] }, /data/],
  ])('rejects %s', (_name, doc, error) => {
    expect(() => parseWidgetPayload(JSON.stringify(doc))).toThrow(error)
  })

  it('rejects malformed JSON', () => {
    expect(() => parseWidgetPayload('{')).toThrow()
  })
})
