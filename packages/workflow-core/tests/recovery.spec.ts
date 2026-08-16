import { describe, expect, test } from 'vitest'

import type { ArtifactRecord, WorkflowPlan } from '@data-analysis-agent/contracts'
import { decideResume } from '../src/recovery.js'
import type { WorkflowStageState, WorkflowState } from '../src/state.js'


const plan: WorkflowPlan = {
  schemaVersion: '1.0', taskId: '20260816-recovery', planVersion: 1,
  stages: [{
    id: 'S001-quality', capability: 'quality', operation: 'quality.profile', dependsOn: [],
    skills: ['data-quality-provenance'], inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
    outputs: [{ path: 'work/quality.json', mediaType: 'application/json' }],
    risks: ['read'], acceptance: [],
  }],
}


function state(stage: WorkflowStageState, artifacts: ArtifactRecord[] = []): WorkflowState {
  return {
    taskId: plan.taskId, planVersion: 1,
    stages: { 'S001-quality': stage },
    approvals: {
      'plan:1': { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' },
    },
    artifacts,
  }
}


describe('decideResume', () => {
  test('resumes a stage interrupted after start but before a Worker tool request', () => {
    expect(decideResume(state({
      status: 'running', attempts: 1, activeRunId: 'run-1', lastEventType: 'stage.started',
    }), plan)).toEqual({
      kind: 'resume-stage', stageId: 'S001-quality', reason: 'RESUME_BEFORE_TOOL',
    })
  })

  test('requires human verification for an approved tool with uncertain side effects', () => {
    expect(decideResume(state({
      status: 'running', attempts: 1, activeRunId: 'run-1', lastEventType: 'tool.approved',
    }), plan)).toEqual({
      kind: 'await-approval', stageId: 'S001-quality', reason: 'RECOVERY_SIDE_EFFECT_UNCERTAIN',
    })
  })

  test('finalizes complete published outputs but blocks partial publications', () => {
    const artifact: ArtifactRecord = {
      path: 'work/quality.json', sha256: 'a'.repeat(64), bytes: 1,
      mediaType: 'application/json', createdAt: '2026-08-16T01:01:00.000Z',
    }
    expect(decideResume(state({
      status: 'running', attempts: 1, activeRunId: 'run-1', lastEventType: 'artifact.published',
    }, [artifact]), plan)).toEqual({
      kind: 'resume-stage', stageId: 'S001-quality', reason: 'FINALIZE_PUBLISHED_OUTPUTS',
    })
    const multiOutput = { ...plan, stages: [{
      ...plan.stages[0]!, outputs: [
        ...plan.stages[0]!.outputs,
        { path: 'work/quality-extra.json', mediaType: 'application/json' },
      ],
    }] }
    expect(decideResume(state({
      status: 'running', attempts: 1, activeRunId: 'run-1', lastEventType: 'artifact.published',
    }, [artifact]), multiOutput)).toEqual({
      kind: 'blocked', stageId: 'S001-quality', reason: 'PARTIAL_OUTPUT_REQUIRES_VERIFICATION',
    })
  })

  test.each([
    [{ status: 'awaiting_approval', attempts: 1, activeRunId: 'run-1', lastEventType: 'tool.requested' }, 'await-approval', 'APPROVAL_PENDING'],
    [{ status: 'failed', attempts: 1, activeRunId: 'run-1', lastEventType: 'stage.failed', lastError: { code: 'TRANSIENT', message: 'retry', retryable: true } }, 'await-approval', 'EXPLICIT_RETRY_REQUIRED'],
    [{ status: 'failed', attempts: 1, activeRunId: 'run-1', lastEventType: 'stage.failed', lastError: { code: 'METHOD', message: 'invalid', retryable: false } }, 'replan', 'NON_RETRYABLE_FAILURE'],
    [{ status: 'cancelled', attempts: 1, activeRunId: 'run-1', lastEventType: 'stage.cancelled' }, 'await-approval', 'CANCELLED_RESUME_REQUIRED'],
    [{ status: 'blocked', attempts: 1, activeRunId: 'run-1', lastEventType: 'stage.blocked' }, 'blocked', 'BLOCKING_CONDITION_REMAINS'],
  ] as const)('returns %s for a durable interruption state', (stage, kind, reason) => {
    expect(decideResume(state(stage), plan)).toEqual({ kind, stageId: 'S001-quality', reason })
  })

  test('requires current plan approval and reports a complete plan', () => {
    const unapproved = state({ status: 'pending', attempts: 0 })
    unapproved.approvals = {}
    expect(decideResume(unapproved, plan)).toEqual({ kind: 'await-approval', reason: 'PLAN_APPROVAL_REQUIRED' })
    const completed = state({
      status: 'completed', attempts: 1, activeRunId: 'run-1', completedRunId: 'run-1', lastEventType: 'stage.completed',
    })
    expect(decideResume(completed, plan)).toEqual({ kind: 'complete', reason: 'WORKFLOW_COMPLETE' })
    completed.approvals = {}
    expect(decideResume(completed, plan)).toEqual({ kind: 'await-approval', reason: 'PLAN_APPROVAL_REQUIRED' })
  })
})
