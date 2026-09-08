import { describe, expect, test } from 'vitest'

import type { WorkflowState } from '@data-analysis-agent/workflow-core'
import {
  authorizeTool,
  createApprovalRequest,
  fingerprintApprovalRequest,
} from '../src/approval.js'


function state(): WorkflowState {
  return {
    taskId: 'task-1',
    planVersion: 2,
    stages: { 'stage-1': { status: 'running', attempts: 1 } },
    approvals: {
      'plan:2': { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' },
    },
    artifacts: [],
  }
}


describe('approval gates', () => {
  test.each([
    { taskId: 'task-2' }, { stageId: 'stage-2' }, { runId: 'run-2' },
    { toolName: 'shell' }, { args: { changed: true } }, { risks: ['destructive'] },
  ])('rejects mutation of an already approved request %#', mutation => {
    const request = createApprovalRequest({ gate: 'risky-action', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1',
      toolName: 'worker_run', args: {}, summary: 'Run', risks: ['write'], affectedPaths: [] })
    const current = state()
    current.approvals[request.id] = { decision: 'approved', actor: 'user', occurredAt: '2026-09-08T15:00:00.000Z',
      requestDigest: request.requestDigest }
    expect(authorizeTool(request, current)).toBe('allow')
    Object.assign(request, mutation)
    expect(authorizeTool(request, current)).toBe('deny')
  })
  test('binds risky approvals to task, stage, run, tool, args, paths, and risks', () => {
    const first = createApprovalRequest({
      gate: 'risky-action', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1',
      toolName: 'worker_run', args: { outputDir: 'work/run-1' },
      summary: 'Run worker', risks: ['write', 'external_code'], affectedPaths: ['work/run-1'],
    })
    const changedRun = createApprovalRequest({
      gate: 'risky-action', taskId: 'task-1', stageId: 'stage-1', runId: 'run-2',
      toolName: 'worker_run', args: { outputDir: 'work/run-1' },
      summary: 'Run worker', risks: ['write', 'external_code'], affectedPaths: ['work/run-1'],
    })
    const changedOutput = createApprovalRequest({
      gate: 'risky-action', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1',
      toolName: 'worker_run', args: { outputDir: 'work/run-2' },
      summary: 'Run worker', risks: ['write', 'external_code'], affectedPaths: ['work/run-2'],
    })

    expect(new Set([first.id, changedRun.id, changedOutput.id]).size).toBe(3)
    expect(first.requestDigest).toBe(fingerprintApprovalRequest(first))
  })

  test('allows only an exact recorded decision and denies replay with a mismatched digest', () => {
    const request = createApprovalRequest({
      gate: 'risky-action', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1',
      toolName: 'worker_run', args: {}, summary: 'Run', risks: ['write'], affectedPaths: [],
    })
    const current = state()
    expect(authorizeTool(request, current)).toBe('ask')
    current.approvals[request.id] = {
      decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:01:00.000Z',
      requestDigest: request.requestDigest,
    }
    expect(authorizeTool(request, current)).toBe('allow')
    current.approvals[request.id] = {
      ...current.approvals[request.id]!, requestDigest: '0'.repeat(64),
    }
    expect(authorizeTool(request, current)).toBe('deny')
  })

  test('keeps plan and delivery approvals independent', () => {
    const current = state()
    const delivery = createApprovalRequest({
      gate: 'delivery', taskId: 'task-1', stageId: 'stage-1', runId: 'run-1',
      toolName: 'delivery_publish', args: {}, summary: 'Publish', risks: ['write'], affectedPaths: ['output/final'],
    })

    expect(authorizeTool(delivery, current)).toBe('deny')
    current.artifacts.push({
      path: 'output/acceptance/validation.json', sha256: 'a'.repeat(64), bytes: 1,
      createdAt: '2026-08-16T01:00:00.000Z', mediaType: 'application/vnd.da.validation+json',
    })
    expect(authorizeTool(delivery, current)).toBe('ask')
  })
})
