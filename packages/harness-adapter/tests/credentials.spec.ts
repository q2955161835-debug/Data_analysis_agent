import { describe, expect, test, vi } from 'vitest'

import {
  getDeepSeekCredentialStatus,
  probeDeepSeekConnection,
} from '../src/credentials.js'


const sentinel = 'deepseek-credentials-sentinel-must-not-leak'

describe('DeepSeek credential boundary', () => {
  test('prefers the Harness Credential Service and returns only a safe status object', async () => {
    const status = await getDeepSeekCredentialStatus({
      credentials: {
        async describe() {
          return { configured: true, source: 'project-env', writable: false }
        },
        async resolve() {
          return { value: sentinel, source: 'project-env' }
        },
      },
    })

    expect(status).toEqual({
      provider: 'deepseek',
      configured: true,
      source: 'harness-credential-service',
    })
    expect(JSON.stringify(status)).not.toContain(sentinel)
    expect(Object.keys(status)).not.toContain('value')
  })

  test('falls back to a non-empty environment value only when the credential service is absent', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', sentinel)
    try {
      await expect(getDeepSeekCredentialStatus()).resolves.toEqual({
        provider: 'deepseek',
        configured: true,
        source: 'environment',
      })
      await expect(getDeepSeekCredentialStatus({
        credentials: {
          async describe() {
            return { configured: false, writable: false }
          },
        },
      })).resolves.toEqual({
        provider: 'deepseek',
        configured: false,
        source: 'none',
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  test('uses the official adapter for one bounded no-tool probe without exposing the credential', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const fetchSpy = vi.fn(async () => new Response([
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n'), { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const result = await probeDeepSeekConnection({
        timeoutMs: 60_000,
        maxTokens: 99,
        ctx: {
          credentials: {
            async resolve() {
              return { value: sentinel, source: 'test' }
            },
          },
        },
      })

      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(timeoutSpy).toHaveBeenCalledWith(30_000)
      expect(result.ok).toBe(true)
      expect(result.model).toBe('deepseek-v4-flash')
      const request = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as {
        max_tokens?: number
        messages?: Array<{ content?: string }>
        tools?: unknown
      }
      expect(request.max_tokens).toBe(8)
      expect(request.messages).toEqual([{ role: 'user', content: 'ok' }])
      expect(request.tools).toBeUndefined()
      expect(JSON.stringify(result)).not.toContain(sentinel)
    } finally {
      timeoutSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  test('treats the enforced token cap as a successful live connection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response([
      'data: {"choices":[{"delta":{"content":"bounded"},"finish_reason":null}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n'), { headers: { 'content-type': 'text/event-stream' } })))
    try {
      await expect(probeDeepSeekConnection({
        timeoutMs: 30_000,
        maxTokens: 8,
        ctx: {
          credentials: {
            async resolve() {
              return { value: sentinel, source: 'test' }
            },
          },
        },
      })).resolves.toMatchObject({ ok: true, model: 'deepseek-v4-flash' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('collapses provider errors without logging or serializing their secret-bearing message', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(sentinel) }))
    try {
      const result = await probeDeepSeekConnection({
        timeoutMs: 10,
        maxTokens: 1,
        ctx: {
          credentials: {
            async resolve() {
              return { value: sentinel, source: 'test' }
            },
          },
        },
      })

      expect(result).toEqual({ ok: false })
      expect(JSON.stringify(result)).not.toContain(sentinel)
      expect(consoleError).not.toHaveBeenCalled()
      expect(consoleLog).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
      consoleLog.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})
