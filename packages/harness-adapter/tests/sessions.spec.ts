import { describe, expect, test, vi } from 'vitest'

import { createHarnessBridge, HarnessAdapterError } from '../src/index.js'
import { createFakeContext } from './fake-context.js'


describe('HarnessBridge sessions, skills, and approval', () => {
  test('observes only durable correlation fields and drops reasoning or credential-shaped payloads', () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    const listener = vi.fn()
    bridge.observeSessionEvent(listener)
    const upstreamListener = context.listeners('session/event')[0] as any

    const secret = 'session-event-secret-must-not-appear'
    upstreamListener({ id: 'session-1' }, {
      seq: 1,
      eventId: 'upstream-1',
      type: 'tool/result',
      status: 'ok',
      reasoning: secret,
      data: {
        taskId: '20260816-中文任务',
        runId: 'run-1',
        stageId: 'stage-1',
        toolCallId: 'tool-1',
        content: secret,
        apiKey: secret,
      },
    })

    expect(listener).toHaveBeenCalledWith({
      sessionId: 'session-1',
      kind: 'tool/result',
      sequence: 1,
      eventId: 'upstream-1',
      taskId: '20260816-中文任务',
      runId: 'run-1',
      stageId: 'stage-1',
      toolCallId: 'tool-1',
      outcome: 'ok',
    })
    expect(JSON.stringify(listener.mock.calls)).not.toContain(secret)
  })

  test('maps a project boundary event id to the upstream sequence before forking', async () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)

    await bridge.forkSession('source', 'evt-7', 'child')

    expect(context.sessions.forks).toEqual([['source', 7, 'child']])
  })

  test('recovers only a sanitized snapshot of an already-restored live session', async () => {
    const context = createFakeContext()
    context.sessions.source.events.push({
      seq: 8,
      eventId: 'resume-event',
      data: { taskId: 'task-1', runId: 'run-2', apiKey: 'must-not-escape' },
    })
    const bridge = createHarnessBridge(context)

    await expect(bridge.recoverSession('source')).resolves.toEqual({
      sessionId: 'source',
      eventCount: 2,
      lastSequence: 8,
      events: [
        { sessionId: 'source', kind: 'unknown', sequence: 7, eventId: 'evt-7' },
        { sessionId: 'source', kind: 'unknown', sequence: 8, eventId: 'resume-event', taskId: 'task-1', runId: 'run-2' },
      ],
    })
    await expect(bridge.recoverSession('missing')).rejects.toEqual(
      expect.objectContaining<Partial<HarnessAdapterError>>({ code: 'HARNESS_SESSION_NOT_FOUND' }),
    )
  })

  test('omits credential-shaped correlation identifiers from a recovered session snapshot', async () => {
    const context = createFakeContext()
    const credentialLike = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-')
    context.sessions.source.events.push({
      seq: 9,
      type: credentialLike,
      eventId: credentialLike,
      taskId: credentialLike,
      runId: credentialLike,
      stageId: credentialLike,
      toolCallId: credentialLike,
      data: { eventId: credentialLike, taskId: credentialLike, runId: credentialLike },
    } as never)
    const bridge = createHarnessBridge(context)

    const recovered = await bridge.recoverSession('source')

    expect(recovered.events.at(-1)).toEqual({ sessionId: 'source', kind: 'unknown', sequence: 9 })
    expect(JSON.stringify(recovered)).not.toContain(credentialLike)
  })

  test('omits embedded provider-key fragments and slash-separated sensitive event kinds', async () => {
    const context = createFakeContext()
    const embeddedKey = ['task', ['sk', 'abcdefghijklmnopqrstuvwx'].join('-')].join('_')
    const secondEmbeddedKey = ['run', ['ds', 'zyxwvutsrqponmlkjihgfedc'].join('-')].join('_')
    const sensitiveKind = ['tool', 'api-key', 'result'].join('/')
    context.sessions.source.events.push({
      seq: 10,
      type: sensitiveKind,
      eventId: embeddedKey,
      taskId: embeddedKey,
      runId: embeddedKey,
      stageId: embeddedKey,
      toolCallId: embeddedKey,
    } as never)
    context.sessions.source.events.push({
      seq: 11,
      type: ['tool', secondEmbeddedKey, 'result'].join('/'),
      eventId: secondEmbeddedKey,
      taskId: secondEmbeddedKey,
      runId: secondEmbeddedKey,
      stageId: secondEmbeddedKey,
      toolCallId: secondEmbeddedKey,
    } as never)
    const bridge = createHarnessBridge(context)

    const recovered = await bridge.recoverSession('source')

    expect(recovered.events.slice(-2)).toEqual([
      { sessionId: 'source', kind: 'unknown', sequence: 10 },
      { sessionId: 'source', kind: 'unknown', sequence: 11 },
    ])
    expect(JSON.stringify(recovered)).not.toContain(embeddedKey)
    expect(JSON.stringify(recovered)).not.toContain(secondEmbeddedKey)
    expect(JSON.stringify(recovered)).not.toContain(sensitiveKind)
  })

  test('reports an unsupported boundary fork instead of simulating success', async () => {
    const context = createFakeContext()
    ;(context.sessions as { fork?: unknown }).fork = undefined
    const bridge = createHarnessBridge(context)

    await expect(bridge.forkSession('source', 'evt-7', 'child')).rejects.toEqual(
      expect.objectContaining<Partial<HarnessAdapterError>>({ code: 'HARNESS_SESSION_FORK_UNSUPPORTED' }),
    )
    expect(context.sessions.forks).toEqual([])
  })

  test('lists and loads skills with the same workspace context', async () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)

    await expect(bridge.listSkills('D:/workspace')).resolves.toEqual([
      { name: 'data-quality-provenance', description: 'Profile data quality' },
    ])
    await expect(bridge.loadSkill('data-quality-provenance', 'D:/workspace')).resolves.toEqual({
      name: 'data-quality-provenance',
      description: 'Profile data quality',
      content: 'Inspect provenance.',
    })
    expect(context.skills.lastOptions).toEqual({ cwd: 'D:/workspace' })
  })

  test('returns a stable missing-skill error', async () => {
    const bridge = createHarnessBridge(createFakeContext())

    await expect(bridge.loadSkill('missing', 'D:/workspace')).rejects.toEqual(
      expect.objectContaining<Partial<HarnessAdapterError>>({ code: 'HARNESS_SKILL_NOT_FOUND' }),
    )
  })

  test.each([
    ['allowed-once', 'approved'],
    ['rejected', 'denied'],
    ['cancelled', 'cancelled'],
    ['unavailable', 'denied'],
  ])('maps upstream approval outcome %s to %s', async (outcome, expected) => {
    const context = createFakeContext()
    context.approval.outcome = outcome
    const bridge = createHarnessBridge(context)

    await expect(bridge.requestApproval({ id: 'approval-1', summary: 'Confirm write' })).resolves.toBe(expected)
    expect(context.approval.requests).toHaveLength(1)
  })
})
