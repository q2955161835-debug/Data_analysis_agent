import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { EventStore, PlanStore } from '@data-analysis-agent/workflow-core'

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

    expect(requestApproval).toHaveBeenCalledWith({ id: 'plan:1', summary: 'Approve workflow plan version 1' })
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
