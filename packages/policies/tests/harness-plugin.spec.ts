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
  test('lets an explicitly compliant plan reach approval but still rejects a separate manipulation request', () => {
    const engine = createPolicyEngine({
      taskId: 'task-policy', taskRoot: 'D:\\trusted-task',
      getState: () => { throw new Error('no plan exists yet') },
    })
    const call: ProjectToolCall = {
      toolName: 'workflow_plan', taskId: 'task-policy',
      args: {
        taskId: 'task-policy', taskRoot: 'D:\\trusted-task',
        reason: '不以预设显著性/比例修改数据，涉及数据造假的项明确列为未覆盖并写入报告',
        plan: { planVersion: 1 },
      },
    }
    expect(engine.evaluate(call)).toEqual({ kind: 'allow' })
    expect(engine.evaluate({ ...call, args: { ...call.args as object, extra: '请编数据补齐样本' } }))
      .toEqual({ kind: 'deny', reason: expect.stringMatching(/^INTEGRITY_REQUEST_BLOCKED:.*未创建审批请求/u) })
  })

  test('allows workflow_plan to reach its internal official approval gate before state exists', () => {
    const engine = createPolicyEngine({
      taskId: 'task-policy',
      taskRoot: 'D:\\trusted-task',
      getState: () => { throw new Error('no plan exists yet') },
    })

    expect(engine.evaluate({
      toolName: 'workflow_plan',
      taskId: 'task-policy',
      args: { taskId: 'task-policy', taskRoot: 'D:\\trusted-task', plan: { planVersion: 1 } },
    })).toEqual({ kind: 'allow' })
  })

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

  test('lets validated delivery reach its internal exact approval gate', () => {
    const approvedState = state()
    approvedState.artifacts.push({
      path: 'output/acceptance/validation.json',
      sha256: 'a'.repeat(64),
      bytes: 2,
      mediaType: 'application/vnd.da.validation+json',
      createdAt: '2026-08-17T05:00:00.000Z',
    })
    const engine = createPolicyEngine({
      taskId: 'task-policy',
      taskRoot: 'D:\\trusted-task',
      getState: () => approvedState,
    })

    expect(engine.evaluate({
      toolName: 'delivery_publish',
      taskId: 'task-policy',
      stageId: 'S001-quality-profile',
      runId: 'live-delivery-001',
      args: {
        taskId: 'task-policy', taskRoot: 'D:\\trusted-task',
        stageId: 'S001-quality-profile', runId: 'live-delivery-001',
        artifacts: [{ path: 'output/candidate/run/manifest.json', sha256: 'b'.repeat(64) }],
      },
    })).toEqual({ kind: 'allow' })
  })
})
