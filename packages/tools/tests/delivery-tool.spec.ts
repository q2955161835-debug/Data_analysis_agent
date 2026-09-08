import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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


async function writeCandidate(validationStatus: 'pass' | 'fail' = 'pass'): Promise<void> {
  const report = 'verified report\n'
  await mkdir(path.join(taskRoot, 'output', 'candidate', 'v1'), { recursive: true })
  await mkdir(path.join(taskRoot, 'output', 'acceptance'), { recursive: true })
  await mkdir(path.join(taskRoot, 'output', 'final'), { recursive: true })
  await writeFile(path.join(taskRoot, reportPath), report, 'utf8')
  const manifest = `${JSON.stringify({
    schemaVersion: '1.0', candidateVersion: 'v1',
    files: [{ path: reportPath, sha256: hash(report), bytes: Buffer.byteLength(report), mediaType: 'text/plain' }],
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


describe('delivery_publish tool', () => {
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
      appendWorkflowEvent: event => store.append(event),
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
