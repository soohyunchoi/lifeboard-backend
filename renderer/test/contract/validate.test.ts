import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatErrors, isValidPayload, payloadErrors, PayloadValidationError, validatePayload } from '../../src/contract/validate'

const sample = () => JSON.parse(readFileSync(new URL('../../contract/sample-payload.json', import.meta.url), 'utf8'))

describe('render payload validation', () => {
  it('accepts the contract sample', () => {
    expect(payloadErrors(sample())).toEqual([])
    expect(isValidPayload(sample())).toBe(true)
    expect(() => validatePayload(sample())).not.toThrow()
  })

  it('fails closed with every violation listed', () => {
    const p = sample()
    p.now.call_note = 'X'.repeat(29)
    p.week.pop()
    p.generated_at = 'yesterday'
    p.now.call = 'MEH'
    let err: unknown
    try {
      validatePayload(p)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(PayloadValidationError)
    const msg = (err as Error).message
    expect(msg).toContain('/now/call_note')
    expect(msg).toContain('/week')
    expect(msg).toContain('/generated_at')
    expect(msg).toContain('/now/call')
  })

  it('rejects unknown top-level and week fields (additionalProperties false)', () => {
    const p = sample()
    p.extra = 1
    p.week[0].am.note = 'x'
    const paths = payloadErrors(p).map((e) => e.instancePath)
    expect(paths).toContain('')
    expect(paths).toContain('/week/0/am')
  })

  it('never mutates the payload: extra todos fields survive', () => {
    const p = sample()
    p.todos.more = 3
    p.todos.open = 7
    validatePayload(p)
    expect(p.todos).toMatchObject({ more: 3, open: 7 })
  })

  it('counts code points for maxLength (34-character todo titles with an ellipsis pass)', () => {
    const p = sample()
    p.todos.today[0].title = `${'a'.repeat(33)}…`
    expect(payloadErrors(p)).toEqual([])
  })

  it('formats at most N errors', () => {
    expect(formatErrors([])).toBe('no errors')
    const errs = Array.from({ length: 10 }, (_, i) => ({ instancePath: `/x${i}`, message: 'bad', keyword: 'type', schemaPath: '', params: {} }))
    expect(formatErrors(errs, 2)).toBe('/x0 bad; /x1 bad; … and 8 more')
  })
})
