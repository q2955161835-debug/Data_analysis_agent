import { installModelSelection } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createHarnessBridge } from '@data-analysis-agent/harness-adapter'
import { EventStore, forkWorkflow, project } from '@data-analysis-agent/workflow-core'
import { readJson, writeJson, reasonDigest, waitForReceipt, protocolPath } from './protocol.js'

export const name = 'live-recovery-driver'
export const inject = ['agents', 'agentDefaultModel', 'sessions', 'approval']

// This test driver is mounted over the official Headless/base bundles only in
// an owned live-test Profile. It never registers or replaces business tools.
export function apply(ctx) {
  const root = process.env.DA_RECOVERY_CONTROL_ROOT
  const phase = process.env.DA_RECOVERY_PHASE
  const filename = name => protocolPath(root, name)
  let checkpoint = 'start'
  const fail = error => {
    const code = /^LIVE_RECOVERY_[A-Z0-9_]+$/u.test(error?.message ?? '') ? error.message : 'LIVE_RECOVERY_DRIVER_FAILED'
    const safeType = value => typeof value === 'string' && /^[A-Za-z_]{1,80}$/u.test(value) ? value : 'unknown'
    const diagnostics = { checkpoint, name: safeType(error?.name), code: safeType(error?.code),
      locations: (error?.stack ?? '').split('\n').slice(1, 5).map(line => /([A-Za-z0-9_.-]+\.(?:js|mjs|ts):\d+:\d+)/u.exec(line)?.[1] ?? 'unknown') }
    void writeJson(filename(`${phase}-failure.json`), { code, diagnostics }).finally(() => ctx.get('appExit')(1))
  }
  void run(ctx, phase, filename, value => { checkpoint = value }).catch(fail)
}

async function run(ctx, phase, filename, checkpoint) {
  if (!['start', 'resume'].includes(phase)) throw new Error('LIVE_RECOVERY_PHASE_INVALID')
  const spec = await readJson(filename('spec.json'))
  checkpoint('read-spec')
  if (spec.schemaVersion !== 1 || !Number.isSafeInteger(spec.deadline)
    || spec.maxModelCalls !== 12 || spec.maxTokens !== 2048) throw new Error('LIVE_RECOVERY_SPEC_INVALID')
  let modelCalls = phase === 'resume' ? (await readJson(filename('budget.json'))).modelCalls : 0
  let approvalIndex = 0
  let ownedSession
  const approvals = []
  ctx.on('agent/request', async (_request, next) => {
    if (++modelCalls > spec.maxModelCalls) throw new Error('LIVE_RECOVERY_MODEL_CALL_LIMIT_EXCEEDED')
    await writeJson(filename('budget.json'), { modelCalls })
    return { ...await next(), maxTokens: spec.maxTokens, reasoningEffort: 'off' }
  })
  ctx.on('approval/request', async (request, next) => {
    if (request.agent?.session?.id !== ownedSession) return next()
    const index = ++approvalIndex
    const digest = reasonDigest(request.reason)
    await ctx.sessions.flush(request.agent.session)
    await writeJson(filename(`${phase}-approval-${index}.json`), {
      sessionId: ownedSession, tool: request.toolName, digest, reason: request.reason,
    })
    const decision = await waitForReceipt(filename(`${phase}-decision-${index}.json`),
      value => value.sessionId === ownedSession && value.digest === digest && ['approved', 'denied'].includes(value.decision),
      { deadline: spec.deadline, signal: request.signal })
    approvals.push({ index, digest, decision: decision.decision, tool: request.toolName })
    return decision.decision === 'approved' ? 'allowed-once' : 'rejected'
  })
  checkpoint('loader')
  await ctx.get('loader')?.await()
  checkpoint('select-model')
  const selection = ctx.agentDefaultModel.currentSelection()
  if (selection.provider !== spec.provider || selection.model !== spec.model) throw new Error('LIVE_RECOVERY_MODEL_MISMATCH')
  const options = {
    agentOptions: { provider: selection.provider, model: selection.model },
    setup: agentCtx => { installModelSelection(agentCtx, { current: selection, assembled: undefined }) },
  }
  ownedSession = spec.sessionId
  checkpoint('create-or-resume')
  const handle = phase === 'start'
    ? await ctx.agents.create({ ...options, sessionId: ownedSession, meta: { cwd: spec.workspaceRoot } })
    : await ctx.agents.resume({ ...options, resumeSessionId: ownedSession })
  const { agent } = handle
  checkpoint('initial-idle')
  await agent.whenIdle()
  const turn = async text => {
    const firstSeq = agent.session.seq
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await agent.whenIdle()
    await ctx.sessions.flush(agent.session)
    const interval = agent.session.events.filter(event => event.seq >= firstSeq)
    await writeJson(filename(`${phase}-turn-${firstSeq}.json`), {
      calls: interval.filter(event => event.type === 'tool/call').map(event => ({
        name: event.data.name,
        planVersion: event.data.args?.plan?.planVersion,
        retryStageIds: event.data.args?.retryStageIds,
      })),
      errorCodes: [...new Set(interval.filter(event => event.type === 'tool/result')
        .flatMap(event => JSON.stringify(event.data.message).match(/\b(?:HARNESS|WORKFLOW|PLAN|REPLAN|POLICY|INTEGRITY|TOOL|INVALID|UNKNOWN|EVENT)_[A-Z_]{3,80}\b/gu) ?? []))],
    })
    const end = agent.session.events.filter(event => event.type === 'turn/end').at(-1)
    if (end?.data.reason?.kind !== 'completed') throw new Error('LIVE_RECOVERY_TURN_FAILED')
  }
  if (phase === 'start') {
    checkpoint('initial-turn')
    await turn(spec.initialPrompt)
    throw new Error('LIVE_RECOVERY_INITIAL_WAIT_NOT_INTERRUPTED')
  }
  const restoredEvents = []
  checkpoint('read-restored-workflow')
  for await (const event of new EventStore(spec.taskRoot).read(spec.taskId)) restoredEvents.push(event)
  const restored = project(restoredEvents)
  if (Object.keys(restored.approvals).length !== 0 || Object.values(restored.stages).some(stage => stage.attempts !== 0)) {
    throw new Error('LIVE_RECOVERY_RESTART_INHERITED_APPROVAL')
  }
  await ctx.sessions.flush(agent.session)
  await writeJson(filename('resumed.json'), {
    sessionId: agent.session.id, historyEvents: agent.session.events.length,
    firstLiveSeq: agent.session.firstLiveSeq, planVersion: restored.planVersion,
    approvals: 0, attempts: 0,
  })
  await waitForReceipt(filename('continue.json'), value => value.sessionId === ownedSession && value.continue === true,
    { deadline: spec.deadline })
  checkpoint('denied-turn')
  await turn(spec.deniedPrompt)
  await writeJson(filename('denied-turn.json'), { approvals })
  checkpoint('retry-turn')
  await turn(spec.retryPrompt)
  const workflowEvents = []
  for await (const event of new EventStore(spec.taskRoot).read(spec.taskId)) workflowEvents.push(event)
  const state = project(workflowEvents)
  const completed = workflowEvents.filter(event => event.type === 'stage.completed').at(-1)
  const artifact = workflowEvents.find(event => event.type === 'artifact.published' && event.runId === completed?.runId)?.payload.artifact
  if (!completed || !artifact || state.stages[spec.stageId]?.attempts !== 2) throw new Error('LIVE_RECOVERY_RETRY_EVIDENCE_MISSING')
  const boundary = agent.session.events.filter(event => event.type === 'turn/end').at(-1)
  checkpoint('fork')
  const child = await forkWorkflow({
    bridge: createHarnessBridge(ctx), workspaceRoot: spec.workspaceRoot,
    sourceTaskId: spec.taskId, sourceSessionId: ownedSession,
    boundaryEventId: completed.eventId, sessionBoundaryEventId: String(boundary.seq),
    childTaskId: spec.childTaskId, createSessionId: () => spec.childSessionId,
    readonlyEvidence: [{ path: artifact.path, sha256: artifact.sha256, mediaType: artifact.mediaType }],
  })
  const childSession = ctx.sessions.get(child.childSessionId)
  await ctx.sessions.flush(childSession)
  await writeJson(filename('driver-result.json'), {
    sessionId: ownedSession, model: selection.model, provider: selection.provider,
    modelCalls, approvals, workflowBoundary: completed.eventId, sessionBoundary: boundary.seq,
    childSessionId: child.childSessionId, childTaskId: child.childTaskId,
    childParentSession: childSession.header.parentSession,
    inheritedEvidence: child.readonlyEvidence,
  })
  ctx.get('appExit')(0)
}
