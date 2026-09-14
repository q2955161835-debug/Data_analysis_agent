import type { AsyncLocalStorage } from 'node:async_hooks'
import { hasHarnessFullAccess } from './permissions.js'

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
  | { kind: 'ask'; requestId: string; summary: string; fullAccessEligible?: boolean }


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
const HARNESS_SCHEMA_ANNOTATION_KEYS = new Set([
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


type HarnessScalarType = 'string' | 'number' | 'integer' | 'boolean' | 'null'


function scalarSchemaType(value: unknown): HarnessScalarType | undefined {
  if (value === null) return 'null'
  if (typeof value === 'string') return 'string'
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number' && Number.isFinite(value)) return 'number'
  return undefined
}


function scalarMatchesType(type: HarnessScalarType, value: unknown): boolean {
  if (type === 'null') return value === null
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return scalarSchemaType(value) === type
}


function inferredHarnessSchemaType(schema: Record<string, unknown>): string | undefined {
  if (typeof schema.type === 'string') return schema.type
  if (schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties !== undefined) return 'object'
  if (schema.items !== undefined) return 'array'
  const values = Array.isArray(schema.enum)
    ? schema.enum
    : Object.hasOwn(schema, 'const') ? [schema.const] : []
  const types = new Set(values.map(scalarSchemaType).filter((value): value is HarnessScalarType => value !== undefined))
  return types.size === 1 ? [...types][0] : undefined
}


function scalarConstraintVariants(schema: Record<string, unknown>, addNull: boolean): Record<string, unknown>[] | undefined {
  const hasEnum = Object.hasOwn(schema, 'enum')
  const hasConst = Object.hasOwn(schema, 'const')
  if (!hasEnum && !hasConst) return undefined
  if (schema.oneOf !== undefined || schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties !== undefined || schema.items !== undefined) {
    throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')
  }

  if (hasEnum && !Array.isArray(schema.enum)) throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')
  const enumValues = Array.isArray(schema.enum) ? schema.enum : undefined
  if (hasEnum && (enumValues === undefined || enumValues.length === 0)) throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')
  const explicitType = typeof schema.type === 'string' ? schema.type as HarnessScalarType : undefined
  if (explicitType !== undefined && !['string', 'number', 'integer', 'boolean', 'null'].includes(explicitType)) {
    throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')
  }

  if (hasConst && enumValues !== undefined && !enumValues.some(value => Object.is(value, schema.const))) {
    throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')
  }
  const candidates = hasConst ? [schema.const] : enumValues!
  const grouped = new Map<HarnessScalarType, unknown[]>()
  for (const value of candidates) {
    const inferredType = scalarSchemaType(value)
    if (inferredType === undefined) throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')
    const branchType = explicitType === undefined
      ? inferredType
      : inferredType === 'null'
        ? addNull || explicitType === 'null' ? 'null' : undefined
        : scalarMatchesType(explicitType, value) ? explicitType : undefined
    if (branchType === undefined) continue
    grouped.set(branchType, [...(grouped.get(branchType) ?? []), value])
  }
  if (addNull) grouped.set('null', [null])
  if (grouped.size === 0) throw new Error('HARNESS_SCHEMA_UNREPRESENTABLE')

  return [...grouped.entries()].map(([type, values]) => {
    if (type === 'null') return { type }
    return hasConst ? { type, const: values[0] } : { type, enum: values }
  })
}


function schemaAcceptsNull(value: unknown): boolean {
  const schema = plainRecord(value)
  if (schema === undefined) return false
  if (Array.isArray(schema.oneOf)) return schema.oneOf.filter(schemaAcceptsNull).length === 1
  if (schema.type === undefined) return schema.enum === undefined && schema.const === undefined
  if (schema.type !== 'null') return false
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) return false
  return schema.const === undefined || schema.const === null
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
  // Ajv's optional property typing may require nullable:true even when a
  // not:null constraint explicitly forbids null at execution time.
  const allowsNull = source.nullable === true && plainRecord(source.not)?.type !== 'null'
  const scalarVariants = scalarConstraintVariants(projected, allowsNull)
  if (scalarVariants !== undefined) {
    const annotations = Object.fromEntries(
      Object.entries(projected).filter(([key]) => HARNESS_SCHEMA_ANNOTATION_KEYS.has(key)),
    )
    return scalarVariants.length === 1
      ? { ...annotations, ...scalarVariants[0] }
      : { ...annotations, oneOf: scalarVariants }
  }
  if (!allowsNull) return projected

  const annotations = Object.fromEntries(
    Object.entries(projected).filter(([key]) => HARNESS_SCHEMA_ANNOTATION_KEYS.has(key)),
  )
  for (const key of HARNESS_SCHEMA_ANNOTATION_KEYS) delete projected[key]
  const constraints = Object.keys(projected)
  if (constraints.length === 0) return annotations
  if (projected.type === undefined && Array.isArray(projected.oneOf) === false) {
    const inferredType = inferredHarnessSchemaType(projected)
    if (inferredType !== undefined) projected.type = inferredType
  }
  if (projected.type === 'null') return { ...annotations, ...projected }
  const variants = Array.isArray(projected.oneOf) ? projected.oneOf : [projected]
  if (!variants.some(schemaAcceptsNull)) {
    variants.push({ type: 'null' })
  }
  return Array.isArray(projected.oneOf)
    ? { ...annotations, ...projected, oneOf: variants }
    : { ...annotations, oneOf: variants }
}


/**
 * Project a project-owned strict JSON Schema onto the subset enforced by
 * the installed DeepSeek Harness. Project tools keep validating the original
 * request and response contracts before execution or publication.
 */
export function projectHarnessSchema(schema: object): object {
  return projectHarnessSchemaNode(schema) as object
}


export function registerProjectTool(context: unknown, definition: ProjectToolDefinition, executionScope?: AsyncLocalStorage<{ execution: unknown }>): Disposer {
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
    execute: (args: unknown, execution: unknown) => executionScope === undefined
      ? definition.execute(args, executionSignal(execution))
      : executionScope.run({ execution }, () => definition.execute(args, executionSignal(execution))),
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
      if (decision.fullAccessEligible === true && hasHarnessFullAccess(context, execution)) return next()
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
