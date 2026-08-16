export interface ProjectToolCall {
  toolName: string
  args: unknown
  taskId: string
  stageId?: string
  runId?: string
}


export type ProjectToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; requestId: string; summary: string }


export type ProjectMonotonicToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }


export interface ProjectToolDefinition {
  name: string
  description: string
  inputSchema: object
  outputSchema: object
  execute(args: unknown, signal: AbortSignal): Promise<unknown>
}


type Disposer = () => void
type UnknownFunction = (...args: any[]) => unknown


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}


function functionAt(value: unknown, name: string): UnknownFunction {
  const container = record(value)
  const candidate = container?.[name]
  if (typeof candidate !== 'function') throw new TypeError(`Harness surface ${name} is unavailable`)
  return candidate.bind(value) as UnknownFunction
}


function disposer(value: unknown): Disposer {
  return typeof value === 'function' ? value as Disposer : () => {}
}


function stringField(value: unknown, ...names: string[]): string | undefined {
  const source = record(value)
  for (const name of names) {
    const field = source?.[name]
    if (typeof field === 'string') return field
  }
  return undefined
}


export function toProjectToolCall(execution: unknown): ProjectToolCall {
  const source = record(execution) ?? {}
  const args = source.arguments ?? source.args
  const taskId = stringField(args, 'taskId', 'task_id') ?? ''
  const stageId = stringField(args, 'stageId', 'stage_id')
  const runId = stringField(args, 'runId', 'run_id')
  return {
    toolName: stringField(source, 'name', 'toolName') ?? 'unknown',
    args,
    taskId,
    ...(stageId === undefined ? {} : { stageId }),
    ...(runId === undefined ? {} : { runId }),
  }
}


function executionSignal(value: unknown): AbortSignal {
  const signal = record(value)?.signal
  if (typeof record(signal)?.aborted === 'boolean' && typeof record(signal)?.addEventListener === 'function') {
    return signal as AbortSignal
  }
  return new AbortController().signal
}


function renderJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    return 'null'
  }
}


export function registerProjectTool(context: unknown, definition: ProjectToolDefinition): Disposer {
  const tools = record(context)?.tools
  const register = functionAt(tools, 'register')
  return disposer(register({
    name: definition.name,
    description: definition.description,
    parameters: definition.inputSchema,
    output: {
      schema: definition.outputSchema,
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: renderJson(value) }],
    },
    execute: (args: unknown, execution: unknown) => definition.execute(args, executionSignal(execution)),
  }))
}


export function registerMonotonicGuard(
  context: unknown,
  guard: (call: ProjectToolCall) => ProjectMonotonicToolDecision,
): Disposer {
  const tools = record(context)?.tools
  const register = functionAt(tools, 'guard')
  return disposer(register((execution: unknown): string | undefined => {
    try {
      const decision = guard(toProjectToolCall(execution))
      return decision.kind === 'deny' ? decision.reason : undefined
    } catch {
      return 'HARNESS_PROJECT_GUARD_FAILED'
    }
  }))
}


export function registerToolPolicy(
  context: unknown,
  policy: (call: ProjectToolCall) => Promise<ProjectToolDecision>,
): Disposer {
  const on = functionAt(context, 'on')
  return disposer(on('tools/pre-execute', async (execution: unknown, next: () => Promise<unknown>) => {
    try {
      const decision = await policy(toProjectToolCall(execution))
      if (decision.kind === 'allow') return next()
      if (decision.kind === 'deny') return decision
      return { kind: 'ask', reason: decision.summary }
    } catch {
      return { kind: 'deny', reason: 'HARNESS_PROJECT_POLICY_FAILED' }
    }
  }))
}


export function observeProjectToolResult(
  context: unknown,
  listener: (call: ProjectToolCall, result: unknown) => void,
): Disposer {
  const on = functionAt(context, 'on')
  return disposer(on('tools/result', (execution: unknown, result: unknown) => {
    listener(toProjectToolCall(execution), result)
  }))
}
