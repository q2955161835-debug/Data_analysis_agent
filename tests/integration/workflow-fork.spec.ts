import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import type { WorkflowPlan } from '../../packages/contracts/src/index.js'
import { createHarnessBridge } from '../../packages/harness-adapter/src/index.js'
import { EventStore, forkWorkflow, PlanStore, project } from '../../packages/workflow-core/src/index.js'
import { createTask } from '../../packages/workspace/src/index.js'
import { createFakeContext } from '../../packages/harness-adapter/tests/fake-context.js'


const workspaceRoot = path.resolve('try', 'workflow-fork-integration')
const sourceTaskId = '20260816-fork-source'
const childTaskId = '20260816-fork-child'


beforeEach(async () => {
  await rm(workspaceRoot, { recursive: true, force: true })
  const source = await createTask({ workspaceRoot, date: '20260816', slug: 'fork-source', title: 'Fork source' })
  await writeFile(path.join(source.taskRoot, 'input', 'source.csv'), 'id\n1\n', 'utf8')
  await mkdir(path.join(source.taskRoot, 'work', 'stages', 'S001-quality', 'runs', 'quality-1'), { recursive: true })
  await writeFile(path.join(source.taskRoot, 'work', 'stages', 'S001-quality', 'runs', 'quality-1', 'profile.json'), '{"complete":true}\n', 'utf8')
  await mkdir(path.join(source.taskRoot, 'output', 'candidate', 'v1'), { recursive: true })
  await writeFile(path.join(source.taskRoot, 'output', 'candidate', 'v1', 'draft.txt'), 'private draft', 'utf8')
  const plan: WorkflowPlan = {
    schemaVersion: '1.0', taskId: sourceTaskId, planVersion: 1,
    stages: [{
      id: 'S001-quality', capability: 'quality', operation: 'quality.profile', dependsOn: [], skills: [],
      inputs: [{ path: 'input/source.csv', mediaType: 'text/csv' }],
      outputs: [{ path: 'output/candidate/v1/draft.txt', mediaType: 'text/plain' }],
      risks: ['read'], acceptance: [],
    }],
  }
  await new PlanStore(source.taskRoot).append(plan, 'initial')
})
afterEach(async () => rm(workspaceRoot, { recursive: true, force: true }))


describe('workflow fork integration', () => {
  test('uses Harness boundary fork while keeping child task outputs and approvals isolated', async () => {
    const context = createFakeContext()
    const result = await forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'evt-7', childTaskId,
      createSessionId: () => 'child', createEventId: () => 'fork-proposed',
      now: () => '2026-08-16T03:00:00.000Z',
    })
    expect(context.sessions.forks).toEqual([['source', 7, 'child']])
    await expect(readFile(path.join(result.childTaskRoot, 'input', 'source.csv'), 'utf8')).resolves.toBe('id\n1\n')
    await expect(stat(path.join(result.childTaskRoot, 'output', 'candidate', 'v1', 'draft.txt')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    const events = []
    for await (const event of new EventStore(result.childTaskRoot).read(childTaskId)) events.push(event)
    expect(project(events).approvals).toEqual({})
  })

  test('reuses selected completed-quality evidence as read-only child input without inheriting parent work or output trees', async () => {
    const context = createFakeContext()
    const result = await forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'evt-7', childTaskId,
      createSessionId: () => 'child', createEventId: () => 'fork-proposed',
      readonlyEvidence: [{
        path: 'work/stages/S001-quality/runs/quality-1/profile.json',
        sha256: 'b'.repeat(64), mediaType: 'application/json',
      }],
    })

    expect(result.readonlyEvidence).toEqual([{
      path: 'input/evidence/001.json', sha256: 'b'.repeat(64), mediaType: 'application/json',
    }])
    const evidence = path.join(result.childTaskRoot, 'input', 'evidence', '001.json')
    await expect(readFile(evidence, 'utf8')).resolves.toBe('{"complete":true}\n')
    expect((await stat(evidence)).mode & 0o222).toBe(0)
    await expect(stat(path.join(result.childTaskRoot, 'work', 'stages', 'S001-quality', 'runs', 'quality-1', 'profile.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(path.join(result.childTaskRoot, 'output', 'candidate', 'v1', 'draft.txt')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    const events = []
    for await (const event of new EventStore(result.childTaskRoot).read(childTaskId)) events.push(event)
    expect(project(events).approvals).toEqual({})
  })
})
