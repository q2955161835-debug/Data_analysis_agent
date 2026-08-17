import { createHash } from 'node:crypto'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { apply } from '../fixtures/live/headless-limits/index.js'


function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonical(child)]),
  )
}


function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}


function approvalReason(args: Record<string, unknown>): string {
  return `worker_run (${args.stageId}/${args.runId}): external_code, read, write; argsDigest=${digest(args)}`
}


function expectedWorkerCall(stageId: string, runId: string, operation: string): Record<string, unknown> {
  return {
    taskId: 'live-test-task', schemaVersion: '1.0', taskRoot: 'D:\\trusted-task', stageId, runId,
    capability: operation.startsWith('quality.') ? 'quality' : 'statistics', operation,
    inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
    parameters: operation.startsWith('quality.') ? {
      fields: [
        { name: 'record_id', logical_type: 'identifier', nullable: false },
        { name: 'segment', logical_type: 'category', nullable: false },
        { name: 'revenue', logical_type: 'number', nullable: false },
        { name: 'orders', logical_type: 'integer', nullable: false },
      ],
      rules: [{ field: 'record_id', kind: 'unique', args: {} }],
    } : { fields: ['revenue', 'orders'] },
    outputDir: `work/stages/${stageId}/runs/${runId}`,
    limits: { timeoutSeconds: 90, maxOutputBytes: 2_000_000 },
  }
}


function install(): Map<string, any> {
  const quality = expectedWorkerCall('S001-quality-profile', 'live-quality-001', 'quality.profile')
  const statistics = expectedWorkerCall('S002-statistics-descriptive', 'live-statistics-001', 'statistics.descriptive')
  vi.stubEnv('DA_LIVE_WORKER_CALL_DIGEST_1', digest(quality))
  vi.stubEnv('DA_LIVE_WORKER_CALL_DIGEST_2', digest(statistics))
  const handlers = new Map()
  apply({ on: (event, handler) => handlers.set(event, handler) })
  return handlers
}


afterEach(() => vi.unstubAllEnvs())


describe('live Headless test-only limits plugin', () => {
  test('fails closed without exactly two runner-supplied worker digests', () => {
    expect(() => apply({ on: () => () => {} })).toThrow('LIVE_HEADLESS_WORKER_DIGEST_CONFIGURATION_INVALID')
  })

  test('allows an approval only for the matching policy args digest once', async () => {
    const handlers = install()
    const approval = handlers.get('approval/request')
    const quality = expectedWorkerCall('S001-quality-profile', 'live-quality-001', 'quality.profile')
    const reason = approvalReason(quality)

    expect(approval({ toolName: 'worker_run', reason, callId: 'quality-call' }, () => 'unavailable')).toBe('allowed-once')
    expect(approval({ toolName: 'worker_run', reason, callId: 'quality-call' }, () => 'unavailable')).toBe('unavailable')
  })

  test('denies changed worker inputs, parameters, outputDir, and unrelated approval requests', async () => {
    const handlers = install()
    const approval = handlers.get('approval/request')
    const quality = expectedWorkerCall('S001-quality-profile', 'live-quality-001', 'quality.profile')
    const changedCalls = [
      { ...quality, inputs: [{ path: 'input/other.csv', mediaType: 'text/csv' }] },
      { ...quality, parameters: { rules: [] } },
      { ...quality, outputDir: 'work/live/other' },
    ]

    for (const changed of changedCalls) {
      expect(approval({ toolName: 'worker_run', reason: approvalReason(changed), callId: 'changed-call' }, () => 'unavailable'))
        .toBe('unavailable')
    }
    expect(approval({ toolName: 'worker_run', reason: `worker_run (S001-quality-profile/live-quality-001): external_code, write; argsDigest=${'0'.repeat(64)}` }, () => 'unavailable'))
      .toBe('unavailable')
    expect(approval({ toolName: 'pwsh', reason: 'pwsh: destructive' }, () => 'unavailable')).toBe('unavailable')
  })

  test('disables reasoning, sets the token cap, and blocks before a fifth model request reaches the next listener', async () => {
    const handlers = install()
    const request = handlers.get('agent/request')
    let delegated = 0

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(request({}, async () => {
        delegated += 1
        return { maxTokens: 9 }
      })).resolves.toEqual({ maxTokens: 1024, reasoningEffort: 'off' })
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
      const handlers = install()
      const request = handlers.get('agent/request')
      const next = vi.fn(async () => ({ maxTokens: 99 }))

      await expect(request({}, next)).resolves.toEqual({ maxTokens: 7, reasoningEffort: 'off' })
      await expect(request({}, next)).resolves.toEqual({ maxTokens: 7, reasoningEffort: 'off' })
      await expect(request({}, next)).rejects.toThrow('LIVE_HEADLESS_MODEL_CALL_LIMIT_EXCEEDED')
      expect(next).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllEnvs() }
  })
})
