export interface HarnessCapabilities {
  version: string
  profileBundles: boolean
  toolsPreExecute: boolean
  toolsResult: boolean
  sessionEvents: boolean
  sessionFork: boolean
  approvals: boolean
  skills: boolean
  monotonicToolGuard: boolean
  sandbox: boolean
  structuredWorkflow: boolean
}


type BooleanCapability = Exclude<keyof HarnessCapabilities, 'version'>


export class HarnessCapabilityError extends Error {
  readonly code = 'HARNESS_CAPABILITY_MISSING'

  constructor(readonly missing: BooleanCapability[]) {
    super(`Required Harness capabilities are missing: ${missing.join(', ')}`)
    this.name = 'HarnessCapabilityError'
  }
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}


function method(value: unknown, name: string): boolean {
  return typeof record(value)?.[name] === 'function'
}


export function detectHarnessCapabilities(context: unknown): HarnessCapabilities {
  const ctx = record(context) ?? {}
  const tools = record(ctx.tools)
  const sessions = record(ctx.sessions)
  const skills = record(ctx.skills)
  const approval = record(ctx.approval)
  const profile = record(ctx.profile)
  const hasEvents = typeof ctx.on === 'function'
  const version = [ctx.harnessVersion, ctx.version, record(ctx.meta)?.version]
    .find((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0) ?? 'unknown'

  return {
    version,
    profileBundles: Array.isArray(profile?.bundles),
    toolsPreExecute: hasEvents && method(tools, 'register'),
    toolsResult: hasEvents && method(tools, 'register'),
    sessionEvents: hasEvents && sessions !== undefined,
    sessionFork: method(sessions, 'fork'),
    approvals: method(approval, 'request'),
    skills: method(skills, 'list') && method(skills, 'get'),
    monotonicToolGuard: method(tools, 'guard'),
    sandbox: record(ctx.sandbox) !== undefined,
    structuredWorkflow: record(ctx.workflows) !== undefined || record(ctx.structuredWorkflow) !== undefined,
  }
}


export function requireHarnessCapabilities(
  actual: HarnessCapabilities,
  required: BooleanCapability[],
): void {
  const missing = required.filter((capability) => !actual[capability])
  if (missing.length > 0) throw new HarnessCapabilityError(missing)
}
