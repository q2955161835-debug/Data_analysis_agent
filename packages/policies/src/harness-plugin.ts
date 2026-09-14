import type {
  HarnessBridge,
  ProjectMonotonicToolDecision,
  ProjectToolCall,
  ProjectToolDecision,
} from '@data-analysis-agent/harness-adapter'
import type { WorkflowState } from '@data-analysis-agent/workflow-core'

import {
  approvalArgsDigest,
  authorizeTool,
  createApprovalRequest,
  type ApprovalRequest,
  type RiskClass,
} from './approval.js'
import { reviewIntegrityRequest } from './integrity.js'
import { reviewNetworkRequest } from './network-policy.js'
import { operationInvocationRisks } from './operation-risk.js'
import { affectedPaths, evaluateMonotonicBoundary } from './path-policy.js'
import { evaluateNativeTaskRead } from './native-read-policy.js'
import { evaluateNativeSkillRead } from './native-skill-read-policy.js'


export interface PolicyEngineOptions {
  taskId: string
  taskRoot: string
  getState(): WorkflowState
}


export interface HarnessPolicyPluginOptions extends PolicyEngineOptions {
  onToolResult?(summary: SafeToolResultSummary): void
}


export interface WorkspaceHarnessPolicyPluginOptions {
  workspaceRoot?: string
  readOnlySkillNames?: readonly string[]
  readOnlySkillsRoot?: string
  taskRootFor(taskId: string): string
  getState(taskId: string): Promise<WorkflowState>
  onToolResult?(summary: SafeToolResultSummary): void
}


export interface SafeToolResultSummary {
  toolName: string
  taskId: string
  stageId?: string
  runId?: string
  ok: boolean
}


export interface PolicyEngine {
  evaluate(call: ProjectToolCall): ProjectToolDecision
  monotonic(call: ProjectToolCall): ProjectMonotonicToolDecision
  lastRequest(requestId: string): ApprovalRequest | undefined
}


const READ_ONLY_TOOLS = new Set([
  'workspace_inspect',
  'artifact_read',
  'workflow_plan_preview',
  'skill_list',
  'skill_load',
])
const PROJECT_TOOLS = new Set([...READ_ONLY_TOOLS, 'workflow_plan', 'worker_run', 'scraping_run', 'delivery_publish'])


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


function collectStrings(value: unknown, result: string[] = [], seen = new Set<object>()): string[] {
  if (typeof value === 'string') {
    result.push(value)
    return result
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) return result
  seen.add(value)
  if (Array.isArray(value)) {
    for (const child of value) collectStrings(child, result, seen)
  } else {
    for (const child of Object.values(value as Record<string, unknown>)) collectStrings(child, result, seen)
  }
  return result
}


function containsKey(value: unknown, pattern: RegExp, seen = new Set<object>()): boolean {
  if (typeof value !== 'object' || value === null || seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.some(child => containsKey(child, pattern, seen))
  return Object.entries(value as Record<string, unknown>).some(([key, child]) =>
    pattern.test(key) || containsKey(child, pattern, seen),
  )
}


export function classifyToolRisk(toolName: string, args: unknown): RiskClass[] {
  if (READ_ONLY_TOOLS.has(toolName)) return ['read']
  const risks = new Set<RiskClass>()
  const normalized = toolName.toLowerCase()
  const source = record(args)
  const operation = typeof source?.operation === 'string' ? source.operation : undefined
  if (operation !== undefined) {
    for (const risk of operationInvocationRisks(operation, source?.parameters)) risks.add(risk)
  }
  if (/(?:fetch|scrap|crawl|browser|network|http)/u.test(normalized) || containsKey(args, /(?:url|uri|redirect|host)$/iu)) {
    risks.add('network')
  }
  if (/(?:delete|remove|purge|destroy)/u.test(normalized)) risks.add('destructive')
  if (/(?:worker|python|code|shell|script|exec|runtime)/u.test(normalized) || containsKey(args, /(?:code|script|command)$/iu)) {
    risks.add('external_code')
  }
  if (
    risks.size === 0
    || risks.has('destructive')
    || containsKey(args, /(?:output|target|destination|path|dir)$/iu)
    || /(?:write|save|publish|export|deliver|worker|scrap|crawl)/u.test(normalized)
  ) {
    risks.add('write')
  }
  return [...risks].sort()
}


function networkValues(args: unknown): { url?: string; redirects?: string[]; usesLoginState?: boolean } {
  const source = record(args)
  const url = typeof source?.url === 'string' ? source.url : undefined
  const redirects = Array.isArray(source?.redirects)
    ? source.redirects.filter((value): value is string => typeof value === 'string')
    : undefined
  const usesLoginState = source?.usesLoginState === true
  return {
    ...(url === undefined ? {} : { url }),
    ...(redirects === undefined ? {} : { redirects }),
    ...(usesLoginState ? { usesLoginState } : {}),
  }
}


function requestSummary(call: ProjectToolCall, risks: RiskClass[]): string {
  const scope = [call.stageId, call.runId].filter(Boolean).join('/')
  return `${call.toolName}${scope === '' ? '' : ` (${scope})`}: ${risks.join(', ')}; argsDigest=${approvalArgsDigest(call.args)}`
}


export function createPolicyEngine(options: PolicyEngineOptions): PolicyEngine {
  const requests = new Map<string, ApprovalRequest>()
  const monotonic = (call: ProjectToolCall): ProjectMonotonicToolDecision => PROJECT_TOOLS.has(call.toolName)
    ? evaluateMonotonicBoundary(call, options)
    : { kind: 'deny', reason: 'POLICY_UNTRUSTED_TOOL_DENIED' }

  return {
    monotonic,
    lastRequest: requestId => requests.get(requestId),
    evaluate(call) {
      const boundary = monotonic(call)
      if (boundary.kind === 'deny') return boundary

      for (const value of collectStrings(call.args)) {
        const integrity = reviewIntegrityRequest(value)
        if (!integrity.allowed) return {
          kind: 'deny',
          reason: `${integrity.code}: ${integrity.message} 此调用未执行，未创建审批请求。`,
        }
      }

      // Planning has no workflow state yet. The tool itself validates the task
      // boundary and blocks on the official Harness approval service before it
      // records plan.approved.
      if (call.toolName === 'workflow_plan') return { kind: 'allow' }

      const state = options.getState()
      if (state.taskId !== options.taskId) return { kind: 'deny', reason: 'POLICY_TASK_ID_CHANGED' }
      const risks = classifyToolRisk(call.toolName, call.args)
      if (risks.length === 1 && risks[0] === 'read') return { kind: 'allow' }
      if (call.stageId === undefined || call.runId === undefined) {
        return { kind: 'deny', reason: 'POLICY_EXECUTION_SCOPE_REQUIRED' }
      }
      if (state.approvals[`plan:${state.planVersion}`]?.decision !== 'approved') {
        return {
          kind: 'ask',
          requestId: `plan:${state.planVersion}`,
          summary: `Approve workflow plan version ${state.planVersion}`,
        }
      }

      if (call.toolName === 'worker_run') {
        const stage = state.stages[call.stageId]
        if (stage === undefined) return { kind: 'deny', reason: 'POLICY_STAGE_NOT_FOUND' }
        if (['failed', 'blocked', 'cancelled'].includes(stage.status)) {
          return {
            kind: 'deny',
            reason: 'POLICY_STAGE_RETRY_REQUIRED: submit workflow_plan with a new planVersion and this stage in retryStageIds; after approval, use a new runId.',
          }
        }
        if (stage.status !== 'pending') return { kind: 'deny', reason: 'POLICY_STAGE_NOT_PENDING' }
        if (call.runId === stage.activeRunId || call.runId === stage.completedRunId) {
          return { kind: 'deny', reason: 'POLICY_RUN_ID_REUSED: use a new runId for the approved retry.' }
        }
      }

      // Final publication performs its own exact, digest-bound Harness approval
      // and records that decision in the workflow event log. Let the Tool reach
      // that gate after the shared boundary, integrity, plan and validation checks.
      if (call.toolName === 'delivery_publish') {
        if (!state.artifacts.some(artifact => artifact.mediaType === 'application/vnd.da.validation+json')) {
          return { kind: 'deny', reason: 'POLICY_VALIDATION_REQUIRED' }
        }
        return { kind: 'allow' }
      }

      if (risks.includes('network')) {
        const network = networkValues(call.args)
        if (network.url !== undefined) {
          let initialHost = ''
          try { initialHost = new URL(network.url).hostname }
          catch { /* reviewNetworkRequest returns the stable denial below. */ }
          const review = reviewNetworkRequest({
            url: network.url,
            approvedHosts: initialHost === '' ? [] : [initialHost],
            ...(network.redirects === undefined ? {} : { redirects: network.redirects }),
            ...(network.usesLoginState === true ? { usesLoginState: true } : {}),
          })
          if (review.kind === 'deny') return { kind: 'deny', reason: review.reason }
        }
      }

      const gate = call.toolName === 'delivery_publish' ? 'delivery' : 'risky-action'
      if (
        gate === 'delivery'
        && !state.artifacts.some(artifact => artifact.mediaType === 'application/vnd.da.validation+json')
      ) {
        return { kind: 'deny', reason: 'POLICY_VALIDATION_REQUIRED' }
      }
      const request = createApprovalRequest({
        gate,
        taskId: options.taskId,
        ...(call.stageId === undefined ? {} : { stageId: call.stageId }),
        ...(call.runId === undefined ? {} : { runId: call.runId }),
        toolName: call.toolName,
        args: call.args,
        summary: requestSummary(call, risks),
        risks,
        affectedPaths: affectedPaths(call.args),
      })
      requests.set(request.id, request)
      const authorization = authorizeTool(request, state)
      if (authorization === 'allow') return { kind: 'allow' }
      if (authorization === 'deny') return { kind: 'deny', reason: 'POLICY_APPROVAL_MISMATCH' }
      return { kind: 'ask', requestId: request.id, summary: request.summary, fullAccessEligible: true }
    },
  }
}


function resultOk(result: unknown): boolean {
  const source = record(result)
  return source?.isError !== true && source?.kind !== 'deny' && source?.error === undefined
}


export function installHarnessPolicyPlugin(
  bridge: HarnessBridge,
  options: HarnessPolicyPluginOptions,
): () => void {
  const engine = createPolicyEngine(options)
  const disposers = [
    bridge.addMonotonicToolGuard(call => engine.monotonic(call)),
    bridge.addToolPolicy(async call => engine.evaluate(call)),
    bridge.observeToolResult((call, result) => {
      options.onToolResult?.({
        toolName: call.toolName,
        taskId: call.taskId,
        ...(call.stageId === undefined ? {} : { stageId: call.stageId }),
        ...(call.runId === undefined ? {} : { runId: call.runId }),
        ok: resultOk(result),
      })
    }),
  ]
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}


function nativeConversationTool(
  call: ProjectToolCall,
  options: WorkspaceHarnessPolicyPluginOptions,
): ProjectMonotonicToolDecision | undefined {
  const skillRead = evaluateNativeSkillRead(call, options.readOnlySkillsRoot, options.readOnlySkillNames)
  if (skillRead !== undefined) return skillRead
  const args = record(call.args)
  if (call.toolName === 'skill') {
    return args !== undefined && Object.keys(args).length === 1
      && typeof args.name === 'string' && options.readOnlySkillNames?.includes(args.name)
      ? { kind: 'allow' }
      : { kind: 'deny', reason: 'POLICY_SKILL_NOT_APPROVED' }
  }
  // This official tool only routes questions to the owning agent's user. Its
  // answer never creates a workflow approval or grants filesystem permissions.
  if (call.toolName === 'ask_user_question') {
    return args !== undefined && Object.keys(args).length === 1
      && Array.isArray(args.questions) && args.questions.length > 0
      ? { kind: 'allow' }
      : { kind: 'deny', reason: 'POLICY_QUESTION_INVALID' }
  }
  return undefined
}

function dynamicBoundary(
  call: ProjectToolCall,
  options: WorkspaceHarnessPolicyPluginOptions,
): ProjectMonotonicToolDecision {
  const conversation = nativeConversationTool(call, options)
  if (conversation !== undefined) return conversation
  const nativeRead = evaluateNativeTaskRead(call, options.workspaceRoot)
  if (nativeRead !== undefined) return nativeRead
  if (!PROJECT_TOOLS.has(call.toolName)) return { kind: 'deny', reason: 'POLICY_UNTRUSTED_TOOL_DENIED' }
  if (!/^[\p{L}\p{N}._:-]{1,128}$/u.test(call.taskId)) {
    return { kind: 'deny', reason: 'POLICY_TASK_ID_REQUIRED' }
  }
  try {
    return evaluateMonotonicBoundary(call, {
      taskId: call.taskId,
      taskRoot: options.taskRootFor(call.taskId),
    })
  } catch {
    return { kind: 'deny', reason: 'POLICY_TASK_BOUNDARY_INVALID' }
  }
}


export function installWorkspaceHarnessPolicyPlugin(
  bridge: HarnessBridge,
  options: WorkspaceHarnessPolicyPluginOptions,
): () => void {
  const disposers = [
    bridge.addMonotonicToolGuard(call => dynamicBoundary(call, options)),
    bridge.addToolPolicy(async call => {
      const boundary = dynamicBoundary(call, options)
      if (boundary.kind === 'deny') return boundary
      const conversation = nativeConversationTool(call, options)
      if (conversation !== undefined) return conversation
      const nativeRead = evaluateNativeTaskRead(call, options.workspaceRoot)
      if (nativeRead !== undefined) return nativeRead
      try {
        const state = call.toolName === 'workflow_plan' ? undefined : await options.getState(call.taskId)
        return createPolicyEngine({
          taskId: call.taskId,
          taskRoot: options.taskRootFor(call.taskId),
          getState: () => {
            if (state === undefined) throw new Error('POLICY_WORKFLOW_STATE_UNAVAILABLE')
            return state
          },
        }).evaluate(call)
      } catch {
        return { kind: 'deny', reason: 'POLICY_WORKFLOW_STATE_UNAVAILABLE' }
      }
    }),
    bridge.observeToolResult((call, result) => {
      options.onToolResult?.({
        toolName: call.toolName,
        taskId: call.taskId,
        ...(call.stageId === undefined ? {} : { stageId: call.stageId }),
        ...(call.runId === undefined ? {} : { runId: call.runId }),
        ok: resultOk(result),
      })
    }),
  ]
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
