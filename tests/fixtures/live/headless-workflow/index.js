import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { TOOL_ORDER, digest, expectedArguments, same } from './spec.js'

export const name = 'live-headless-workflow'
export const inject = ['approval']
const fail = code => { throw new Error(code) }

function comparisonArgs(args, toolName) {
  const normalized = structuredClone(args)
  if (typeof normalized.taskRoot === 'string' && path.isAbsolute(normalized.taskRoot)) {
    normalized.taskRoot = path.resolve(normalized.taskRoot)
    if (process.platform === 'win32') normalized.taskRoot = normalized.taskRoot.toLowerCase()
  }
  if (toolName === 'workflow_plan' && Array.isArray(normalized.retryStageIds) && normalized.retryStageIds.length === 0) delete normalized.retryStageIds
  return normalized
}

export function validateApproval(request, spec, index, artifacts, seen, createDeliveryApprovalRequest) {
  const call = request.agent?.session?.events.findLast(event => event.type === 'tool/call' && event.data.callId === request.callId)
  if (!call || request.toolName !== TOOL_ORDER[index] || call.data.name !== request.toolName || seen.has(request.callId)) {
    fail('LIVE_HEADLESS_WORKFLOW_APPROVAL_SCOPE_INVALID')
  }
  let args
  try { args = JSON.parse(call.data.arguments) } catch { fail('LIVE_HEADLESS_WORKFLOW_APPROVAL_ARGS_INVALID') }
  const expected = expectedArguments(spec, index, artifacts)
  if (!same(comparisonArgs(args, request.toolName), comparisonArgs(expected, request.toolName))) {
    const error = new Error('LIVE_HEADLESS_WORKFLOW_APPROVAL_ARGS_CHANGED')
    error.fields = [...new Set([...Object.keys(args), ...Object.keys(expected)])]
      .filter(key => !same(args[key], expected[key]) && /^[A-Za-z]{1,32}$/u.test(key))
    throw error
  }
  if (request.toolName === 'worker_run') {
    if (request.reason !== `worker_run (${args.stageId}/${args.runId}): external_code, read, write; argsDigest=${digest(args)}`) {
      fail('LIVE_HEADLESS_WORKFLOW_APPROVAL_DIGEST_INVALID')
    }
  } else if (request.toolName === 'workflow_plan') {
    const planDigest = createHash('sha256').update(JSON.stringify(args.plan)).digest('hex')
    if (!request.reason.startsWith(`Approve workflow plan version 1; task=${spec.taskId}; planDigest=${planDigest}\n`)) {
      fail('LIVE_HEADLESS_WORKFLOW_APPROVAL_DIGEST_INVALID')
    }
  } else {
    const approval = createDeliveryApprovalRequest(args)
    if (!request.reason.startsWith(`${approval.summary}; requestDigest=${approval.requestDigest}\n`)) {
      fail('LIVE_HEADLESS_WORKFLOW_APPROVAL_DIGEST_INVALID')
    }
  }
  seen.add(request.callId)
  return index === 1 ? 'rejected' : 'allowed-once'
}

// Only installed in the owned test Profile. The official Headless driver and
// production tools remain responsible for all model calls and task execution.
export async function apply(ctx) {
  const [{ EventStore, project }, { createDeliveryApprovalRequest }] = await Promise.all([
    import('@data-analysis-agent/workflow-core'), import('@data-analysis-agent/tools'),
  ])
  const specFile = process.env.DA_HEADLESS_WORKFLOW_SPEC
  if (!path.isAbsolute(specFile ?? '')) fail('LIVE_HEADLESS_WORKFLOW_SPEC_REQUIRED')
  const spec = JSON.parse(await readFile(specFile, 'utf8'))
  if (spec.schemaVersion !== 1 || spec.maxModelCalls !== 12 || spec.maxTokens !== 2048
    || !Number.isSafeInteger(spec.deadline)) fail('LIVE_HEADLESS_WORKFLOW_SPEC_INVALID')
  const output = path.join(path.dirname(specFile), 'policy-evidence.json')
  const evidence = { modelCalls: 0, approvals: [], unexpected: 0 }
  let sessionId
  const seen = new Set()
  const save = () => writeFile(output, JSON.stringify(evidence), 'utf8')
  ctx.on('agent/request', async (_request, next) => {
    if (++evidence.modelCalls > spec.maxModelCalls || Date.now() > spec.deadline) fail('LIVE_HEADLESS_WORKFLOW_BUDGET_EXCEEDED')
    await save()
    return { ...await next(), maxTokens: spec.maxTokens, reasoningEffort: 'off' }
  })
  ctx.on('approval/request', async request => {
    try {
      sessionId ??= request.agent?.session?.id
      if (!sessionId || request.agent?.session?.id !== sessionId || Date.now() > spec.deadline) fail('LIVE_HEADLESS_WORKFLOW_SESSION_CHANGED')
      const events = []
      for await (const event of new EventStore(spec.taskRoot).read(spec.taskId)) events.push(event)
      const state = project(events)
      const outcome = validateApproval(request, spec, evidence.approvals.length, state.artifacts, seen, createDeliveryApprovalRequest)
      evidence.approvals.push({ callId: request.callId, toolName: request.toolName,
        reasonDigest: createHash('sha256').update(request.reason).digest('hex'), outcome })
      await save()
      return outcome
    } catch (error) {
      evidence.unexpected += 1
      evidence.failureCode = /^LIVE_HEADLESS_WORKFLOW_[A-Z0-9_]+$/u.test(error?.message ?? '') ? error.message : 'LIVE_HEADLESS_WORKFLOW_APPROVAL_FAILED'
      evidence.changedFields = error?.fields ?? []
      await save()
      return 'rejected'
    }
  })
}
