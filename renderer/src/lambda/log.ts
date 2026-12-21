// Structured logging: one JSON object per line, queryable with CloudWatch Logs
// Insights (fields: level, msg, ts, plus whatever the caller adds).

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type Logger = (level: LogLevel, msg: string, fields?: Record<string, unknown>) => void

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

export function parseLogLevel(value: string | undefined): LogLevel {
  return value !== undefined && value in ORDER ? (value as LogLevel) : 'info'
}

/** An Error as a plain object (JSON.stringify drops an Error's own properties). */
export function errorFields(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { message: String(err) }
  const out: Record<string, unknown> = { name: err.name, message: err.message }
  if (err.stack) out.stack = err.stack.split('\n').slice(0, 8).join('\n')
  return out
}

const replacer = (_key: string, value: unknown): unknown => (value instanceof Error ? errorFields(value) : value)

/**
 * A Logger writing JSON lines through `write` (stdout by default). `base` fields,
 * such as the request id, are added to every line.
 */
export function jsonLogger(
  base: Record<string, unknown> = {},
  minLevel: LogLevel = 'info',
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  return (level, msg, fields = {}) => {
    if (ORDER[level] < ORDER[minLevel]) return
    write(JSON.stringify({ level, msg, ts: new Date().toISOString(), ...base, ...fields }, replacer))
  }
}

export const silentLogger: Logger = () => {}
