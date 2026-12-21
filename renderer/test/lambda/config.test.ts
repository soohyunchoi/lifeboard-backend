import { describe, expect, it } from 'vitest'
import { configFromEnv } from '../../src/lambda/config.js'

describe('configFromEnv', () => {
  it('reads the environment the CDK stack sets', () => {
    const cfg = configFromEnv({
      WIDGETS: 'todos,subway,surf',
      STALE_AFTER_SECONDS: '{"todos":900,"subway":360,"surf":10800}',
      TIMEZONE: 'America/New_York',
    })

    expect(cfg).toEqual({
      widgets: ['surf', 'todos'],
      staleAfterSeconds: { todos: 900, subway: 360, surf: 10800 },
      timeZone: 'America/New_York',
      logLevel: 'info',
    })
  })

  it('reads only the frame widgets that are deployed', () => {
    expect(configFromEnv({ WIDGETS: 'surf' }).widgets).toEqual(['surf'])
    expect(configFromEnv({}).widgets).toEqual([])
  })

  it('defaults to UTC and rejects unknown zones', () => {
    expect(configFromEnv({}).timeZone).toBe('UTC')
    expect(() => configFromEnv({ TIMEZONE: 'Mars/Olympus' })).toThrow(/TIMEZONE/)
  })

  it('rejects malformed stale thresholds', () => {
    expect(() => configFromEnv({ STALE_AFTER_SECONDS: '[1]' })).toThrow(/STALE_AFTER_SECONDS/)
    expect(() => configFromEnv({ STALE_AFTER_SECONDS: '{"surf":-1}' })).toThrow(/surf/)
  })
})
