// Runs the render function once outside Lambda, with the same environment
// contract (LIFEBOARD_STORE=local:<dir> for a local store, WIDGETS,
// STALE_AFTER_SECONDS, TIMEZONE). Used by the local dev loop (`make run FN=render`,
// `make dev`).
//
// Prints the handler result as one JSON line on stdout; logs go to stderr so the
// result stays machine-readable.
//
// Usage: tsx src/lambda/cli.ts

import { configFromEnv } from './config.js'
import { createHandler } from './handler.js'
import { errorFields, jsonLogger } from './log.js'

const log = jsonLogger({ source: 'cli' }, configFromEnv().logLevel, (line) => process.stderr.write(`${line}\n`))

try {
  const result = await createHandler({ log })()
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  log('error', 'render failed', { error: errorFields(error) })
  process.exitCode = 1
}
