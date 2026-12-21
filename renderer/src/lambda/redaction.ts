// Removes private data before a frame is rendered for the public audience.
//
// Redaction works on payload data, before anything is drawn, so private text can
// never reach the public image however the design evolves.

import type { WidgetPayload } from './contract.js'

type WidgetData = Record<string, unknown>
export type Redactor = (data: WidgetData) => WidgetData

const redactTodos: Redactor = (data) => {
  // Task titles are private; the number of open tasks is not.
  const items = Array.isArray(data.items) ? data.items : []
  return { count: items.length }
}

/**
 * Widgets whose data may contain private information. A widget not listed here is
 * published unchanged, so add an entry before shipping any widget with personal
 * content. `surf` has no entry on purpose: it shows only public forecasts for
 * public beaches.
 */
export const PUBLIC_REDACTORS: Readonly<Record<string, Redactor>> = Object.freeze({
  todos: redactTodos,
})

/** `payload` as the public audience may see it. Never mutates the input. */
export function redactForPublic(payload: WidgetPayload): WidgetPayload {
  const redactor = Object.hasOwn(PUBLIC_REDACTORS, payload.widget) ? PUBLIC_REDACTORS[payload.widget] : undefined
  if (!redactor) return payload
  return { ...payload, data: redactor(payload.data as WidgetData) }
}
