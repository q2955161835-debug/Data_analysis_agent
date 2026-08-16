import { describe, expect, test, vi } from 'vitest'

import { createHarnessBridge, HarnessAdapterError } from '../src/index.js'
import { createFakeContext } from './fake-context.js'


describe('HarnessBridge sessions, skills, and approval', () => {
  test('observes durable session events', () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    const listener = vi.fn()
    bridge.observeSessionEvent(listener)
    const upstreamListener = context.listeners('session/event')[0] as any

    upstreamListener({ id: 'session-1' }, { seq: 1, type: 'tool/result' })

    expect(listener).toHaveBeenCalledWith('session-1', { seq: 1, type: 'tool/result' })
  })

  test('maps a project boundary event id to the upstream sequence before forking', async () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)

    await bridge.forkSession('source', 'evt-7', 'child')

    expect(context.sessions.forks).toEqual([['source', 7, 'child']])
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
