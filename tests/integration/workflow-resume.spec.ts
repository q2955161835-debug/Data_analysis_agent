import { describe, expect, test } from 'vitest'

import type { WorkflowEvent, WorkflowPlan } from '../../packages/contracts/src/index.js'
import { decideResume, project } from '../../packages/workflow-core/src/index.js'


const plan: WorkflowPlan = {
  schemaVersion: '1.0', taskId: '20260816-resume', planVersion: 1,
  stages: [{
    id: 'S001-statistics', capability: 'statistics', operation: 'statistics.descriptive', dependsOn: [],
    skills: [], inputs: [], outputs: [{ path: 'work/result.json', mediaType: 'application/json' }],
    risks: ['read'], acceptance: [],
  }],
}


function event(
  eventId: string,
  type: WorkflowEvent['type'],
  payload: Record<string, unknown> = {},
  stageId?: string,
  runId = 'run-1',
): WorkflowEvent {
  return {
    schemaVersion: '1.0', eventId, taskId: plan.taskId, runId,
    ...(stageId === undefined ? {} : { stageId }), type,
    occurredAt: `2026-08-16T01:00:0${eventId.slice(-1)}.000Z`, payload,
  }
}


const base = [
  event('evt-1', 'plan.proposed', { plan }),
  event('evt-2', 'plan.approved', { requestId: 'plan-1', actor: 'user' }),
  event('evt-3', 'stage.started', {}, 'S001-statistics'),
]


describe('event-replayed workflow resume', () => {
  test('distinguishes tool-before, in-tool, artifact-published, and approval-wait interruptions', () => {
    expect(decideResume(project(base), plan).reason).toBe('RESUME_BEFORE_TOOL')
    expect(decideResume(project([
      ...base,
      event('evt-4', 'tool.requested', { requestId: 'risk-1' }, 'S001-statistics'),
      event('evt-5', 'tool.approved', { requestId: 'risk-1', actor: 'user' }, 'S001-statistics'),
    ]), plan).reason).toBe('RECOVERY_SIDE_EFFECT_UNCERTAIN')
    expect(decideResume(project([
      ...base,
      event('evt-4', 'artifact.published', { artifact: {
        path: 'work/result.json', sha256: 'a'.repeat(64), bytes: 1,
        mediaType: 'application/json', createdAt: '2026-08-16T01:00:04.000Z',
      } }, 'S001-statistics'),
    ]), plan).reason).toBe('FINALIZE_PUBLISHED_OUTPUTS')
    expect(decideResume(project([
      ...base,
      event('evt-4', 'tool.requested', { requestId: 'risk-1' }, 'S001-statistics'),
    ]), plan).reason).toBe('APPROVAL_PENDING')
  })

  test('treats repeated completion/artifact events from one run as idempotent and requires a new run for retry', () => {
    const artifact = {
      path: 'work/result.json', sha256: 'a'.repeat(64), bytes: 1,
      mediaType: 'application/json', createdAt: '2026-08-16T01:00:04.000Z',
    }
    const complete = project([
      ...base,
      event('evt-4', 'artifact.published', { artifact }, 'S001-statistics'),
      event('evt-5', 'artifact.published', { artifact }, 'S001-statistics'),
      event('evt-6', 'stage.completed', {}, 'S001-statistics'),
      event('evt-7', 'stage.completed', {}, 'S001-statistics'),
    ])
    expect(complete.artifacts).toHaveLength(1)
    expect(decideResume(complete, plan).kind).toBe('complete')
    expect(() => project([
      ...base,
      event('evt-4', 'artifact.published', { artifact }, 'S001-statistics'),
      event('evt-5', 'artifact.published', {
        artifact: { ...artifact, sha256: 'b'.repeat(64) },
      }, 'S001-statistics'),
    ])).toThrowError(expect.objectContaining({ code: 'ARTIFACT_PUBLICATION_CONFLICT' }))

    const failed = [
      ...base,
      event('evt-4', 'stage.failed', { error: { code: 'TRANSIENT', message: 'retry', retryable: true } }, 'S001-statistics'),
      event('evt-5', 'stage.retry-requested', { reason: 'approved retry' }, 'S001-statistics'),
    ]
    expect(() => project([...failed, event('evt-6', 'stage.started', {}, 'S001-statistics')]))
      .toThrowError(expect.objectContaining({ code: 'WORKFLOW_RUN_ID_REUSED' }))
    expect(project([...failed, event('evt-6', 'stage.started', {}, 'S001-statistics', 'run-2')])
      .stages['S001-statistics']?.activeRunId).toBe('run-2')
  })

  test('records cancellation and requires an explicit retry before a new run', () => {
    const cancelled = [
      ...base,
      event('evt-4', 'stage.cancelled', { reason: 'user cancelled' }, 'S001-statistics'),
    ]
    expect(decideResume(project(cancelled), plan).reason).toBe('CANCELLED_RESUME_REQUIRED')
    expect(() => project([...cancelled, event('evt-5', 'stage.started', {}, 'S001-statistics', 'run-2')]))
      .toThrowError(expect.objectContaining({ code: 'WORKFLOW_STATE_TRANSITION_INVALID' }))
    expect(project([
      ...cancelled,
      event('evt-5', 'stage.retry-requested', { reason: 'user resumed' }, 'S001-statistics'),
      event('evt-6', 'stage.started', {}, 'S001-statistics', 'run-2'),
    ]).stages['S001-statistics']?.status).toBe('running')
  })
})
