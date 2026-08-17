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


const HARNESS_SCHEMA_KEYS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])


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


function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneJsonValue)
  const source = plainRecord(value)
  if (source === undefined) return value
  return Object.fromEntries(Object.entries(source).map(([key, item]) => [key, cloneJsonValue(item)]))
}


function projectHarnessSchemaNode(value: unknown): unknown {
  const source = plainRecord(value)
  if (source === undefined) return cloneJsonValue(value)
  const projected: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(source)) {
    if (!HARNESS_SCHEMA_KEYS.has(key)) continue
    if (key === 'properties') {
      const properties = plainRecord(item)
      if (properties !== undefined) {
        projected.properties = Object.fromEntries(
          Object.entries(properties).map(([name, schema]) => [name, projectHarnessSchemaNode(schema)]),
        )
      }
    } else if (key === 'items') {
      projected.items = projectHarnessSchemaNode(item)
    } else if (key === 'oneOf' && Array.isArray(item)) {
      projected.oneOf = item.map(projectHarnessSchemaNode)
    } else {
      projected[key] = cloneJsonValue(item)
    }
  }
  return projected
}


/**
 * Project a project-owned strict JSON Schema onto the subset enforced by
 * the installed DeepSeek Harness. Project tools keep validating the original
 * request and response contracts before execution or publication.
 */
export function projectHarnessSchema(schema: object): object {
  return projectHarnessSchemaNode(schema) as object
}


export function registerProjectTool(context: unknown, definition: ProjectToolDefinition): Disposer {
  const tools = record(context)?.tools
  const register = functionAt(tools, 'register')
  return disposer(register({
    name: definition.name,
    description: definition.description,
    parameters: projectHarnessSchema(definition.inputSchema),
    output: {
      schema: projectHarnessSchema(definition.outputSchema),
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
