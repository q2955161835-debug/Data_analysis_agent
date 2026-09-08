import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { WorkflowPlan } from '@data-analysis-agent/contracts'
import type { HarnessBridge } from '@data-analysis-agent/harness-adapter'
import { createTask } from '@data-analysis-agent/workspace'
import { forkWorkflow } from '../src/fork.js'
import { EventStore } from '../src/event-store.js'
import { PlanStore } from '../src/plan-store.js'
import { project } from '../src/projector.js'


const workspaceRoot = path.resolve('try', 'workflow-fork-unit')
const sourceTaskId = '20260816-source'
const childTaskId = '20260816-child'


function plan(): WorkflowPlan {
  return {
    schemaVersion: '1.0', taskId: sourceTaskId, planVersion: 1,
    stages: [{
      id: 'S001-quality', capability: 'quality', operation: 'quality.profile', dependsOn: [],
      skills: [], inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
      outputs: [{ path: 'output/candidate/v1/result.json', mediaType: 'application/json' }],
      risks: ['read'], acceptance: [],
    }],
  }
}


beforeEach(async () => {
  await rm(workspaceRoot, { recursive: true, force: true })
  const source = await createTask({ workspaceRoot, date: '20260816', slug: 'source', title: 'Source' })
  await writeFile(path.join(source.taskRoot, 'input', 'data.csv'), 'value\n1\n', 'utf8')
  await mkdir(path.join(source.taskRoot, 'output', 'final', 'v1'), { recursive: true })
  await writeFile(path.join(source.taskRoot, 'output', 'final', 'v1', 'secret.txt'), 'do not copy', 'utf8')
  const store = new PlanStore(source.taskRoot)
  await store.append(plan(), 'source plan')
  await store.append({
    ...plan(), planVersion: 2,
    stages: [
      ...plan().stages,
      {
        id: 'S002-delivery', capability: 'delivery', operation: 'delivery.produce',
        dependsOn: ['S001-quality'], skills: [],
        inputs: [{ path: 'output/candidate/v1/result.json', mediaType: 'application/json' }],
        outputs: [{ path: 'output/candidate/v2/report.txt', mediaType: 'text/plain' }],
        risks: ['write'], acceptance: [],
      },
    ],
  }, 'source plan revision')
  const history = await store.history(sourceTaskId)
  await new EventStore(source.taskRoot).appendBatch([
    { schemaVersion: '1.0', taskId: sourceTaskId, runId: 'plan', eventId: 'workflow-1',
      type: 'plan.proposed', occurredAt: '2026-08-16T01:00:00.000Z', payload: { plan: history[0] } },
    { schemaVersion: '1.0', taskId: sourceTaskId, runId: 'plan', eventId: 'workflow-2',
      type: 'plan.revised', occurredAt: '2026-08-16T02:00:00.000Z', payload: { plan: history[1] } },
  ], { validateProjection: true })
})
afterEach(async () => rm(workspaceRoot, { recursive: true, force: true }))


function bridge(forkSession = vi.fn(async () => {})): HarnessBridge {
  return { forkSession } as unknown as HarnessBridge
}


describe('forkWorkflow', () => {
  test('copies independent read-only inputs and child-scoped plan history without outputs or approvals', async () => {
    const harness = bridge()
    const result = await forkWorkflow({
      bridge: harness, workspaceRoot, sourceTaskId, sourceSessionId: 'source-session',
      boundaryEventId: 'workflow-2', sessionBoundaryEventId: 'evt-7', childTaskId, createSessionId: () => 'child-session',
      now: () => '2026-08-16T02:00:00.000Z', createEventId: () => 'fork-event-1',
    })

    expect(result).toMatchObject({ childTaskId, childSessionId: 'child-session' })
    expect(harness.forkSession).toHaveBeenCalledWith('source-session', 'evt-7', 'child-session')
    const inheritedInput = path.join(result.childTaskRoot, 'input', 'data.csv')
    await expect(readFile(inheritedInput, 'utf8')).resolves.toBe('value\n1\n')
    expect((await stat(inheritedInput)).mode & 0o222).toBe(0)
    await expect(stat(path.join(result.childTaskRoot, 'output', 'final', 'v1', 'secret.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    const history = await new PlanStore(result.childTaskRoot).history(childTaskId)
    expect(history).toHaveLength(2)
    expect(history.map(plan => [plan.planVersion, plan.taskId])).toEqual([
      [1, childTaskId], [2, childTaskId],
    ])
    const events = []
    for await (const event of new EventStore(result.childTaskRoot).read(childTaskId)) events.push(event)
    expect(project(events).approvals).toEqual({})
  })

  test('rolls back the child task if Harness boundary fork is unsupported', async () => {
    const harness = bridge(vi.fn(async () => { throw Object.assign(new Error('unsupported'), { code: 'HARNESS_SESSION_FORK_UNSUPPORTED' }) }))
    await expect(forkWorkflow({
      bridge: harness, workspaceRoot, sourceTaskId, sourceSessionId: 'source-session',
      boundaryEventId: 'workflow-2', sessionBoundaryEventId: 'evt-7', childTaskId, createSessionId: () => 'child-session',
    })).rejects.toMatchObject({ code: 'HARNESS_SESSION_FORK_UNSUPPORTED' })
    await expect(stat(path.join(workspaceRoot, 'tasks', childTaskId))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('does not inherit a plan revision written after the chosen workflow boundary', async () => {
    const harness = bridge()
    const result = await forkWorkflow({
      bridge: harness, workspaceRoot, sourceTaskId, sourceSessionId: 'source-session',
      boundaryEventId: 'workflow-1', sessionBoundaryEventId: '7', childTaskId,
    })
    const history = await new PlanStore(result.childTaskRoot).history(childTaskId)
    expect(history).toHaveLength(1)
    expect(history[0]?.stages).toHaveLength(1)
    expect(harness.forkSession).toHaveBeenCalledWith('source-session', '7', result.childSessionId)
    expect(await new PlanStore(path.join(workspaceRoot, 'tasks', sourceTaskId)).history(sourceTaskId)).toHaveLength(2)
  })
})
