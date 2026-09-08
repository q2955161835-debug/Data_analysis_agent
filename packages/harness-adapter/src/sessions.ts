type Disposer = () => void
type UnknownFunction = (...args: any[]) => unknown


export class HarnessAdapterError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'HarnessAdapterError'
  }
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}


function functionAt(value: unknown, name: string): UnknownFunction {
  const candidate = record(value)?.[name]
  if (typeof candidate !== 'function') {
    throw new HarnessAdapterError('HARNESS_CAPABILITY_MISSING', `Harness surface ${name} is unavailable`)
  }
  return candidate.bind(value) as UnknownFunction
}


function disposer(value: unknown): Disposer {
  return typeof value === 'function' ? value as Disposer : () => {}
}


export interface ProjectSessionEventSummary {
  sessionId: string
  kind: string
  sequence?: number
  eventId?: string
  taskId?: string
  runId?: string
  stageId?: string
  toolCallId?: string
  outcome?: 'ok' | 'error' | 'blocked' | 'approved' | 'denied' | 'cancelled' | 'completed' | 'failed'
}


export interface RecoveredHarnessSession {
  sessionId: string
  eventCount: number
  lastSequence?: number
  events: ProjectSessionEventSummary[]
}


function credentialShaped(value: string): boolean {
  return /(?:sk|ds)-[A-Za-z0-9_-]{20,}/iu.test(value)
    || /(?:^|[^A-Za-z0-9])(?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|passwd|secret|cookie|authorization|bearer)(?:$|[^A-Za-z0-9])/iu.test(value)
    || value.includes('-----BEGIN')
}


function safeIdentifier(value: unknown): string | undefined {
  return typeof value === 'string'
    && /^[\p{L}\p{N}._:-]{1,128}$/u.test(value)
    && !credentialShaped(value)
    ? value
    : undefined
}


function safeEventKind(value: unknown): string | undefined {
  return typeof value === 'string'
    && /^[A-Za-z0-9._:/-]{1,128}$/u.test(value)
    && !credentialShaped(value)
    ? value
    : undefined
}


function eventSummary(sessionId: string, event: unknown): ProjectSessionEventSummary {
  const source = record(event) ?? {}
  const data = record(source.data) ?? {}
  const sequence = Number.isSafeInteger(source.seq) ? source.seq as number : undefined
  const outcomeValue = [source.status, data.status].find(value => typeof value === 'string')
  const allowedOutcomes = new Set([
    'ok', 'error', 'blocked', 'approved', 'denied', 'cancelled', 'completed', 'failed',
  ])
  const outcome = typeof outcomeValue === 'string' && allowedOutcomes.has(outcomeValue)
    ? outcomeValue as ProjectSessionEventSummary['outcome']
    : undefined
  const summary: ProjectSessionEventSummary = {
    sessionId,
    kind: safeEventKind(source.type) ?? 'unknown',
    ...(sequence === undefined ? {} : { sequence }),
  }
  const eventId = safeIdentifier(source.eventId) ?? safeIdentifier(data.eventId)
  const taskId = safeIdentifier(source.taskId) ?? safeIdentifier(data.taskId)
  const runId = safeIdentifier(source.runId) ?? safeIdentifier(data.runId)
  const stageId = safeIdentifier(source.stageId) ?? safeIdentifier(data.stageId)
  const toolCallId = safeIdentifier(source.toolCallId) ?? safeIdentifier(data.toolCallId)
  return {
    ...summary,
    ...(eventId === undefined ? {} : { eventId }),
    ...(taskId === undefined ? {} : { taskId }),
    ...(runId === undefined ? {} : { runId }),
    ...(stageId === undefined ? {} : { stageId }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
    ...(outcome === undefined ? {} : { outcome }),
  }
}


export function observeSessionEvents(
  context: unknown,
  listener: (event: ProjectSessionEventSummary) => void,
): Disposer {
  const on = functionAt(context, 'on')
  return disposer(on('session/event', (session: unknown, event: unknown) => {
    const sessionId = safeIdentifier(record(session)?.id) ?? 'unknown'
    listener(eventSummary(sessionId, event))
  }))
}


function eventSequence(session: unknown, eventId: string): number {
  if (/^\d+$/u.test(eventId)) return Number(eventId)
  const events = record(session)?.events
  if (!Array.isArray(events)) {
    throw new HarnessAdapterError('HARNESS_SESSION_BOUNDARY_NOT_FOUND', `Session event ${eventId} is unavailable`)
  }
  const matched = events.find((event) => {
    const source = record(event)
    return source?.eventId === eventId || record(source?.data)?.eventId === eventId
  })
  const sequence = record(matched)?.seq
  if (!Number.isSafeInteger(sequence)) {
    throw new HarnessAdapterError('HARNESS_SESSION_BOUNDARY_NOT_FOUND', `Session event ${eventId} is unavailable`)
  }
  return sequence as number
}


export async function forkHarnessSession(
  context: unknown,
  sourceSessionId: string,
  boundaryEventId: string,
  childSessionId: string,
): Promise<void> {
  const sessions = record(context)?.sessions
  const get = functionAt(sessions, 'get')
  const source = get(sourceSessionId)
  if (source === undefined) {
    throw new HarnessAdapterError('HARNESS_SESSION_NOT_FOUND', `Session ${sourceSessionId} was not found`)
  }
  const forkCandidate = record(sessions)?.fork
  if (typeof forkCandidate !== 'function') {
    throw new HarnessAdapterError(
      'HARNESS_SESSION_FORK_UNSUPPORTED',
      'This Harness runtime does not expose boundary session fork',
    )
  }
  const fork = forkCandidate.bind(sessions) as UnknownFunction
  await Promise.resolve(fork(sourceSessionId, eventSequence(source, boundaryEventId), childSessionId))
}


export async function recoverHarnessSession(
  context: unknown,
  sessionId: string,
): Promise<RecoveredHarnessSession> {
  const safeSessionId = safeIdentifier(sessionId)
  if (safeSessionId === undefined) {
    throw new HarnessAdapterError('HARNESS_SESSION_NOT_FOUND', 'Session identifier is invalid')
  }
  const sessions = record(context)?.sessions
  const get = functionAt(sessions, 'get')
  const session = await Promise.resolve(get(safeSessionId))
  if (session === undefined) {
    throw new HarnessAdapterError('HARNESS_SESSION_NOT_FOUND', `Session ${safeSessionId} was not found`)
  }
  const events = record(session)?.events
  if (!Array.isArray(events)) {
    throw new HarnessAdapterError('HARNESS_SESSION_NOT_RESTORED', `Session ${safeSessionId} has no restored event history`)
  }
  const summaries = events.map(event => eventSummary(safeSessionId, event))
  const sequences = summaries.flatMap(event => event.sequence === undefined ? [] : [event.sequence])
  return {
    sessionId: safeSessionId,
    eventCount: summaries.length,
    ...(sequences.length === 0 ? {} : { lastSequence: Math.max(...sequences) }),
    events: summaries,
  }
}


export async function listHarnessSkills(
  context: unknown,
  cwd: string,
): Promise<Array<{ name: string; description: string }>> {
  const skills = record(context)?.skills
  const list = functionAt(skills, 'list')
  const result = await Promise.resolve(list({ cwd }))
  if (!Array.isArray(result)) return []
  return result.flatMap((entry) => {
    const source = record(entry)
    return typeof source?.name === 'string' && typeof source.description === 'string'
      ? [{ name: source.name, description: source.description }]
      : []
  })
}


export async function loadHarnessSkill(
  context: unknown,
  name: string,
  cwd: string,
): Promise<{ name: string; description: string; content: string }> {
  const skills = record(context)?.skills
  const get = functionAt(skills, 'get')
  const result = await Promise.resolve(get(name, { cwd }))
  const source = record(result)
  if (typeof source?.name !== 'string' || typeof source.description !== 'string' || typeof source.content !== 'string') {
    throw new HarnessAdapterError('HARNESS_SKILL_NOT_FOUND', `Skill ${name} was not found`)
  }
  return { name: source.name, description: source.description, content: source.content }
}


export async function requestHarnessApproval(
  context: unknown,
  request: { id: string; summary: string },
  invocation?: { execution: unknown },
): Promise<'approved' | 'denied' | 'cancelled'> {
  const ctx = record(context) ?? {}
  const approval = ctx.approval
  const ask = functionAt(approval, 'request')
  const active = record(invocation?.execution)
  // The bundle Context is shared, while the official ToolRunContext owns the
  // calling agent, callId and signal. Never put a mutable active agent on ctx.
  const agent = invocation === undefined ? ctx.agent : active?.agent
  if (record(agent) === undefined) {
    throw new HarnessAdapterError('HARNESS_APPROVAL_AGENT_MISSING', 'Approval requires an agent-scoped Harness context')
  }
  const result = await Promise.resolve(ask({
    agent,
    toolName: typeof active?.name === 'string' ? active.name : 'data-analysis-approval',
    ...(typeof active?.callId === 'string' ? { callId: active.callId } : {}),
    ...(active?.signal === undefined ? {} : { signal: active.signal }),
    reason: request.summary,
  }))
  if (result === 'allowed-once' || result === 'approved') return 'approved'
  if (result === 'cancelled') return 'cancelled'
  return 'denied'
}
