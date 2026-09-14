import { createHash } from 'node:crypto'

import type { WorkflowState } from '@data-analysis-agent/workflow-core'


export type ApprovalGate = 'plan' | 'risky-action' | 'delivery'
export type RiskClass = 'read' | 'network' | 'write' | 'destructive' | 'external_code'


export interface ApprovalDecision {
  requestId: string
  decision: 'approved' | 'denied' | 'cancelled'
  actor: 'user'
  occurredAt: string
}


export interface ApprovalRequestInput {
  gate: ApprovalGate
  taskId: string
  stageId?: string
  runId?: string
  toolName: string
  args: unknown
  summary: string
  risks: RiskClass[]
  affectedPaths: string[]
}


export interface ApprovalRequest extends ApprovalRequestInput {
  id: string
  argsDigest: string
  requestDigest: string
}


function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonical(child)]),
  )
}


function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}


export function approvalArgsDigest(args: unknown): string {
  return digest(args)
}


function fingerprintPayload(request: Omit<ApprovalRequest, 'id' | 'requestDigest'>): object {
  return {
    gate: request.gate,
    taskId: request.taskId,
    stageId: request.stageId ?? null,
    runId: request.runId ?? null,
    toolName: request.toolName,
    argsDigest: request.argsDigest,
    risks: [...new Set(request.risks)].sort(),
    affectedPaths: [...new Set(request.affectedPaths)].sort(),
  }
}


export function createApprovalRequest(input: ApprovalRequestInput): ApprovalRequest {
  const base = {
    ...input,
    risks: [...new Set(input.risks)].sort() as RiskClass[],
    affectedPaths: [...new Set(input.affectedPaths)].sort(),
    argsDigest: approvalArgsDigest(input.args),
  }
  const requestDigest = digest(fingerprintPayload(base))
  return {
    ...base,
    id: `${input.gate}:${requestDigest.slice(0, 24)}`,
    requestDigest,
  }
}


export function fingerprintApprovalRequest(request: ApprovalRequest): string {
  return digest(fingerprintPayload(request))
}


export function authorizeTool(
  request: ApprovalRequest,
  state: WorkflowState,
): 'allow' | 'deny' | 'ask' {
  if (request.argsDigest !== approvalArgsDigest(request.args)
    || request.requestDigest !== fingerprintApprovalRequest(request)) return 'deny'
  if (request.taskId !== state.taskId) return 'deny'
  if (
    request.gate === 'delivery'
    && !state.artifacts.some(artifact => artifact.mediaType === 'application/vnd.da.validation+json')
  ) {
    return 'deny'
  }
  const recorded = state.approvals[request.id]
  if (recorded === undefined) return 'ask'
  if (recorded.decision !== 'approved') return 'deny'
  return recorded.requestDigest === request.requestDigest ? 'allow' : 'deny'
}
