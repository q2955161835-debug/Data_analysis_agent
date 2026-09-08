import { randomUUID } from 'node:crypto'
import path from 'node:path'

import {
  parseWorkflowPlan,
  workflowPlanSchema,
  type WorkflowEvent,
  type WorkflowPlan,
} from '@data-analysis-agent/contracts'
import type { ProjectToolDefinition } from '@data-analysis-agent/harness-adapter'
import { EventStore, PlanStore } from '@data-analysis-agent/workflow-core'


export interface WorkflowPlanRequest {
  taskId: string
  taskRoot: string
  plan: WorkflowPlan
  reason: string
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
  return path.resolve(left).replaceAll('/', '\\').toLowerCase()
    === path.resolve(right).replaceAll('/', '\\').toLowerCase()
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
  return {
    taskId: source.taskId,
    taskRoot: source.taskRoot,
    plan: parseWorkflowPlan(source.plan),
    reason: source.reason.trim(),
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
    description: 'Validate and propose a versioned workflow plan, then wait for official Harness user approval.',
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
      await plans.append(request.plan, request.reason)
      const events = new EventStore(trustedRoot)
      await events.append(event(
        request,
        history.length === 0 ? 'plan.proposed' : 'plan.revised',
        { plan: request.plan },
        now,
        eventId,
      ))
      if (signal.aborted) throw new Error('WORKFLOW_PLAN_CANCELLED')
      const requestId = `plan:${request.plan.planVersion}`
      const decision = await options.requestApproval({
        id: requestId,
        summary: `Approve workflow plan version ${request.plan.planVersion}`,
      })
      if (decision === 'approved') {
        await events.append(event(request, 'plan.approved', { requestId, actor: 'harness-user' }, now, eventId))
      }
      return { planVersion: request.plan.planVersion, decision }
    },
  }
}
