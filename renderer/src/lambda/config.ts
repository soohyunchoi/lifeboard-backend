// Render function configuration, read from the environment the CDK stack sets
// (infra/lifeboard_stack.py, render_environment()) or that devtools sets locally.

import { type LogLevel, parseLogLevel } from './log.js'

/** Widgets the frame draws from. Others (e.g. subway) are configured but not shown. */
export const FRAME_WIDGETS = ['surf', 'todos'] as const
export type FrameWidget = (typeof FRAME_WIDGETS)[number]

export interface RenderConfig {
  /** Frame widgets that are deployed; an undeployed one is never read. */
  widgets: FrameWidget[]
  /** Max payload age in seconds per widget before it counts as stale. */
  staleAfterSeconds: Record<string, number>
  /** IANA zone used for displayed times and the day/night switch. */
  timeZone: string
  logLevel: LogLevel
}

function parseStaleAfter(raw: string | undefined): Record<string, number> {
  if (!raw) return {}
  const doc: unknown = JSON.parse(raw)
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new Error('STALE_AFTER_SECONDS must be a JSON object of widget name -> seconds')
  }
  const out: Record<string, number> = {}
  for (const [name, seconds] of Object.entries(doc)) {
    if (typeof seconds !== 'number' || !(seconds > 0)) throw new Error(`STALE_AFTER_SECONDS.${name} must be positive`)
    out[name] = seconds
  }
  return out
}

function validTimeZone(zone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    throw new Error(`TIMEZONE is not a valid IANA time zone: ${zone}`)
  }
  return zone
}

/**
 * Environment:
 *   WIDGETS              comma-separated names of the deployed widgets
 *   STALE_AFTER_SECONDS  JSON object of widget name -> max payload age in seconds
 *   TIMEZONE             IANA zone for displayed times (default UTC)
 *   LOG_LEVEL            debug | info (default) | warn | error
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): RenderConfig {
  const deployed = new Set(
    (env.WIDGETS ?? '')
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean),
  )
  return {
    widgets: FRAME_WIDGETS.filter((w) => deployed.has(w)),
    staleAfterSeconds: parseStaleAfter(env.STALE_AFTER_SECONDS),
    timeZone: validTimeZone(env.TIMEZONE || 'UTC'),
    logLevel: parseLogLevel(env.LOG_LEVEL),
  }
}
