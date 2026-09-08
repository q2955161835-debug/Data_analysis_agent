import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'
import type { WorkflowEvent, WorkflowPlan } from '../../packages/contracts/src/index.js'
import { createWorkflowPlanTool } from '../../packages/tools/src/workflow-plan-tool.js'
import { createWorkerTool } from '../../packages/tools/src/worker-tool.js'
import { EventStore, PlanStore, project } from '../../packages/workflow-core/src/index.js'

const roots: string[] = []
const signal = new AbortController().signal
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture(status: 'failed' | 'blocked' | 'cancelled' | 'completed' = 'failed') {
  const taskRoot = await mkdtemp(path.join(os.tmpdir(), 'da-retry-'))
  roots.push(taskRoot)
  await mkdir(path.join(taskRoot, 'work'))
  const taskId = '20260908-retry'
  const stageId = 'S001-quality'
  const plan: WorkflowPlan = { schemaVersion: '1.0', taskId, planVersion: 1, stages: [{
    id: stageId, capability: 'quality', operation: 'quality.profile', dependsOn: [],
    skills: [], inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }], outputs: [],
    risks: ['read', 'write'], acceptance: [],
  }] }
  const events = new EventStore(taskRoot)
  const event = (type: WorkflowEvent['type'], payload = {}, runId = 'first'): WorkflowEvent => ({
    schemaVersion: '1.0', taskId, stageId, runId, type, payload,
    eventId: randomUUID(), occurredAt: new Date().toISOString(),
  })
  await new PlanStore(taskRoot).append(plan, 'Initial')
  await events.appendBatch([
    event('plan.proposed', { plan }), event('plan.approved', { requestId: 'plan:1', planVersion: 1, actor: 'user' }),
    event('stage.started'), event(`stage.${status}`, status === 'completed' ? {} : status === 'cancelled'
      ? { reason: 'User cancelled' } : { error: { code: 'WORKER_TIMEOUT', message: 'Timed out', retryable: true } }),
  ], { validateProjection: true })
  const oldPath = path.join(taskRoot, 'work', 'stages', stageId, 'runs', 'first', 'partial.txt')
  await mkdir(path.dirname(oldPath), { recursive: true })
  await writeFile(oldPath, 'retained partial evidence')
  const state = async () => { const entries = []; for await (const e of events.read(taskId)) entries.push(e); return project(entries) }
  return { taskId, taskRoot, stageId, plan, events, event, oldPath, state }
}

describe('explicit workflow retry', () => {
  test.each(['failed', 'blocked', 'cancelled'] as const)('reapproves a %s stage and keeps its old run isolated', async status => {
    const f = await fixture(status)
    const approval = vi.fn(async (_request: { id: string; summary: string }) => 'approved' as const)
    const tool = createWorkflowPlanTool({ taskRootFor: () => f.taskRoot, requestApproval: approval })
    await tool.execute({ taskId: f.taskId, taskRoot: f.taskRoot, plan: { ...f.plan, planVersion: 2 },
      retryStageIds: [f.stageId], reason: 'Explicit retry' }, signal)
    expect(approval.mock.calls[0]![0]).toMatchObject({ summary: expect.stringContaining(`Retry stages=${f.stageId}`) })
    const executeWorker = vi.fn(async () => ({ schemaVersion: '1.0' as const, status: 'ok' as const,
      artifacts: [], warnings: [], metrics: { elapsedMs: 1 } }))
    const worker = createWorkerTool({ taskRootFor: () => f.taskRoot, executeWorker,
      appendWorkflowEvent: e => f.events.appendBatch([e], { validateProjection: true }) })
    const request = { schemaVersion: '1.0', taskId: f.taskId, taskRoot: f.taskRoot, stageId: f.stageId,
      runId: 'first', capability: 'quality', operation: 'quality.profile', inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
      parameters: {}, outputDir: `work/stages/${f.stageId}/runs/first`, limits: { timeoutSeconds: 30, maxOutputBytes: 1000000 } }
    await expect(worker.execute(request, signal)).rejects.toMatchObject({ code: 'WORKFLOW_RUN_ID_REUSED' })
    expect(executeWorker).not.toHaveBeenCalled()
    await worker.execute({ ...request, runId: 'second', outputDir: `work/stages/${f.stageId}/runs/second` }, signal)
    expect(executeWorker).toHaveBeenCalledTimes(1)
    expect((await f.state()).stages[f.stageId]).toMatchObject({ status: 'completed', attempts: 2, completedRunId: 'second' })
    expect(await readFile(f.oldPath, 'utf8')).toBe('retained partial evidence')
    expect(await new PlanStore(f.taskRoot).history(f.taskId)).toHaveLength(2)
  })

  test('a denied retry cannot use the old plan approval; a fresh revision may be approved', async () => {
    const f = await fixture()
    const approval = vi.fn().mockResolvedValueOnce('denied').mockResolvedValueOnce('approved')
    const tool = createWorkflowPlanTool({ taskRootFor: () => f.taskRoot, requestApproval: approval })
    await tool.execute({ taskId: f.taskId, taskRoot: f.taskRoot, plan: { ...f.plan, planVersion: 2 },
      retryStageIds: [f.stageId], reason: 'Retry proposed' }, signal)
    await expect(f.events.appendBatch([f.event('stage.started', {}, 'second')], { validateProjection: true }))
      .rejects.toMatchObject({ code: 'WORKFLOW_PLAN_APPROVAL_REQUIRED' })
    await tool.execute({ taskId: f.taskId, taskRoot: f.taskRoot, plan: { ...f.plan, planVersion: 3 }, reason: 'New user request' }, signal)
    await f.events.appendBatch([f.event('stage.started', {}, 'second')], { validateProjection: true })
    expect((await f.state()).stages[f.stageId]).toMatchObject({ status: 'running', attempts: 2 })
    expect((await f.state()).approvals['plan:2']).toBeUndefined()
  })

  test.each([['S001-quality', 'S001-quality'], ['unknown'], 'S001-quality', [null]].map(value => [value]))('rejects invalid retries without appending history: %j', async retryStageIds => {
    const f = await fixture()
    const approval = vi.fn(async () => 'approved' as const)
    const tool = createWorkflowPlanTool({ taskRootFor: () => f.taskRoot, requestApproval: approval })
    await expect(tool.execute({ taskId: f.taskId, taskRoot: f.taskRoot, plan: { ...f.plan, planVersion: 2 },
      retryStageIds, reason: 'Invalid' }, signal)).rejects.toThrow('WORKFLOW_PLAN_RETRY_INVALID')
    expect(approval).not.toHaveBeenCalled()
    expect(await new PlanStore(f.taskRoot).history(f.taskId)).toHaveLength(1)
    expect((await f.state()).stages[f.stageId]?.status).toBe('failed')
  })

  test('does not retry a completed stage', async () => {
    const f = await fixture('completed')
    const approval = vi.fn(async () => 'approved' as const)
    const tool = createWorkflowPlanTool({ taskRootFor: () => f.taskRoot, requestApproval: approval })
    await expect(tool.execute({ taskId: f.taskId, taskRoot: f.taskRoot, plan: { ...f.plan, planVersion: 2 },
      retryStageIds: [f.stageId], reason: 'Invalid completed retry' }, signal)).rejects.toThrow('WORKFLOW_PLAN_RETRY_INVALID')
    expect(approval).not.toHaveBeenCalled()
  })
})
