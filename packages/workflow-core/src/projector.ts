import {
  parseWorkflowEvent,
  parseWorkflowPlan,
  assertRelativeArtifactPath,
  type ArtifactRecord,
  type WorkerIssue,
  type WorkflowEvent,
  type WorkflowPlan,
} from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'
import type { WorkflowApprovalState, WorkflowStageState, WorkflowState } from './state.js'


type UnknownRecord = Record<string, unknown>


function record(value: unknown): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    workflowError('EVENT_PAYLOAD_INVALID', 'workflow event payload must be an object')
  }
  return value as UnknownRecord
}


function requiredString(payload: UnknownRecord, key: string): string {
  const value = payload[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    workflowError('EVENT_PAYLOAD_INVALID', `workflow event payload requires ${key}`)
  }
  return value
}


function requireStage(state: WorkflowState, event: WorkflowEvent): WorkflowStageState {
  if (event.stageId === undefined) {
    workflowError('EVENT_STAGE_ID_REQUIRED', 'stage event requires stageId', { eventId: event.eventId })
  }
  const stage = state.stages[event.stageId]
  if (stage === undefined) {
    workflowError('EVENT_STAGE_UNKNOWN', 'event references a stage outside the current plan', {
      eventId: event.eventId,
      stageId: event.stageId,
    })
  }
  return stage
}


function assertStatus(
  event: WorkflowEvent,
  stage: WorkflowStageState,
  allowed: readonly WorkflowStageState['status'][],
): void {
  if (!allowed.includes(stage.status)) {
    workflowError('WORKFLOW_STATE_TRANSITION_INVALID', 'event is not valid from the current stage status', {
      eventId: event.eventId,
      stageId: event.stageId,
      eventType: event.type,
      status: stage.status,
    })
  }
}


function stagesFromPlan(plan: WorkflowPlan): Record<string, WorkflowStageState> {
  return Object.fromEntries(plan.stages.map(stage => [stage.id, { status: 'pending', attempts: 0 }]))
}


function approval(event: WorkflowEvent, decision: 'approved' | 'denied'): [string, WorkflowApprovalState] {
  const payload = record(event.payload)
  const requestDigest = payload.requestDigest
  if (requestDigest !== undefined && (typeof requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(requestDigest))) {
    workflowError('EVENT_PAYLOAD_INVALID', 'approval requestDigest must be a lowercase SHA-256 digest')
  }
  return [
    requiredString(payload, 'requestId'),
    {
      decision,
      actor: requiredString(payload, 'actor'),
      occurredAt: event.occurredAt,
      ...(requestDigest === undefined ? {} : { requestDigest: requestDigest as string }),
    },
  ]
}


function workerIssue(value: unknown): WorkerIssue {
  const payload = record(value)
  if (
    typeof payload.code !== 'string'
    || typeof payload.message !== 'string'
    || typeof payload.retryable !== 'boolean'
  ) {
    workflowError('EVENT_PAYLOAD_INVALID', 'stage failure requires a stable WorkerIssue')
  }
  return {
    code: payload.code,
    message: payload.message,
    retryable: payload.retryable,
    ...(typeof payload.details === 'object' && payload.details !== null && !Array.isArray(payload.details)
      ? { details: payload.details as Record<string, unknown> }
      : {}),
  }
}


function artifactRecord(value: unknown): ArtifactRecord {
  const payload = record(value)
  if (
    typeof payload.path !== 'string'
    || typeof payload.sha256 !== 'string'
    || !/^[a-f0-9]{64}$/u.test(payload.sha256)
    || !Number.isSafeInteger(payload.bytes)
    || (payload.bytes as number) < 0
    || typeof payload.createdAt !== 'string'
  ) {
    workflowError('EVENT_PAYLOAD_INVALID', 'artifact.published requires a valid ArtifactRecord')
  }
  assertRelativeArtifactPath(payload.path)
  return {
    path: payload.path,
    sha256: payload.sha256,
    bytes: payload.bytes as number,
    createdAt: payload.createdAt,
    ...(typeof payload.mediaType === 'string' ? { mediaType: payload.mediaType } : {}),
  }
}


export function project(eventValues: Iterable<WorkflowEvent>): WorkflowState {
  let state: WorkflowState | undefined
  const eventIds = new Set<string>()

  for (const eventValue of eventValues) {
    const event = parseWorkflowEvent(eventValue)
    if (eventIds.has(event.eventId)) {
      workflowError('EVENT_ID_DUPLICATE', 'event ids must be unique during replay', { eventId: event.eventId })
    }
    eventIds.add(event.eventId)

    if (state === undefined) {
      if (event.type !== 'plan.proposed') {
        workflowError('WORKFLOW_INITIAL_EVENT_INVALID', 'the first workflow event must be plan.proposed')
      }
      const initialPlan = parseWorkflowPlan(record(event.payload).plan)
      validatePlan(initialPlan)
      if (initialPlan.taskId !== event.taskId) {
        workflowError('EVENT_TASK_ID_MISMATCH', 'proposed plan task id does not match event task id')
      }
      state = {
        taskId: event.taskId,
        planVersion: initialPlan.planVersion,
        stages: stagesFromPlan(initialPlan),
        approvals: {},
        artifacts: [],
        lastEventId: event.eventId,
      }
      continue
    }

    if (event.taskId !== state.taskId) {
      workflowError('EVENT_TASK_ID_MISMATCH', 'event task id changed during replay', {
        expected: state.taskId,
        actual: event.taskId,
      })
    }

    switch (event.type) {
      case 'plan.proposed':
        workflowError('WORKFLOW_STATE_TRANSITION_INVALID', 'a workflow cannot propose a second initial plan')
        break
      case 'plan.approved': {
        const [requestId, decision] = approval(event, 'approved')
        state.approvals[requestId] = decision
        state.approvals[`plan:${state.planVersion}`] = decision
        break
      }
      case 'plan.revised': {
        const revised = parseWorkflowPlan(record(event.payload).plan)
        validatePlan(revised)
        if (revised.taskId !== state.taskId || revised.planVersion !== state.planVersion + 1) {
          workflowError('WORKFLOW_PLAN_REVISION_INVALID', 'revised plan must advance one version for the same task')
        }
        for (const stageId of Object.keys(state.stages)) {
          if (!revised.stages.some(stage => stage.id === stageId)) {
            workflowError('WORKFLOW_PLAN_REVISION_INVALID', 'revised plan cannot remove an existing stage', { stageId })
          }
        }
        for (const stage of revised.stages) {
          state.stages[stage.id] ??= { status: 'pending', attempts: 0 }
        }
        const retryStageIds = record(event.payload).retryStageIds
        if (retryStageIds !== undefined) {
          if (!Array.isArray(retryStageIds) || !retryStageIds.every(value => typeof value === 'string')) {
            workflowError('EVENT_PAYLOAD_INVALID', 'plan.revised retryStageIds must be a string array')
          }
          for (const stageId of retryStageIds) {
            const stage = state.stages[stageId]
            if (stage === undefined) workflowError('EVENT_STAGE_UNKNOWN', 'replan retry references an unknown stage')
            assertStatus(event, stage, ['failed', 'blocked'])
            state.stages[stageId] = { status: 'pending', attempts: stage.attempts }
          }
        }
        state.planVersion = revised.planVersion
        break
      }
      case 'stage.started': {
        if (state.approvals[`plan:${state.planVersion}`]?.decision !== 'approved') {
          workflowError('WORKFLOW_PLAN_APPROVAL_REQUIRED', 'stage cannot start before the current plan is approved')
        }
        const stage = requireStage(state, event)
        assertStatus(event, stage, ['pending'])
        state.stages[event.stageId!] = { status: 'running', attempts: stage.attempts + 1 }
        break
      }
      case 'stage.completed': {
        const stage = requireStage(state, event)
        assertStatus(event, stage, ['running'])
        state.stages[event.stageId!] = { status: 'completed', attempts: stage.attempts }
        break
      }
      case 'stage.failed': {
        const stage = requireStage(state, event)
        assertStatus(event, stage, ['running'])
        state.stages[event.stageId!] = {
          status: 'failed',
          attempts: stage.attempts,
          lastError: workerIssue(record(event.payload).error),
        }
        break
      }
      case 'stage.blocked': {
        const stage = requireStage(state, event)
        assertStatus(event, stage, ['pending', 'running', 'awaiting_approval'])
        const error = record(event.payload).error
        state.stages[event.stageId!] = {
          status: 'blocked',
          attempts: stage.attempts,
          ...(error === undefined ? {} : { lastError: workerIssue(error) }),
        }
        break
      }
      case 'stage.retry-requested': {
        const stage = requireStage(state, event)
        assertStatus(event, stage, ['failed', 'blocked'])
        requiredString(record(event.payload), 'reason')
        state.stages[event.stageId!] = { status: 'pending', attempts: stage.attempts }
        break
      }
      case 'tool.requested': {
        const stage = requireStage(state, event)
        assertStatus(event, stage, ['running'])
        requiredString(record(event.payload), 'requestId')
        state.stages[event.stageId!] = { ...stage, status: 'awaiting_approval' }
        break
      }
      case 'tool.approved': {
        const [requestId, decision] = approval(event, 'approved')
        state.approvals[requestId] = decision
        if (event.stageId !== undefined) {
          const stage = requireStage(state, event)
          assertStatus(event, stage, ['awaiting_approval'])
          state.stages[event.stageId] = { ...stage, status: 'running' }
        }
        break
      }
      case 'tool.denied': {
        const [requestId, decision] = approval(event, 'denied')
        state.approvals[requestId] = decision
        if (event.stageId !== undefined) {
          const stage = requireStage(state, event)
          assertStatus(event, stage, ['awaiting_approval'])
          state.stages[event.stageId] = { ...stage, status: 'blocked' }
        }
        break
      }
      case 'artifact.published':
        state.artifacts.push(artifactRecord(record(event.payload).artifact))
        break
      case 'delivery.approved': {
        const [requestId, decision] = approval(event, 'approved')
        state.approvals[requestId] = decision
        state.approvals.delivery = decision
        break
      }
    }
    state.lastEventId = event.eventId
  }

  if (state === undefined) workflowError('WORKFLOW_EVENT_LOG_EMPTY', 'cannot project an empty event log')
  return state
}
