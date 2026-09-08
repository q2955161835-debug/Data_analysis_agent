import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'

import {
  parseWorkflowPlan,
  workflowPlanSchema,
  type WorkflowEvent,
  type WorkflowPlan,
} from '@data-analysis-agent/contracts'
import type { ProjectToolDefinition } from '@data-analysis-agent/harness-adapter'
import { assertReplanSafety, EventStore, PlanStore, project } from '@data-analysis-agent/workflow-core'
import { waitForApproval } from './approval-wait.js'


export interface WorkflowPlanRequest {
  taskId: string
  taskRoot: string
  plan: WorkflowPlan
  reason: string
  retryStageIds?: string[]
}


export interface WorkflowPlanToolOptions {
  taskRootFor(taskId: string): string
  requestApproval(request: { id: string; summary: string }): Promise<'approved' | 'denied' | 'cancelled'>
  now?(): string
  eventId?(): string
}


const inputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['taskId', 'taskRoot', 'plan', 'reason'],
  properties: {
    taskId: { type: 'string', minLength: 1 },
    taskRoot: { type: 'string', minLength: 1 },
    plan: workflowPlanSchema,
    reason: { type: 'string', minLength: 1, maxLength: 512 },
    retryStageIds: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } },
  },
} as const


const outputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['planVersion', 'decision'],
  properties: {
    planVersion: { type: 'integer', minimum: 1 },
    decision: { type: 'string', enum: ['approved', 'denied', 'cancelled'] },
  },
} as const


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


function equivalentPath(left: string, right: string): boolean {
  return path.relative(path.resolve(left), path.resolve(right)) === ''
}


function parseRequest(value: unknown): WorkflowPlanRequest {
  const source = record(value)
  if (source === undefined
    || typeof source.taskId !== 'string'
    || typeof source.taskRoot !== 'string'
    || typeof source.reason !== 'string'
    || source.reason.trim().length === 0
    || source.reason.length > 512) {
    throw new Error('WORKFLOW_PLAN_REQUEST_INVALID')
  }
  const retryStageIds = source.retryStageIds
  if (retryStageIds !== undefined && (!Array.isArray(retryStageIds)
    || !retryStageIds.every(id => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(id))
    || new Set(retryStageIds).size !== retryStageIds.length)) {
    throw new Error('WORKFLOW_PLAN_RETRY_INVALID')
  }
  return {
    taskId: source.taskId,
    taskRoot: source.taskRoot,
    plan: parseWorkflowPlan(source.plan),
    reason: source.reason.trim(),
    ...(retryStageIds === undefined ? {} : { retryStageIds: [...retryStageIds].sort() as string[] }),
  }
}


function event(
  request: WorkflowPlanRequest,
  type: WorkflowEvent['type'],
  payload: Record<string, unknown>,
  now: () => string,
  eventId: () => string,
): WorkflowEvent {
  return {
    schemaVersion: '1.0',
    eventId: eventId(),
    taskId: request.taskId,
    runId: `plan-v${request.plan.planVersion}`,
    type,
    occurredAt: now(),
    payload,
  }
}


export function createWorkflowPlanTool(options: WorkflowPlanToolOptions): ProjectToolDefinition {
  const now = options.now ?? (() => new Date().toISOString())
  const eventId = options.eventId ?? randomUUID
  return {
    name: 'workflow_plan',
    description: 'Propose a versioned workflow plan and wait for official approval. To retry failed, blocked or cancelled stages, advance the plan version and explicitly name retryStageIds; use a new runId after approval.',
    inputSchema,
    outputSchema,
    async execute(value, signal) {
      if (signal.aborted) throw new Error('WORKFLOW_PLAN_CANCELLED')
      const request = parseRequest(value)
      const trustedRoot = options.taskRootFor(request.taskId)
      if (!equivalentPath(request.taskRoot, trustedRoot) || request.plan.taskId !== request.taskId) {
        throw new Error('WORKFLOW_PLAN_TASK_BOUNDARY_INVALID')
      }
      const plans = new PlanStore(trustedRoot)
      const history = await plans.history(request.taskId)
      const events = new EventStore(trustedRoot)
      const priorEvents = []
      for await (const item of events.read(request.taskId)) priorEvents.push(item)
      const previous = history.at(-1)
      if (previous === undefined && (request.retryStageIds?.length ?? 0) > 0) {
        throw new Error('WORKFLOW_PLAN_RETRY_INVALID')
      }
      if (previous !== undefined) {
        const state = project(priorEvents)
        if (state.planVersion !== previous.planVersion) throw new Error('WORKFLOW_PLAN_STATE_MISMATCH')
        if (Object.values(state.stages).some(stage => ['running', 'awaiting_approval'].includes(stage.status))) {
          throw new Error('WORKFLOW_PLAN_STAGE_ACTIVE')
        }
        if (request.retryStageIds?.some(id => !['failed', 'blocked', 'cancelled'].includes(state.stages[id]?.status ?? ''))) {
          throw new Error('WORKFLOW_PLAN_RETRY_INVALID')
        }
        assertReplanSafety(previous, request.plan, Object.entries(state.stages)
          .filter(([, stage]) => stage.status === 'completed').map(([id]) => id))
      }
      const proposal = event(
        request,
        history.length === 0 ? 'plan.proposed' : 'plan.revised',
        { plan: request.plan, ...(request.retryStageIds === undefined ? {} : { retryStageIds: request.retryStageIds }) },
        now,
        eventId,
      )
      project([...priorEvents, proposal])
      await plans.append(request.plan, request.reason, () => events.appendBatch([proposal], { validateProjection: true }))
      if (signal.aborted) throw new Error('WORKFLOW_PLAN_CANCELLED')
      const requestId = `plan:${request.plan.planVersion}`
      const decision = await waitForApproval(() => options.requestApproval({
        id: requestId,
        summary: `Approve workflow plan version ${request.plan.planVersion}; task=${request.taskId}; `
          + `planDigest=${createHash('sha256').update(JSON.stringify(request.plan)).digest('hex')}\n`
          + ((request.retryStageIds?.length ?? 0) === 0 ? '' : `Retry stages=${request.retryStageIds!.join(', ')}; previous runs and artifacts remain; each retry needs a new runId.\n`
            + `requestDigest=${createHash('sha256').update(JSON.stringify(proposal.payload)).digest('hex')}\n`)
          + request.plan.stages.map(stage => `${stage.id}: ${stage.operation}; risks=${stage.risks.join(', ')}; `
            + `inputs=${stage.inputs.map(input => input.path).join(', ')}; outputs=${stage.outputs.map(output => output.path).join(', ')}`).join('\n'),
      }), signal, () => new Error('WORKFLOW_PLAN_CANCELLED'))
      if (signal.aborted) throw new Error('WORKFLOW_PLAN_CANCELLED')
      if (decision === 'approved') {
        if ((await plans.latest(request.taskId))?.planVersion !== request.plan.planVersion) {
          throw new Error('WORKFLOW_PLAN_APPROVAL_STALE')
        }
        await events.appendBatch([event(request, 'plan.approved', {
          requestId, planVersion: request.plan.planVersion, actor: 'harness-user',
        }, now, eventId)], { validateProjection: true })
      }
      return { planVersion: request.plan.planVersion, decision }
    },
  }
}
