import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import type { WorkflowEvent, WorkflowPlan } from '@data-analysis-agent/contracts'
import { project } from '../src/projector.js'


const plan: WorkflowPlan = {
  schemaVersion: '1.0',
  taskId: '20260816-projector',
  planVersion: 1,
  stages: [{
    id: 'S001-quality',
    capability: 'quality',
    operation: 'quality.profile',
    dependsOn: [],
    skills: ['data-quality-provenance'],
    inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
    outputs: [{ path: 'work/profile.json', mediaType: 'application/json' }],
    risks: ['read'],
    acceptance: [],
  }],
}


function event(
  eventId: string,
  type: WorkflowEvent['type'],
  payload: Record<string, unknown> = {},
  stageId?: string,
  occurredAt = '2026-08-16T01:00:00.000Z',
  runId = 'run-001',
): WorkflowEvent {
  return {
    schemaVersion: '1.0',
    eventId,
    taskId: plan.taskId,
    runId,
    ...(stageId === undefined ? {} : { stageId }),
    type,
    occurredAt,
    payload,
  }
}


const proposed = event('evt-1', 'plan.proposed', { plan })
const approved = event('evt-2', 'plan.approved', { requestId: 'approval-plan-v1', actor: 'user' })


describe('project', () => {
  test('rebuilds the same completed state from the same immutable events', () => {
    const events = [
      proposed,
      approved,
      event('evt-3', 'stage.started', {}, 'S001-quality', '2026-08-16T00:30:00.000Z'),
      event('evt-4', 'stage.completed', {}, 'S001-quality'),
    ]

    const first = project(events)
    const second = project(events)

    expect(first).toEqual(second)
    expect(first.planVersion).toBe(1)
    expect(first.stages['S001-quality']).toEqual({
      status: 'completed', attempts: 1, activeRunId: 'run-001', completedRunId: 'run-001',
      lastEventType: 'stage.completed',
    })
    expect(first.approvals['approval-plan-v1']).toMatchObject({ decision: 'approved', actor: 'user' })
    expect(first.lastEventId).toBe('evt-4')
  })

  test('rejects duplicate ids and illegal stage transitions', () => {
    expect(() => project([proposed, { ...approved, eventId: proposed.eventId }])).toThrowError(
      expect.objectContaining({ code: 'EVENT_ID_DUPLICATE' }),
    )
    expect(() => project([
      proposed,
      approved,
      event('evt-3', 'stage.completed', {}, 'S001-quality'),
    ])).toThrowError(expect.objectContaining({ code: 'WORKFLOW_STATE_TRANSITION_INVALID' }))
  })

  test('projects the approval request digest and rejects a malformed digest', () => {
    const requestDigest = 'b'.repeat(64)
    const state = project([
      proposed,
      event('evt-2-digest', 'plan.approved', {
        requestId: 'approval-plan-v1', actor: 'user', requestDigest,
      }),
    ])

    expect(state.approvals['approval-plan-v1']?.requestDigest).toBe(requestDigest)
    expect(() => project([
      proposed,
      event('evt-2-invalid-digest', 'plan.approved', {
        requestId: 'approval-plan-v1', actor: 'user', requestDigest: 'not-a-digest',
      }),
    ])).toThrowError(expect.objectContaining({ code: 'EVENT_PAYLOAD_INVALID' }))
  })

  test('returns a delivery stage to running after exact delivery approval', () => {
    const requestDigest = 'd'.repeat(64)
    const state = project([
      proposed,
      approved,
      event('evt-delivery-start', 'stage.started', {}, 'S001-quality'),
      event('evt-delivery-request', 'tool.requested', { requestId: 'delivery:request' }, 'S001-quality'),
      event('evt-delivery-approved', 'delivery.approved', {
        requestId: 'delivery:request', actor: 'user', requestDigest,
      }, 'S001-quality'),
    ])

    expect(state.stages['S001-quality']).toMatchObject({
      status: 'running', activeRunId: 'run-001', lastEventType: 'delivery.approved',
    })
    expect(state.approvals.delivery?.requestDigest).toBe(requestDigest)
  })

  test('requires an explicit retry event before restarting a failed stage', () => {
    const failed = [
      proposed,
      approved,
      event('evt-3', 'stage.started', {}, 'S001-quality'),
      event('evt-4', 'stage.failed', {
        error: { code: 'WORKER_FAILED', message: 'synthetic', retryable: true },
      }, 'S001-quality'),
    ]

    expect(() => project([...failed, event('evt-5', 'stage.started', {}, 'S001-quality')])).toThrowError(
      expect.objectContaining({ code: 'WORKFLOW_STATE_TRANSITION_INVALID' }),
    )

    const retried = project([
      ...failed,
      event('evt-5', 'stage.retry-requested', { reason: 'operator approved retry' }, 'S001-quality'),
      event('evt-6', 'stage.started', {}, 'S001-quality', '2026-08-16T01:00:00.000Z', 'run-002'),
    ])
    expect(retried.stages['S001-quality']).toEqual({
      status: 'running', attempts: 2, activeRunId: 'run-002', lastEventType: 'stage.started',
    })
  })

  test('applies a one-version replan without deleting completed stage history', () => {
    const revisedPlan: WorkflowPlan = {
      ...plan,
      planVersion: 2,
      stages: [
        ...plan.stages,
        {
          ...plan.stages[0]!,
          id: 'S002-statistics',
          capability: 'statistics',
          operation: 'statistics.descriptive',
          dependsOn: ['S001-quality'],
          inputs: [{ path: 'work/profile.json', mediaType: 'application/json' }],
          outputs: [{ path: 'work/statistics.json', mediaType: 'application/json' }],
        },
      ],
    }
    const state = project([
      proposed,
      approved,
      event('evt-3', 'stage.started', {}, 'S001-quality'),
      event('evt-4', 'stage.completed', {}, 'S001-quality'),
      event('evt-5', 'plan.revised', { plan: revisedPlan }),
    ])

    expect(state.planVersion).toBe(2)
    expect(state.stages['S001-quality']).toEqual({
      status: 'completed', attempts: 1, activeRunId: 'run-001', completedRunId: 'run-001',
      lastEventType: 'stage.completed',
    })
    expect(state.stages['S002-statistics']).toEqual({ status: 'pending', attempts: 0 })
  })

  test('projects checked-in complete and interrupted fixtures', () => {
    const fixture = (name: string): WorkflowEvent[] => readFileSync(
      path.resolve('tests', 'fixtures', 'workflow', name),
      'utf8',
    ).trim().split('\n').map(line => JSON.parse(line) as WorkflowEvent)

    expect(project(fixture('complete-run.events.jsonl')).stages['S001-quality']?.status).toBe('completed')
    expect(project(fixture('interrupted-run.events.jsonl')).stages['S001-quality']?.status).toBe('failed')
  })

  test('rejects an unknown schema without consulting model text or memory', () => {
    const unsupported = { ...proposed, schemaVersion: '2.0' } as unknown as WorkflowEvent
    expect(() => project([unsupported])).toThrowError(
      expect.objectContaining({ code: 'CONTRACT_SCHEMA_INVALID' }),
    )
  })

  test('allows one candidate runId to cross distinct package and validation stages', () => {
    const secondStagePlan: WorkflowPlan = {
      ...plan,
      stages: [
        ...plan.stages,
        {
          ...plan.stages[0]!, id: 'S002-statistics', capability: 'statistics',
          operation: 'statistics.descriptive', dependsOn: ['S001-quality'],
          outputs: [{ path: 'work/statistics.json', mediaType: 'application/json' }],
        },
      ],
    }
    expect(project([
      { ...proposed, payload: { plan: secondStagePlan } },
      approved,
      event('evt-candidate-run-1', 'stage.started', {}, 'S001-quality', undefined, 'candidate-001'),
      event('evt-candidate-run-2', 'stage.completed', {}, 'S001-quality', undefined, 'candidate-001'),
      event('evt-candidate-run-3', 'stage.started', {}, 'S002-statistics', undefined, 'candidate-001'),
    ]).stages['S002-statistics']).toMatchObject({ status: 'running', activeRunId: 'candidate-001' })
  })

  test('rejects reuse of an earlier runId by a retried attempt in the same stage', () => {
    expect(() => project([
      proposed,
      approved,
      event('evt-retry-run-1', 'stage.started', {}, 'S001-quality', undefined, 'run-001'),
      event('evt-retry-run-2', 'stage.failed', {
        error: { code: 'TRANSIENT', message: 'synthetic', retryable: true },
      }, 'S001-quality', undefined, 'run-001'),
      event('evt-retry-run-3', 'stage.retry-requested', { reason: 'operator approved retry' }, 'S001-quality', undefined, 'run-001'),
      event('evt-retry-run-4', 'stage.started', {}, 'S001-quality', undefined, 'run-001'),
    ])).toThrowError(expect.objectContaining({ code: 'WORKFLOW_RUN_ID_REUSED' }))
  })
})
