import { describe, expect, it } from 'vitest'
import type { WidgetPayload } from '../../src/lambda/contract.js'
import { PUBLIC_REDACTORS, redactForPublic } from '../../src/lambda/redaction.js'

const envelope = (widget: string, data: Record<string, unknown>) =>
  ({ schema_version: 1, widget, generated_at: '2026-01-01T12:00:00+00:00', data }) as WidgetPayload

describe('redactForPublic', () => {
  it('reduces todos to a count, dropping every title', () => {
    const todos = envelope('todos', {
      items: [
        { title: 'Renew passport', due: '2026-01-01' },
        { title: 'Call the dentist', due: '2025-12-30' },
      ],
    })

    const redacted = redactForPublic(todos)

    expect(redacted.data).toEqual({ count: 2 })
    expect(JSON.stringify(redacted)).not.toMatch(/passport|dentist/)
    expect(todos.data).toHaveProperty('items') // input untouched
  })

  it('counts zero when todos has no items list', () => {
    expect(redactForPublic(envelope('todos', {})).data).toEqual({ count: 0 })
  })

  it('passes widgets without a redactor through unchanged', () => {
    const surf = envelope('surf', { spots: [] })
    expect(redactForPublic(surf)).toBe(surf)
  })

  it('does not treat inherited object keys as redactors', () => {
    const odd = envelope('constructor', { a: 1 })
    expect(redactForPublic(odd)).toBe(odd)
  })

  it('covers every widget with personal content', () => {
    expect(Object.keys(PUBLIC_REDACTORS)).toEqual(['todos'])
  })
})
