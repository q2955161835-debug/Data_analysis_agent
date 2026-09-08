import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import { createHarnessBridge, type ProjectToolCall } from '../../packages/harness-adapter/src/index.js'
import { createFakeContext } from '../../packages/harness-adapter/tests/fake-context.js'
import type { WorkflowState } from '../../packages/workflow-core/src/index.js'
import {
  createPolicyEngine,
  installHarnessPolicyPlugin,
} from '../../packages/policies/src/harness-plugin.js'


const taskRoot = path.resolve('try', 'policy-task')


function state(): WorkflowState {
  return {
    taskId: 'task-1', planVersion: 1,
    stages: { 'stage-1': { status: 'running', attempts: 1 } },
    approvals: {}, artifacts: [],
  }
}


function call(overrides: Partial<ProjectToolCall> = {}): ProjectToolCall {
  const args = {
    taskId: 'task-1', stageId: 'stage-1', runId: 'run-1', taskRoot,
    outputDir: 'work/stages/stage-1/runs/run-1',
  }
  return {
    toolName: 'worker_run', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1', args,
    ...overrides,
  }
}


describe('policy bypass resistance', () => {
  test('asks for plan approval before direct Worker or Skill-originated tool calls', () => {
    const current = state()
    const engine = createPolicyEngine({ taskId: 'task-1', taskRoot, getState: () => current })

    expect(engine.evaluate(call())).toMatchObject({ kind: 'ask', requestId: 'plan:1' })
    expect(engine.evaluate(call({ toolName: 'worker_run', args: { ...(call().args as object), invokedBySkill: 'statistical-analysis' } })))
      .toMatchObject({ kind: 'ask', requestId: 'plan:1' })
  })

  test('denies a mutating tool without a stage and run scope', () => {
    const current = state()
    current.approvals['plan:1'] = { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' }
    const engine = createPolicyEngine({ taskId: 'task-1', taskRoot, getState: () => current })

    expect(engine.evaluate({
      toolName: 'worker_run', taskId: 'task-1',
      args: { taskId: 'task-1', taskRoot, outputDir: 'work/unscoped' },
    })).toEqual({ kind: 'deny', reason: 'POLICY_EXECUTION_SCOPE_REQUIRED' })
  })

  test('requires a new risky approval after run or output changes', () => {
    const current = state()
    current.approvals['plan:1'] = { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' }
    const engine = createPolicyEngine({ taskId: 'task-1', taskRoot, getState: () => current })
    const first = engine.evaluate(call())
    expect(first).toMatchObject({ kind: 'ask' })
    if (first.kind !== 'ask') throw new Error('expected approval request')
    current.approvals[first.requestId] = {
      decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:01:00.000Z',
      requestDigest: engine.lastRequest(first.requestId)!.requestDigest,
    }
    expect(engine.evaluate(call())).toEqual({ kind: 'allow' })
    expect(engine.evaluate(call({
      runId: 'run-2',
      args: { ...(call().args as Record<string, unknown>), runId: 'run-2', outputDir: 'work/stages/stage-1/runs/run-2' },
    }))).toMatchObject({ kind: 'ask' })
  })

  test('denies path mutation and admits validated delivery to its internal approval gate', () => {
    const current = state()
    current.approvals['plan:1'] = { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' }
    const engine = createPolicyEngine({ taskId: 'task-1', taskRoot, getState: () => current })
    expect(engine.evaluate(call({
      args: { ...(call().args as Record<string, unknown>), outputDir: '../outside' },
    }))).toEqual({ kind: 'deny', reason: 'POLICY_PATH_ESCAPE' })

    const deliveryCall = call({
      toolName: 'delivery_publish',
      args: { taskId: 'task-1', stageId: 'stage-1', runId: 'run-1', taskRoot, outputDir: 'output/final' },
    })
    expect(engine.evaluate(deliveryCall)).toEqual({ kind: 'deny', reason: 'POLICY_VALIDATION_REQUIRED' })
    current.artifacts.push({
      path: 'output/acceptance/validation.json', sha256: 'a'.repeat(64), bytes: 1,
      createdAt: '2026-08-16T01:00:00.000Z', mediaType: 'application/vnd.da.validation+json',
    })
    expect(engine.evaluate(deliveryCall)).toEqual({ kind: 'allow' })
    expect(current.approvals.delivery).toBeUndefined()
  })

  test('installs both Harness policy layers and records only a safe result summary', async () => {
    const current = state()
    const context = createFakeContext()
    const resultListener = vi.fn()
    const dispose = installHarnessPolicyPlugin(createHarnessBridge(context), {
      taskId: 'task-1', taskRoot, getState: () => current, onToolResult: resultListener,
    })

    const guard = context.tools.guards[0]!
    expect(guard({ name: 'worker_run', arguments: { ...(call().args as object), outputDir: '../outside' } }))
      .toBe('POLICY_PATH_ESCAPE')
    const resultHook = context.listeners('tools/result')[0] as any
    resultHook(
      { name: 'worker_run', arguments: call().args },
      { isError: false, value: { apiKey: 'result-secret-must-not-appear' } },
    )
    expect(resultListener).toHaveBeenCalledWith({
      toolName: 'worker_run', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1', ok: true,
    })
    expect(JSON.stringify(resultListener.mock.calls)).not.toContain('result-secret-must-not-appear')
    dispose()
  })
})
