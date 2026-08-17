import { randomUUID } from 'node:crypto'

import { describe, expect, test, vi } from 'vitest'

import type { WorkflowEvent, WorkflowPlan, WorkerResponse } from '@data-analysis-agent/contracts'
import { project } from '@data-analysis-agent/workflow-core'

import { createWorkerTool, type ScopedWorkerRequest } from '../src/worker-tool.js'


const occurredAt = '2026-08-16T09:00:00.000Z'
const taskId = 'task-lifecycle'
const stageId = 'quality-profile'
const runId = 'worker-run-1'


const plan: WorkflowPlan = {
  schemaVersion: '1.0',
  taskId,
  planVersion: 1,
  stages: [{
    id: stageId,
    capability: 'quality',
    operation: 'quality.profile',
    dependsOn: [],
    skills: [],
    inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
    outputs: [],
    risks: ['read', 'write'],
    acceptance: [],
  }],
}


function baseEvent(type: WorkflowEvent['type'], payload: Record<string, unknown>, sequence: number): WorkflowEvent {
  return {
    schemaVersion: '1.0',
    eventId: `event-${sequence}-${randomUUID()}`,
    taskId,
    runId: `plan-${sequence}`,
    type,
    occurredAt,
    payload,
  }
}


function request(): ScopedWorkerRequest {
  return {
    taskId,
    schemaVersion: '1.0',
    taskRoot: 'D:\\trusted-task',
    stageId,
    runId,
    capability: 'quality',
    operation: 'quality.profile',
    inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
    parameters: {},
    outputDir: `work/stages/${stageId}/runs/${runId}`,
    limits: { timeoutSeconds: 30, maxOutputBytes: 10_000 },
  }
}


const successfulResponse: WorkerResponse = {
  schemaVersion: '1.0',
  status: 'ok',
  artifacts: [{
    path: `work/stages/${stageId}/runs/${runId}/profile.json`,
    sha256: 'a'.repeat(64),
    bytes: 101,
    mediaType: 'application/json',
    createdAt: occurredAt,
  }],
  warnings: [],
  metrics: { elapsedMs: 12 },
}


describe('worker_run lifecycle projection', () => {
  test('appends the started, artifact, and completed events in one replayable run', async () => {
    const lifecycle: WorkflowEvent[] = []
    const executeWorker = vi.fn(async () => successfulResponse)
    const tool = createWorkerTool({
      executeWorker,
      taskRootFor: () => 'D:\\trusted-task',
      appendWorkflowEvent: async event => { lifecycle.push(event) },
      now: () => occurredAt,
    })

    await expect(tool.execute(request(), new AbortController().signal)).resolves.toEqual(successfulResponse)

    expect(executeWorker).toHaveBeenCalledOnce()
    expect(lifecycle.map(event => event.type)).toEqual([
      'stage.started', 'artifact.published', 'stage.completed',
    ])
    expect(lifecycle.map(event => event.runId)).toEqual([runId, runId, runId])
    expect(new Set(lifecycle.map(event => event.eventId)).size).toBe(lifecycle.length)
    expect(project([
      baseEvent('plan.proposed', { plan }, 1),
      baseEvent('plan.approved', { requestId: 'plan-approval', actor: 'test' }, 2),
      ...lifecycle,
    ]).stages[stageId]).toMatchObject({ status: 'completed', activeRunId: runId })
  })

  test('fails closed before Worker execution when stage.started cannot be appended', async () => {
    const executeWorker = vi.fn(async () => successfulResponse)
    const tool = createWorkerTool({
      executeWorker,
      taskRootFor: () => 'D:\\trusted-task',
      appendWorkflowEvent: async () => { throw new Error('EVENT_APPEND_FAILED') },
      now: () => occurredAt,
    })

    await expect(tool.execute(request(), new AbortController().signal)).rejects.toThrow('EVENT_APPEND_FAILED')
    expect(executeWorker).not.toHaveBeenCalled()
  })

  test('records stage.failed and rejects when the Worker throws', async () => {
    const lifecycle: WorkflowEvent[] = []
    const failure = new Error('WORKER_THROWN')
    const tool = createWorkerTool({
      executeWorker: async () => { throw failure },
      taskRootFor: () => 'D:\\trusted-task',
      appendWorkflowEvent: async event => { lifecycle.push(event) },
      now: () => occurredAt,
    })

    await expect(tool.execute(request(), new AbortController().signal)).rejects.toBe(failure)
    expect(lifecycle.map(event => event.type)).toEqual(['stage.started', 'stage.failed'])
  })

  test.each([
    ['blocked', 'stage.blocked'],
    ['error', 'stage.failed'],
  ] as const)('projects a typed %s Worker response as %s', async (status, eventType) => {
    const lifecycle: WorkflowEvent[] = []
    const response: WorkerResponse = {
      ...successfulResponse,
      status,
      artifacts: [],
      error: { code: `WORKER_${status.toUpperCase()}`, message: status, retryable: false },
    }
    const tool = createWorkerTool({
      executeWorker: async () => response,
      taskRootFor: () => 'D:\\trusted-task',
      appendWorkflowEvent: async event => { lifecycle.push(event) },
      now: () => occurredAt,
    })

    await expect(tool.execute(request(), new AbortController().signal)).resolves.toEqual(response)
    expect(lifecycle.map(event => event.type)).toEqual(['stage.started', eventType])
  })

  test.each([
    ['artifact.published', successfulResponse],
    ['stage.completed', { ...successfulResponse, artifacts: [] }],
  ] as const)('does not return a successful Worker response when %s cannot be appended', async (failureType, response) => {
    const lifecycle: WorkflowEvent[] = []
    const tool = createWorkerTool({
      executeWorker: async () => response,
      taskRootFor: () => 'D:\\trusted-task',
      appendWorkflowEvent: async event => {
        lifecycle.push(event)
        if (event.type === failureType) throw new Error('EVENT_APPEND_FAILED')
      },
      now: () => occurredAt,
    })

    await expect(tool.execute(request(), new AbortController().signal)).rejects.toThrow('EVENT_APPEND_FAILED')
    expect(lifecycle.at(-1)?.type).toBe(failureType)
  })
})
