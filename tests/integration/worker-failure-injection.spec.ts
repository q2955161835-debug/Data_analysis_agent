import { describe, expect, test, vi } from 'vitest'

import type { WorkflowEvent, WorkflowPlan, WorkerResponse } from '../../packages/contracts/src/index.js'
import { project } from '../../packages/workflow-core/src/index.js'
import { createWorkerTool, type ScopedWorkerRequest } from '../../packages/tools/src/worker-tool.js'
import { injectFirstWorkerTimeout } from '../../scripts/live-failure-injection.mjs'


const occurredAt = '2026-08-17T15:15:00.000Z'
const taskId = 'task-retry-injection'
const stageId = 'S001-quality'


const plan: WorkflowPlan = {
  schemaVersion: '1.0', taskId, planVersion: 1,
  stages: [{
    id: stageId, capability: 'quality', operation: 'quality.profile', dependsOn: [], skills: [],
    inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
    outputs: [{ path: 'work/stages/S001-quality/runs/run-retry/profile.json', mediaType: 'application/json' }],
    risks: ['read', 'write'], acceptance: [],
  }],
}


function request(runId: string): ScopedWorkerRequest {
  return {
    schemaVersion: '1.0', taskId, taskRoot: 'D:\\trusted-task', stageId, runId,
    capability: 'quality', operation: 'quality.profile',
    inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }], parameters: {},
    outputDir: `work/stages/${stageId}/runs/${runId}`,
    limits: { timeoutSeconds: 30, maxOutputBytes: 10_000 },
  }
}


function successfulResponse(runId: string): WorkerResponse {
  return {
    schemaVersion: '1.0', status: 'ok', warnings: [],
    artifacts: [{
      path: `work/stages/${stageId}/runs/${runId}/profile.json`, sha256: 'a'.repeat(64), bytes: 12,
      mediaType: 'application/json', createdAt: occurredAt,
    }],
    metrics: { elapsedMs: 8 },
  }
}


function planEvent(type: WorkflowEvent['type'], payload: Record<string, unknown>, runId: string, eventId: string): WorkflowEvent {
  return { schemaVersion: '1.0', eventId, taskId, runId, type, occurredAt, payload, ...(type.startsWith('stage.') ? { stageId } : {}) }
}


describe('controlled Worker timeout recovery', () => {
  test('uses a new runId after the injected first timeout and never republishes the failed run artifact', async () => {
    const lifecycle: WorkflowEvent[] = []
    const executeWorker = vi.fn(async (value: ScopedWorkerRequest) => successfulResponse(value.runId))
    const tool = createWorkerTool({
      executeWorker: injectFirstWorkerTimeout(executeWorker),
      taskRootFor: () => 'D:\\trusted-task',
      appendWorkflowEvent: async event => { lifecycle.push(event) },
      now: () => occurredAt,
    })

    await expect(tool.execute(request('run-timeout'), new AbortController().signal)).resolves.toMatchObject({
      status: 'error', artifacts: [], error: { code: 'WORKER_TIMEOUT_INJECTED', retryable: true },
    })
    expect(executeWorker).not.toHaveBeenCalled()

    lifecycle.push(planEvent('stage.retry-requested', { reason: 'operator approved retry' }, 'run-timeout', 'retry-requested'))
    await expect(tool.execute(request('run-retry'), new AbortController().signal)).resolves.toEqual(successfulResponse('run-retry'))

    expect(executeWorker).toHaveBeenCalledTimes(1)
    expect(executeWorker).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-retry' }), expect.any(AbortSignal))
    expect(lifecycle.map(event => [event.type, event.runId])).toEqual([
      ['stage.started', 'run-timeout'],
      ['stage.failed', 'run-timeout'],
      ['stage.retry-requested', 'run-timeout'],
      ['stage.started', 'run-retry'],
      ['artifact.published', 'run-retry'],
      ['stage.completed', 'run-retry'],
    ])
    expect(lifecycle.filter(event => event.runId === 'run-timeout' && event.type === 'artifact.published')).toEqual([])
    expect(project([
      planEvent('plan.proposed', { plan }, 'plan-run', 'plan-proposed'),
      planEvent('plan.approved', { requestId: 'plan-approval', actor: 'test' }, 'plan-run', 'plan-approved'),
      ...lifecycle,
    ]).stages[stageId]).toMatchObject({ status: 'completed', activeRunId: 'run-retry', completedRunId: 'run-retry' })
  })
})
