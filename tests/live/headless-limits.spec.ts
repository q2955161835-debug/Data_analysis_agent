import { describe, expect, test, vi } from 'vitest'

import { apply } from '../fixtures/live/headless-limits/index.js'


describe('live Headless test-only limits plugin', () => {
  test('allows only the two exact worker approval reasons and delegates every other request', async () => {
    const handlers = new Map()
    apply({ on: (event, handler) => handlers.set(event, handler) })
    const approval = handlers.get('approval/request')

    expect(approval({
      toolName: 'worker_run',
      reason: 'worker_run (S001-quality-profile/live-quality-001): external_code, read, write',
    }, () => 'unavailable')).toBe('allowed-once')
    expect(approval({ toolName: 'worker_run', reason: 'worker_run (S001-quality-profile/live-quality-001): external_code, write' }, () => 'unavailable'))
      .toBe('unavailable')
    expect(approval({ toolName: 'pwsh', reason: 'pwsh: destructive' }, () => 'unavailable')).toBe('unavailable')
  })

  test('sets the token cap and blocks before a fifth model request reaches the next listener', async () => {
    const handlers = new Map()
    apply({ on: (event, handler) => handlers.set(event, handler) })
    const request = handlers.get('agent/request')
    let delegated = 0

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(request({}, async () => {
        delegated += 1
        return { maxTokens: 9 }
      })).resolves.toEqual({ maxTokens: 512 })
    }
    await expect(request({}, async () => {
      delegated += 1
      return { maxTokens: 9 }
    })).rejects.toThrow('LIVE_HEADLESS_MODEL_CALL_LIMIT_EXCEEDED')
    expect(delegated).toBe(4)
  })

  test('uses lower runner limits for the actual provider boundary', async () => {
    vi.stubEnv('DA_LIVE_MAX_MODEL_CALLS', '2')
    vi.stubEnv('DA_LIVE_MAX_TOKENS', '7')
    try {
      const handlers = new Map()
      apply({ on: (event, handler) => handlers.set(event, handler) })
      const request = handlers.get('agent/request')
      const next = vi.fn(async () => ({ maxTokens: 99 }))

      await expect(request({}, next)).resolves.toEqual({ maxTokens: 7 })
      await expect(request({}, next)).resolves.toEqual({ maxTokens: 7 })
      await expect(request({}, next)).rejects.toThrow('LIVE_HEADLESS_MODEL_CALL_LIMIT_EXCEEDED')
      expect(next).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
