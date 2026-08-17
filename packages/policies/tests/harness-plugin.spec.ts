import type { ProjectToolCall } from '@data-analysis-agent/harness-adapter'
import type { WorkflowState } from '@data-analysis-agent/workflow-core'

import { createPolicyEngine } from '../src/harness-plugin.js'
import { approvalArgsDigest } from '../src/approval.js'

import { describe, expect, test } from 'vitest'


function state(): WorkflowState {
  return {
    taskId: 'task-policy',
    planVersion: 1,
    stages: { 'S001-quality-profile': { status: 'running', attempts: 1 } },
    approvals: { 'plan:1': { decision: 'approved', actor: 'user', occurredAt: '2026-08-17T05:00:00.000Z' } },
    artifacts: [],
  }
}


function workerCall(args: Record<string, unknown>): ProjectToolCall {
  return {
    toolName: 'worker_run', taskId: 'task-policy', stageId: 'S001-quality-profile', runId: 'live-quality-001', args,
  }
}


describe('Harness policy approval summary', () => {
  test('binds a risky worker ask summary to its canonical full arguments digest', () => {
    const args = {
      taskId: 'task-policy', taskRoot: 'D:\\trusted-task', stageId: 'S001-quality-profile', runId: 'live-quality-001',
      operation: 'quality.profile', inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
      parameters: { rules: [{ field: 'record_id', kind: 'unique', args: {} }] }, outputDir: 'work/live/quality',
    }
    const engine = createPolicyEngine({ taskId: 'task-policy', taskRoot: 'D:\\trusted-task', getState: state })
    const changed = { ...args, outputDir: 'work/live/other' }

    expect(engine.evaluate(workerCall(args))).toEqual({
      kind: 'ask',
      requestId: expect.any(String),
      summary: `worker_run (S001-quality-profile/live-quality-001): external_code, read, write; argsDigest=${approvalArgsDigest(args)}`,
    })
    expect(engine.evaluate(workerCall(changed))).toEqual(expect.objectContaining({
      kind: 'ask',
      summary: expect.stringContaining(approvalArgsDigest(changed)),
    }))
  })
})
