import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import type { ArtifactRef } from '@data-analysis-agent/contracts'
import type { WorkflowState } from '@data-analysis-agent/workflow-core'
import { createDeliveryApprovalRequest, createDeliveryTool, type DeliveryPublishRequest } from '../../packages/tools/src/delivery-tool.js'

const taskRoot = path.resolve('try', 'delivery-publish-integration')
const reportPath = 'output/candidate/run-1/report.txt'
const manifestPath = 'output/candidate/run-1/manifest.json'
const validationPath = 'output/acceptance/validation.json'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
let request: DeliveryPublishRequest
let state: WorkflowState

async function prepare(): Promise<void> {
  const report = 'validated candidate\n'
  await mkdir(path.join(taskRoot, 'work'), { recursive: true })
  await mkdir(path.join(taskRoot, 'output', 'candidate', 'run-1'), { recursive: true })
  await mkdir(path.join(taskRoot, 'output', 'acceptance'), { recursive: true })
  await writeFile(path.join(taskRoot, reportPath), report)
  const manifest = `${JSON.stringify({ schemaVersion: '1.0', runId: 'run-1', artifacts: [{ path: reportPath, mediaType: 'text/plain', sha256: hash(report), bytes: Buffer.byteLength(report), sourceArtifacts: [], generatorVersion: '0.1.0' }] })}\n`
  await writeFile(path.join(taskRoot, manifestPath), manifest)
  const validation = `${JSON.stringify({ schemaVersion: '1.0', status: 'passed', candidateManifestSha256: hash(manifest), checks: [], planVersion: 1, validatorVersion: '0.1.0', validatedAt: '2026-08-16T00:00:00Z' })}\n`
  await writeFile(path.join(taskRoot, validationPath), validation)
  const artifacts: ArtifactRef[] = [{ path: reportPath, sha256: hash(report), mediaType: 'text/plain' }, { path: manifestPath, sha256: hash(manifest), mediaType: 'application/vnd.da.candidate-manifest+json' }]
  request = { taskId: 'task-1', taskRoot, stageId: 'stage-publish', runId: 'run-1', artifacts }
  state = { taskId: 'task-1', planVersion: 1, stages: { 'stage-publish': { status: 'running', attempts: 1 } }, approvals: { 'plan:1': { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T00:00:00Z' } }, artifacts: [{ path: validationPath, sha256: hash(validation), bytes: Buffer.byteLength(validation), mediaType: 'application/vnd.da.validation+json', createdAt: '2026-08-16T00:00:00Z' }] }
}

function tool() { return createDeliveryTool({ taskRootFor: () => taskRoot, getState: async () => state, now: () => '2026-08-16T01:00:00Z' }) }

beforeEach(async () => { await rm(taskRoot, { recursive: true, force: true }); await prepare() })
afterEach(async () => rm(taskRoot, { recursive: true, force: true }))

test('publishes only a current M3 validated candidate to vNNN and appends the workflow index', async () => {
  const approval = createDeliveryApprovalRequest(request)
  state.approvals[approval.id] = { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00Z', requestDigest: approval.requestDigest }

  await tool().execute(request, new AbortController().signal)

  await expect(readFile(path.join(taskRoot, 'output', 'final', 'v001', 'report.txt'), 'utf8')).resolves.toBe('validated candidate\n')
  await expect(readFile(path.join(taskRoot, 'work', 'workflow', 'artifact-index.jsonl'), 'utf8')).resolves.toContain('"runId":"run-1"')
})

test('rejects stale M3 validation and cannot replay approval for changed manifest arguments', async () => {
  const approval = createDeliveryApprovalRequest(request)
  state.approvals[approval.id] = { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00Z', requestDigest: approval.requestDigest }
  await writeFile(path.join(taskRoot, manifestPath), '{"changed":true}\n')
  request = { ...request, artifacts: request.artifacts.map(item => item.path === manifestPath ? { ...item, sha256: hash('{"changed":true}\n') } : item) }

  await expect(tool().execute(request, new AbortController().signal)).rejects.toMatchObject({ code: 'DELIVERY_VALIDATION_STALE' })
  await expect(readFile(path.join(taskRoot, 'work', 'workflow', 'artifact-index.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('requires a new exact approval when a current validation covers changed M3 manifest arguments', async () => {
  const oldApproval = createDeliveryApprovalRequest(request)
  state.approvals[oldApproval.id] = { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00Z', requestDigest: oldApproval.requestDigest }
  const report = await readFile(path.join(taskRoot, reportPath), 'utf8')
  const changedManifest = `${JSON.stringify({ schemaVersion: '1.0', runId: 'run-1', title: 'changed', artifacts: [{ path: reportPath, mediaType: 'text/plain', sha256: hash(report), bytes: Buffer.byteLength(report), sourceArtifacts: [], generatorVersion: '0.1.0' }] })}\n`
  const changedValidation = `${JSON.stringify({ schemaVersion: '1.0', status: 'passed', candidateManifestSha256: hash(changedManifest), checks: [], planVersion: 1, validatorVersion: '0.1.0', validatedAt: '2026-08-16T00:00:00Z' })}\n`
  await writeFile(path.join(taskRoot, manifestPath), changedManifest)
  await writeFile(path.join(taskRoot, validationPath), changedValidation)
  state.artifacts[0] = { path: validationPath, sha256: hash(changedValidation), bytes: Buffer.byteLength(changedValidation), mediaType: 'application/vnd.da.validation+json', createdAt: '2026-08-16T00:00:00Z' }
  request = { ...request, artifacts: request.artifacts.map(item => item.path === manifestPath ? { ...item, sha256: hash(changedManifest) } : item) }

  await expect(tool().execute(request, new AbortController().signal)).rejects.toMatchObject({ code: 'DELIVERY_APPROVAL_REQUIRED' })
  await expect(readFile(path.join(taskRoot, 'output', 'final', 'v001', 'report.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})
