import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { EventStore, PlanStore, project } from '@data-analysis-agent/workflow-core'

import { createWorkflowPlanTool } from '../src/workflow-plan-tool.js'


const roots: string[] = []


afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})


async function fixture() {
  const taskRoot = await mkdtemp(path.join(os.tmpdir(), 'da-workflow-plan-tool-'))
  roots.push(taskRoot)
  await mkdir(path.join(taskRoot, 'work'))
  return { taskId: '20260817-live-web', taskRoot }
}


function plan(taskId: string) {
  return {
    schemaVersion: '1.0' as const,
    taskId,
    planVersion: 1,
    stages: [{
      id: 'S001-quality', capability: 'quality', operation: 'quality.profile',
      dependsOn: [], skills: ['data-quality-provenance'],
      inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }], outputs: [],
      risks: ['read' as const, 'write' as const], acceptance: [],
    }],
  }
}


describe('workflow_plan tool', () => {
  test('cancels promptly even if the approval service never responds', async () => {
    const task = await fixture()
    const controller = new AbortController()
    const tool = createWorkflowPlanTool({
      taskRootFor: () => task.taskRoot,
      requestApproval: async () => { controller.abort(); return new Promise(() => {}) },
    })
    await expect(tool.execute({ ...task, plan: plan(task.taskId), reason: 'Initial plan' }, controller.signal))
      .rejects.toThrow('WORKFLOW_PLAN_CANCELLED')
  })

  test('rejects a foreign task root without persisting a plan', async () => {
    const task = await fixture()
    const requestApproval = vi.fn(async () => 'approved' as const)
    const tool = createWorkflowPlanTool({ taskRootFor: () => task.taskRoot, requestApproval })
    await expect(tool.execute({ ...task, taskRoot: path.join(task.taskRoot, 'foreign'), plan: plan(task.taskId), reason: 'Initial plan' }, new AbortController().signal))
      .rejects.toThrow('WORKFLOW_PLAN_TASK_BOUNDARY_INVALID')
    expect(requestApproval).not.toHaveBeenCalled()
    expect(await new PlanStore(task.taskRoot).history(task.taskId)).toEqual([])
  })

  test('does not approve after cancellation while waiting for the user', async () => {
    const task = await fixture()
    const controller = new AbortController()
    const tool = createWorkflowPlanTool({
      taskRootFor: () => task.taskRoot,
      requestApproval: async () => { controller.abort(); return 'approved' },
    })
    await expect(tool.execute({ ...task, plan: plan(task.taskId), reason: 'Initial plan' }, controller.signal))
      .rejects.toThrow('WORKFLOW_PLAN_CANCELLED')
    const events = []
    for await (const event of new EventStore(task.taskRoot).read(task.taskId)) events.push(event)
    expect(project(events).approvals).toEqual({})
  })

  test('rejects history removal before writing either store', async () => {
    const task = await fixture()
    const tool = createWorkflowPlanTool({ taskRootFor: () => task.taskRoot, requestApproval: async () => 'approved' })
    const original = plan(task.taskId)
    await tool.execute({ ...task, plan: original, reason: 'Initial plan' }, new AbortController().signal)
    const revision = { ...original, planVersion: 2, stages: [{ ...original.stages[0]!, id: 'replacement' }] }
    await expect(tool.execute({ ...task, plan: revision, reason: 'Unsafe revision' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'REPLAN_HISTORY_REMOVED' })
    expect(await new PlanStore(task.taskRoot).history(task.taskId)).toHaveLength(1)
    const events = []
    for await (const event of new EventStore(task.taskRoot).read(task.taskId)) events.push(event)
    expect(project(events).planVersion).toBe(1)
  })

  test('an older approval cannot approve a revision proposed while it was waiting', async () => {
    const task = await fixture()
    let tool: ReturnType<typeof createWorkflowPlanTool>
    let calls = 0
    tool = createWorkflowPlanTool({
      taskRootFor: () => task.taskRoot,
      requestApproval: async () => {
        if (++calls === 1) {
          await tool.execute({ ...task, plan: { ...plan(task.taskId), planVersion: 2 }, reason: 'Revision' }, new AbortController().signal)
          return 'approved'
        }
        return 'denied'
      },
    })
    await expect(tool.execute({ ...task, plan: plan(task.taskId), reason: 'Initial plan' }, new AbortController().signal))
      .rejects.toThrow('WORKFLOW_PLAN_APPROVAL_STALE')
    const events = []
    for await (const event of new EventStore(task.taskRoot).read(task.taskId)) events.push(event)
    expect(project(events).approvals).toEqual({})
  })
  test('persists a validated plan and records official approval before returning approved', async () => {
    const task = await fixture()
    const requestApproval = vi.fn(async () => 'approved' as const)
    const tool = createWorkflowPlanTool({
      taskRootFor: () => task.taskRoot,
      requestApproval,
      now: () => '2026-08-17T12:00:00.000Z',
      eventId: (() => { let index = 0; return () => `event-${++index}` })(),
    })

    await expect(tool.execute({
      taskId: task.taskId, taskRoot: task.taskRoot, plan: plan(task.taskId), reason: 'Recovered archived requirements',
    }, new AbortController().signal)).resolves.toEqual({ planVersion: 1, decision: 'approved' })

    expect(requestApproval).toHaveBeenCalledWith({ id: 'plan:1', summary: expect.stringContaining('S001-quality: quality.profile') })
    await expect(new PlanStore(task.taskRoot).latest(task.taskId)).resolves.toEqual(plan(task.taskId))
    const events = []
    for await (const event of new EventStore(task.taskRoot).read(task.taskId)) events.push(event)
    expect(events.map(event => event.type)).toEqual(['plan.proposed', 'plan.approved'])
  })

  test('does not record plan approval when the official approval service denies it', async () => {
    const task = await fixture()
    const tool = createWorkflowPlanTool({
      taskRootFor: () => task.taskRoot,
      requestApproval: async () => 'denied',
      now: () => '2026-08-17T12:00:00.000Z',
      eventId: (() => { let index = 0; return () => `event-${++index}` })(),
    })

    await expect(tool.execute({
      taskId: task.taskId, taskRoot: task.taskRoot, plan: plan(task.taskId), reason: 'Initial proposal',
    }, new AbortController().signal)).resolves.toEqual({ planVersion: 1, decision: 'denied' })

    const events = []
    for await (const event of new EventStore(task.taskRoot).read(task.taskId)) events.push(event)
    expect(events.map(event => event.type)).toEqual(['plan.proposed'])
  })
})
