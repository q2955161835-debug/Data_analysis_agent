import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import type { WorkflowEvent, WorkflowPlan } from '../../packages/contracts/src/index.js'
import { createHarnessBridge } from '../../packages/harness-adapter/src/index.js'
import { EventStore, forkWorkflow, PlanStore, project } from '../../packages/workflow-core/src/index.js'
import { createTask } from '../../packages/workspace/src/index.js'
import { createFakeContext } from '../../packages/harness-adapter/tests/fake-context.js'


const workspaceRoot = path.resolve('try', 'workflow-fork-integration')
const sourceTaskId = '20260816-fork-source'
const childTaskId = '20260816-fork-child'
const qualityEvidencePath = 'work/stages/S001-quality/runs/quality-1/profile.json'
const qualityEvidenceContents = '{"complete":true}\n'
const occurredAt = '2026-08-17T15:20:00.000Z'


function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}


function event(
  eventId: string,
  type: WorkflowEvent['type'],
  payload: Record<string, unknown>,
  runId = 'quality-1',
  stageId: string | undefined = undefined,
): WorkflowEvent {
  return {
    schemaVersion: '1.0', eventId, taskId: sourceTaskId, runId, type, occurredAt, payload,
    ...(stageId === undefined ? {} : { stageId }),
  }
}


async function recordCompletedQualityEvidence(
  taskRoot: string,
  evidencePath = qualityEvidencePath,
  contents = qualityEvidenceContents,
): Promise<void> {
  const store = new EventStore(taskRoot)
  const digest = sha256(contents)
  for (const value of [
    event('quality-plan-approved', 'plan.approved', { requestId: 'plan-approval', actor: 'test' }, 'plan-1'),
    event('quality-started', 'stage.started', {}, 'quality-1', 'S001-quality'),
    event('quality-artifact', 'artifact.published', { artifact: {
      path: evidencePath, sha256: digest, bytes: Buffer.byteLength(contents),
      mediaType: 'application/json', createdAt: occurredAt,
    } }, 'quality-1', 'S001-quality'),
    event('quality-complete', 'stage.completed', {}, 'quality-1', 'S001-quality'),
  ]) await store.append(value)
}


beforeEach(async () => {
  await rm(workspaceRoot, { recursive: true, force: true })
  const source = await createTask({ workspaceRoot, date: '20260816', slug: 'fork-source', title: 'Fork source' })
  await writeFile(path.join(source.taskRoot, 'input', 'source.csv'), 'id\n1\n', 'utf8')
  await mkdir(path.join(source.taskRoot, 'work', 'stages', 'S001-quality', 'runs', 'quality-1'), { recursive: true })
  await writeFile(path.join(source.taskRoot, ...qualityEvidencePath.split('/')), qualityEvidenceContents, 'utf8')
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
  await new EventStore(source.taskRoot).append(event('quality-plan', 'plan.proposed', { plan }, 'plan-1'))
})
afterEach(async () => rm(workspaceRoot, { recursive: true, force: true }))


describe('workflow fork integration', () => {
  test('uses Harness boundary fork while keeping child task outputs and approvals isolated', async () => {
    const context = createFakeContext()
    const result = await forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'quality-plan', sessionBoundaryEventId: 'evt-7', childTaskId,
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
    const sourceTaskRoot = path.join(workspaceRoot, 'tasks', sourceTaskId)
    await recordCompletedQualityEvidence(sourceTaskRoot)
    context.sessions.source.events.push({ seq: 8, data: { eventId: 'harness-turn-complete' } })
    const digest = sha256(qualityEvidenceContents)
    const result = await forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'quality-complete', sessionBoundaryEventId: 'harness-turn-complete', childTaskId,
      createSessionId: () => 'child', createEventId: () => 'fork-proposed',
      readonlyEvidence: [{
        path: qualityEvidencePath, sha256: digest, mediaType: 'application/json',
      }],
    })

    expect(result.readonlyEvidence).toEqual([{
      path: 'input/evidence/001.json', sha256: digest, mediaType: 'application/json',
    }])
    expect(context.sessions.forks).toEqual([['source', 8, 'child']])
    const evidence = path.join(result.childTaskRoot, 'input', 'evidence', '001.json')
    await expect(readFile(evidence, 'utf8')).resolves.toBe('{"complete":true}\n')
    expect((await stat(evidence)).mode & 0o222).toBe(0)
    await expect(stat(path.join(result.childTaskRoot, ...qualityEvidencePath.split('/'))))
      .rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(path.join(result.childTaskRoot, 'output', 'candidate', 'v1', 'draft.txt')))
      .rejects.toMatchObject({ code: 'ENOENT' })
    const events = []
    for await (const event of new EventStore(result.childTaskRoot).read(childTaskId)) events.push(event)
    expect(project(events).approvals).toEqual({})
  })

  test('rejects evidence that does not appear before a completed boundary event', async () => {
    const context = createFakeContext()

    await expect(forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'evt-7', sessionBoundaryEventId: '7', childTaskId,
      readonlyEvidence: [{ path: qualityEvidencePath, sha256: sha256(qualityEvidenceContents), mediaType: 'application/json' }],
    })).rejects.toMatchObject({ code: 'FORK_EVIDENCE_BOUNDARY_INVALID' })
  })

  test('rejects a completed evidence reference when its source bytes no longer match the recorded digest', async () => {
    const context = createFakeContext()
    const sourceTaskRoot = path.join(workspaceRoot, 'tasks', sourceTaskId)
    await recordCompletedQualityEvidence(sourceTaskRoot)
    context.sessions.source.events.push({ seq: 8, data: { eventId: 'quality-complete' } })

    await writeFile(path.join(sourceTaskRoot, ...qualityEvidencePath.split('/')), '{"complete":false}\n', 'utf8')
    await expect(forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'quality-complete', sessionBoundaryEventId: '8', childTaskId,
      readonlyEvidence: [{ path: qualityEvidencePath, sha256: sha256(qualityEvidenceContents), mediaType: 'application/json' }],
    })).rejects.toMatchObject({ code: 'FORK_EVIDENCE_DIGEST_MISMATCH' })
  })

  test('rejects a published quality event that points at a parent workflow file rather than its run artifact', async () => {
    const context = createFakeContext()
    const sourceTaskRoot = path.join(workspaceRoot, 'tasks', sourceTaskId)
    const forbiddenPath = 'work/workflow/foreign.json'
    const contents = '{"foreign":true}\n'
    await writeFile(path.join(sourceTaskRoot, ...forbiddenPath.split('/')), contents, 'utf8')
    await recordCompletedQualityEvidence(sourceTaskRoot, forbiddenPath, contents)
    context.sessions.source.events.push({ seq: 8, data: { eventId: 'quality-complete' } })

    await expect(forkWorkflow({
      bridge: createHarnessBridge(context), workspaceRoot, sourceTaskId,
      sourceSessionId: 'source', boundaryEventId: 'quality-complete', sessionBoundaryEventId: '8', childTaskId,
      readonlyEvidence: [{ path: forbiddenPath, sha256: sha256(contents), mediaType: 'application/json' }],
    })).rejects.toMatchObject({ code: 'FORK_EVIDENCE_BOUNDARY_INVALID' })
  })
})
