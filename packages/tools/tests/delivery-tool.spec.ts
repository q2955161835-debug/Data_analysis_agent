import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import type { ArtifactRef, WorkflowEvent, WorkflowPlan } from '@data-analysis-agent/contracts'
import { EventStore, project, type WorkflowState } from '@data-analysis-agent/workflow-core'
import {
  createDeliveryApprovalRequest,
  createDeliveryTool,
  type DeliveryPublishRequest,
} from '../src/delivery-tool.js'


const taskRoot = path.resolve('try', 'tools-delivery-task')
const reportPath = 'output/candidate/v1/report.txt'
const manifestPath = 'output/candidate/v1/manifest.json'
const validationPath = 'output/acceptance/validation.json'


function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}


function state(): WorkflowState {
  return {
    taskId: 'task-1', planVersion: 1,
    stages: { 'stage-delivery': { status: 'running', attempts: 1 } },
    approvals: { 'plan:1': { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' } },
    artifacts: [],
  }
}


let currentState: WorkflowState
let requestValue: DeliveryPublishRequest


async function writeCandidate(validationStatus: 'pass' | 'fail' = 'pass', runManifest = false): Promise<void> {
  const report = 'verified report\n'
  await mkdir(path.join(taskRoot, 'output', 'candidate', 'v1'), { recursive: true })
  await mkdir(path.join(taskRoot, 'output', 'acceptance'), { recursive: true })
  await mkdir(path.join(taskRoot, 'output', 'final'), { recursive: true })
  await writeFile(path.join(taskRoot, reportPath), report, 'utf8')
  const manifest = `${JSON.stringify({
    schemaVersion: '1.0', ...(runManifest ? { runId: 'v1' } : { candidateVersion: 'v1' }),
    [runManifest ? 'artifacts' : 'files']: [{ path: reportPath, sha256: hash(report), bytes: Buffer.byteLength(report), mediaType: 'text/plain' }],
  })}\n`
  await writeFile(path.join(taskRoot, manifestPath), manifest, 'utf8')
  const validation = `${JSON.stringify({
    schemaVersion: '1.0', status: validationStatus, candidateManifestSha256: hash(manifest), checks: [],
  })}\n`
  await writeFile(path.join(taskRoot, validationPath), validation, 'utf8')
  currentState.artifacts = [{
    path: validationPath, sha256: hash(validation), bytes: Buffer.byteLength(validation),
    mediaType: 'application/vnd.da.validation+json', createdAt: '2026-08-16T01:00:00.000Z',
  }]
  const artifacts: ArtifactRef[] = [
    { path: reportPath, sha256: hash(report), mediaType: 'text/plain' },
    { path: manifestPath, sha256: hash(manifest), mediaType: 'application/vnd.da.candidate-manifest+json' },
  ]
  requestValue = {
    taskId: 'task-1', taskRoot, stageId: 'stage-delivery', runId: 'run-1', artifacts,
  }
}


beforeEach(async () => {
  await rm(taskRoot, { recursive: true, force: true })
  await mkdir(path.join(taskRoot, 'work'), { recursive: true })
  currentState = state()
  await writeCandidate()
})
afterEach(async () => rm(taskRoot, { recursive: true, force: true }))


function tool() {
  return createDeliveryTool({
    taskRootFor: () => taskRoot,
    getState: async () => currentState,
    now: () => '2026-08-16T02:00:00.000Z',
  })
}

async function officialFixture(decide: () => Promise<'approved' | 'denied' | 'cancelled'>, failCompletion = false) {
  const store = new EventStore(taskRoot)
  const make = (type: WorkflowEvent['type'], payload: Record<string, unknown>): WorkflowEvent => ({
    schemaVersion: '1.0', eventId: randomUUID(), taskId: 'task-1', runId: 'plan-v1', type,
    occurredAt: '2026-09-08T06:00:00.000Z', payload,
  })
  const plan: WorkflowPlan = {
    schemaVersion: '1.0', taskId: 'task-1', planVersion: 1,
    stages: ['stage-delivery', 'stage-other'].map(id => ({ id, capability: 'delivery', operation: 'delivery.publish', dependsOn: [],
      skills: ['delivery-validation'], inputs: [], outputs: [], risks: ['write'], acceptance: [] })),
  }
  await store.append(make('plan.proposed', { plan }))
  await store.append(make('plan.approved', { requestId: 'plan:1', actor: 'user' }))
  await store.append(make('artifact.published', { artifact: currentState.artifacts[0]! }))
  const getState = async () => {
    const events = []
    for await (const event of store.read('task-1')) events.push(event)
    return project(events)
  }
  const delivery = createDeliveryTool({
    taskRootFor: () => taskRoot, getState, requestApproval: decide,
    appendWorkflowEvents: async events => {
      if (failCompletion && events.some(event => event.type === 'stage.completed')) throw new Error('injected event failure')
      await store.appendBatch(events, { validateProjection: true })
    },
  })
  return { delivery, getState, store }
}


describe('delivery_publish tool', () => {
  test('serializes publications across stages and keeps both versions in the global index', async () => {
    await writeCandidate('pass', true)
    requestValue.runId = 'v1'
    let allow!: (value: 'approved') => void
    let asked!: () => void
    const asking = new Promise<void>(resolve => { asked = resolve })
    let count = 0
    const { delivery, getState } = await officialFixture(async () => {
      if (++count === 1) { asked(); return new Promise<'approved'>(resolve => { allow = resolve }) }
      return 'approved'
    })
    const first = delivery.execute(requestValue, new AbortController().signal)
    await asking
    const secondRequest = { ...requestValue, stageId: 'stage-other' }
    try {
      await expect(delivery.execute(secondRequest, new AbortController().signal))
        .rejects.toMatchObject({ code: 'DELIVERY_PUBLICATION_BUSY' })
    } finally {
      allow('approved')
      await first
    }
    await delivery.execute(secondRequest, new AbortController().signal)
    const index = (await readFile(path.join(taskRoot, 'work/workflow/artifact-index.jsonl'), 'utf8'))
      .trim().split('\n').map(line => JSON.parse(line))
    expect(index.map(entry => entry.version)).toEqual(['v001', 'v002'])
    expect((await getState()).artifacts.filter(artifact => artifact.path.startsWith('output/final/'))).toHaveLength(6)
  })

  test('rejects a workflow directory junction before writing an external index', async () => {
    const external = path.resolve('try/tmp/delivery-external-workflow')
    await mkdir(external, { recursive: true })
    await symlink(external, path.join(taskRoot, 'work/workflow'), process.platform === 'win32' ? 'junction' : 'dir')
    const approval = createDeliveryApprovalRequest(requestValue)
    currentState.approvals[approval.id] = { decision: 'approved', actor: 'user', occurredAt: '2026-09-08T06:00:00Z', requestDigest: approval.requestDigest }
    try {
      await expect(tool().execute(requestValue, new AbortController().signal))
        .rejects.toMatchObject({ code: 'WORKFLOW_STORAGE_REPARSE_ESCAPE' })
      await expect(readFile(path.join(external, 'artifact-index.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(path.join(taskRoot, 'work/workflow'), { recursive: true, force: true })
      await rm(external, { recursive: true, force: true })
    }
  })

  test.each(['denied', 'cancelled'] as const)('keeps denied or cancelled final publication absent (%s)', async decision => {
    const { delivery, getState } = await officialFixture(async () => decision)
    await expect(delivery.execute(requestValue, new AbortController().signal)).rejects.toMatchObject({ code: 'DELIVERY_APPROVAL_DENIED' })
    expect((await getState()).stages['stage-delivery']?.status).toBe('blocked')
    await expect(readFile(path.join(taskRoot, 'output/final/v1/report.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('closes cancellation during approval without recording an approval', async () => {
    const controller = new AbortController()
    const { delivery, getState } = await officialFixture(async () => { controller.abort(); return 'approved' })
    await expect(delivery.execute(requestValue, controller.signal)).rejects.toMatchObject({ code: 'DELIVERY_CANCELLED' })
    const state = await getState()
    expect(state.stages['stage-delivery']?.status).toBe('cancelled')
    expect(state.approvals.delivery).toBeUndefined()
  })

  test('rechecks validation after the user approves and closes a stale publication', async () => {
    const { delivery, getState } = await officialFixture(async () => {
      await writeFile(path.join(taskRoot, validationPath), 'changed validation')
      return 'approved'
    })
    await expect(delivery.execute(requestValue, new AbortController().signal)).rejects.toMatchObject({ code: 'DELIVERY_VALIDATION_STALE' })
    expect((await getState()).stages['stage-delivery']?.status).toBe('failed')
    await expect(readFile(path.join(taskRoot, 'output/final/v1/report.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('rolls back files and emits no artifact publication when completion evidence fails', async () => {
    const { delivery, getState } = await officialFixture(async () => 'approved', true)
    await expect(delivery.execute(requestValue, new AbortController().signal)).rejects.toThrow('injected event failure')
    const state = await getState()
    expect(state.stages['stage-delivery']?.status).toBe('failed')
    expect(state.artifacts.some(artifact => artifact.path.startsWith('output/final/'))).toBe(false)
    await expect(readFile(path.join(taskRoot, 'work/workflow/artifact-index.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(path.join(taskRoot, 'output/final/v1/report.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('uses official approval and records the complete final-publication lifecycle', async () => {
    const plan: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-1', planVersion: 1,
      stages: [{
        id: 'stage-delivery', capability: 'delivery', operation: 'delivery.publish',
        dependsOn: [], skills: ['delivery-validation'], inputs: [], outputs: [], risks: ['write'], acceptance: [],
      }],
    }
    const store = new EventStore(taskRoot)
    const append = (type: WorkflowEvent['type'], payload: Record<string, unknown>, stageId?: string, runId = 'plan-v1') => store.append({
      schemaVersion: '1.0', eventId: randomUUID(), taskId: 'task-1', runId,
      ...(stageId === undefined ? {} : { stageId }), type, occurredAt: '2026-08-16T01:00:00.000Z', payload,
    })
    await append('plan.proposed', { plan })
    await append('plan.approved', { requestId: 'plan:1', actor: 'user' })
    await append('artifact.published', { artifact: currentState.artifacts[0]! })
    const getState = async () => {
      const events = []
      for await (const event of store.read('task-1')) events.push(event)
      return project(events)
    }
    const approvalRequests: Array<{ id: string; summary: string }> = []
    const liveTool = createDeliveryTool({
      taskRootFor: () => taskRoot,
      getState,
      appendWorkflowEvents: events => store.appendBatch(events, { validateProjection: true }),
      requestApproval: async request => { approvalRequests.push(request); return 'approved' },
      now: () => '2026-08-16T02:00:00.000Z',
    })

    const result = await liveTool.execute(requestValue, new AbortController().signal) as { published: unknown[] }

    expect(result.published).toHaveLength(3)
    expect(approvalRequests).toHaveLength(1)
    const events = []
    for await (const event of store.read('task-1')) events.push(event)
    expect(events.map(event => event.type)).toEqual([
      'plan.proposed', 'plan.approved', 'artifact.published',
      'stage.started', 'tool.requested', 'delivery.approved',
      'artifact.published', 'artifact.published', 'artifact.published', 'stage.completed',
    ])
  })

  test('requires an exact delivery approval after a passing validation', async () => {
    await expect(tool().execute(requestValue, new AbortController().signal))
      .rejects.toMatchObject({ code: 'DELIVERY_APPROVAL_REQUIRED' })

    const approval = createDeliveryApprovalRequest(requestValue)
    currentState.approvals[approval.id] = {
      decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:30:00.000Z',
      requestDigest: approval.requestDigest,
    }
    const result = await tool().execute(requestValue, new AbortController().signal) as { published: unknown[] }
    expect(result.published).toHaveLength(3)
    await expect(readFile(path.join(taskRoot, 'output', 'final', 'v1', 'report.txt'), 'utf8'))
      .resolves.toBe('verified report\n')
    await expect(readFile(path.join(taskRoot, reportPath), 'utf8')).resolves.toBe('verified report\n')
  })

  test('blocks a failed or stale validation', async () => {
    await writeCandidate('fail')
    await expect(tool().execute(requestValue, new AbortController().signal))
      .rejects.toMatchObject({ code: 'DELIVERY_VALIDATION_FAILED' })

    await writeCandidate('pass')
    await writeFile(path.join(taskRoot, reportPath), 'changed after validation\n', 'utf8')
    await expect(tool().execute(requestValue, new AbortController().signal))
      .rejects.toMatchObject({ code: 'DELIVERY_ARTIFACT_MISMATCH' })
  })

  test('never reuses an existing final version or runs after cancellation', async () => {
    const approval = createDeliveryApprovalRequest(requestValue)
    currentState.approvals[approval.id] = {
      decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:30:00.000Z',
      requestDigest: approval.requestDigest,
    }
    const controller = new AbortController()
    controller.abort()
    await expect(tool().execute(requestValue, controller.signal))
      .rejects.toMatchObject({ code: 'DELIVERY_CANCELLED' })

    await tool().execute(requestValue, new AbortController().signal)
    await expect(tool().execute(requestValue, new AbortController().signal))
      .rejects.toMatchObject({ code: 'DELIVERY_FINAL_EXISTS' })
  })
})
