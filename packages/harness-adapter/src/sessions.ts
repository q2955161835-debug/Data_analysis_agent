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


export function observeSessionEvents(
  context: unknown,
  listener: (sessionId: string, event: unknown) => void,
): Disposer {
  const on = functionAt(context, 'on')
  return disposer(on('session/event', (session: unknown, event: unknown) => {
    const sessionId = record(session)?.id
    listener(typeof sessionId === 'string' ? sessionId : 'unknown', event)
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
  const fork = functionAt(sessions, 'fork')
  await Promise.resolve(fork(sourceSessionId, eventSequence(source, boundaryEventId), childSessionId))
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
): Promise<'approved' | 'denied' | 'cancelled'> {
  const ctx = record(context) ?? {}
  const approval = ctx.approval
  const ask = functionAt(approval, 'request')
  const agent = ctx.agent
  if (record(agent) === undefined) {
    throw new HarnessAdapterError('HARNESS_APPROVAL_AGENT_MISSING', 'Approval requires an agent-scoped Harness context')
  }
  const result = await Promise.resolve(ask({
    agent,
    toolName: 'data-analysis-approval',
    reason: request.summary,
  }))
  if (result === 'allowed-once' || result === 'approved') return 'approved'
  if (result === 'cancelled') return 'cancelled'
  return 'denied'
}
