import { describe, expect, test, vi } from 'vitest'

import { assertObjectJsonSchema, assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'

import { createHarnessBridge } from '../src/index.js'
import { projectHarnessSchema } from '../src/tools.js'
import { createFakeContext } from './fake-context.js'


describe('HarnessBridge tools', () => {
  test('registers a current Harness tool with explicit input and output schemas', async () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    const signal = new AbortController().signal
    const execute = vi.fn(async (args: unknown, receivedSignal: AbortSignal) => ({ args, aborted: receivedSignal.aborted }))

    const dispose = bridge.registerTool({
      name: 'data_worker_run',
      description: 'Run one bounded data analysis operation',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      outputSchema: { type: 'object', additionalProperties: true },
      execute,
    })

    expect(context.tools.definitions).toHaveLength(1)
    const registered = context.tools.definitions[0] as any
    expect(registered.parameters).toEqual({ type: 'object', additionalProperties: false, properties: {} })
    expect(registered.output.schema).toEqual({ type: 'object', additionalProperties: true })
    await expect(registered.execute({ taskId: 'task-1' }, { signal })).resolves.toEqual({
      args: { taskId: 'task-1' },
      aborted: false,
    })
    expect(execute).toHaveBeenCalledOnce()
    dispose()
    expect(context.tools.definitions).toHaveLength(0)
  })

  test('projects unsupported business-schema constraints at the Harness registration boundary', () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    const inputSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['taskId'],
      properties: {
        taskId: { type: 'string', minLength: 1, pattern: '^[A-Za-z0-9._:-]+$' },
        entries: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0 } },
      },
    }
    const outputSchema = {
      type: 'object',
      required: ['ok'],
      properties: { ok: { type: 'boolean', nullable: false } },
    }

    bridge.registerTool({
      name: 'schema_projection_test',
      description: 'Keep strict validation inside the project tool.',
      inputSchema,
      outputSchema,
      execute: async () => ({ ok: true }),
    })

    const registered = context.tools.definitions[0] as any
    expect(registered.parameters).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['taskId'],
      properties: {
        taskId: { type: 'string' },
        entries: { type: 'array', items: { type: 'integer' } },
      },
    })
    expect(registered.output.schema).toEqual({
      type: 'object',
      required: ['ok'],
      properties: { ok: { type: 'boolean' } },
    })
    expect(inputSchema.properties.taskId.pattern).toBe('^[A-Za-z0-9._:-]+$')
  })

  test('projects nullable values into an RC.6-valid null union without dropping null semantics', () => {
    const projected = projectHarnessSchema({
      type: 'object',
      additionalProperties: false,
      properties: {
        issue: {
          type: 'object',
          nullable: true,
          description: 'Optional typed issue.',
          required: ['code'],
          properties: { code: { type: 'string', minLength: 1 } },
        },
        existingUnion: {
          nullable: true,
          description: 'A pre-existing nullable union.',
          oneOf: [{ type: 'string' }, { type: 'null' }],
        },
        requiredFlag: { type: 'boolean', nullable: false },
      },
    })

    assertObjectJsonSchema(projected)
    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        issue: {
          description: 'Optional typed issue.',
          oneOf: [{ type: 'object', required: ['code'], properties: { code: { type: 'string' } } }, { type: 'null' }],
        },
        existingUnion: {
          description: 'A pre-existing nullable union.',
          oneOf: [{ type: 'string' }, { type: 'null' }],
        },
        requiredFlag: { type: 'boolean' },
      },
    })
  })

  test('keeps null-only and unconstrained nullable schemas out of ambiguous oneOf wrappers', () => {
    const projected = projectHarnessSchema({
      type: 'object',
      properties: {
        nullOnly: { type: 'null', nullable: true, title: 'Already null' },
        unconstrained: { nullable: true, description: 'Any JSON value already includes null.' },
        enumOnly: { enum: ['queued', 'done'], nullable: true, description: 'Nullable constrained status.' },
        enumWithNull: { enum: ['queued', null], nullable: true },
      },
    })

    assertObjectJsonSchema(projected)
    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({
      type: 'object',
      properties: {
        nullOnly: { type: 'null', title: 'Already null' },
        unconstrained: { description: 'Any JSON value already includes null.' },
        enumOnly: {
          description: 'Nullable constrained status.',
          oneOf: [{ type: 'string', enum: ['queued', 'done'] }, { type: 'null' }],
        },
        enumWithNull: {
          oneOf: [{ type: 'string', enum: ['queued'] }, { type: 'null' }],
        },
      },
    })
  })

  test('splits a mixed nullable enum into typed, exact-value Harness branches', () => {
    const projected = projectHarnessSchema({ enum: ['ready', 1], nullable: true })

    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({
      oneOf: [
        { type: 'string', enum: ['ready'] },
        { type: 'number', enum: [1] },
        { type: 'null' },
      ],
    })
    expect(validateJsonSchemaValue(projected, 'ready')).toEqual([])
    expect(validateJsonSchemaValue(projected, 1)).toEqual([])
    expect(validateJsonSchemaValue(projected, null)).toEqual([])
    expect(validateJsonSchemaValue(projected, 'other')).not.toEqual([])
    expect(validateJsonSchemaValue(projected, 2)).not.toEqual([])
  })

  test('retains an explicit enum restriction when nullable adds only null', () => {
    const projected = projectHarnessSchema({ type: 'string', enum: [null], nullable: true })

    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({ type: 'null' })
    expect(validateJsonSchemaValue(projected, null)).toEqual([])
    expect(validateJsonSchemaValue(projected, 'ready')).not.toEqual([])
  })

  test('splits a nullable const into its typed exact-value branch and null', () => {
    const projected = projectHarnessSchema({ const: 1, nullable: true })

    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({ oneOf: [{ type: 'number', const: 1 }, { type: 'null' }] })
    expect(validateJsonSchemaValue(projected, 1)).toEqual([])
    expect(validateJsonSchemaValue(projected, null)).toEqual([])
    expect(validateJsonSchemaValue(projected, 2)).not.toEqual([])
  })

  test('fails closed when an enum and oneOf intersection cannot be represented by the Harness subset', () => {
    expect(() => projectHarnessSchema({
      nullable: true,
      enum: ['ready'],
      oneOf: [{ type: 'string' }, { type: 'number' }],
    })).toThrow('HARNESS_SCHEMA_UNREPRESENTABLE')
  })

  test('normalizes a non-nullable const inside oneOf into a supported typed branch', () => {
    const projected = projectHarnessSchema({ oneOf: [{ type: 'string' }, { const: null }] })

    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({ oneOf: [{ type: 'string' }, { type: 'null' }] })
    expect(validateJsonSchemaValue(projected, 'ready')).toEqual([])
    expect(validateJsonSchemaValue(projected, null)).toEqual([])
    expect(validateJsonSchemaValue(projected, 1)).not.toEqual([])
  })

  test('fails closed instead of broadening a non-nullable explicit type with a null const', () => {
    expect(() => projectHarnessSchema({ type: 'string', const: null })).toThrow('HARNESS_SCHEMA_UNREPRESENTABLE')
  })

  test('fails closed when enum and const have no common value', () => {
    expect(() => projectHarnessSchema({ nullable: true, enum: ['ready'], const: 'other' })).toThrow('HARNESS_SCHEMA_UNREPRESENTABLE')
  })

  test('does not append a second null branch when a nested oneOf already accepts null', () => {
    const projected = projectHarnessSchema({
      nullable: true,
      oneOf: [
        { oneOf: [{ type: 'string' }, { type: 'null' }] },
        { type: 'number' },
      ],
    })

    assertSupportedJsonSchema(projected)
    expect(projected).toEqual({
      oneOf: [
        { oneOf: [{ type: 'string' }, { type: 'null' }] },
        { type: 'number' },
      ],
    })
    expect(validateJsonSchemaValue(projected, null)).toEqual([])
    expect(validateJsonSchemaValue(projected, 'ready')).toEqual([])
    expect(validateJsonSchemaValue(projected, 1)).toEqual([])
    expect(validateJsonSchemaValue(projected, false)).not.toEqual([])
  })

  test('maps a synchronous project denial onto the upstream monotonic guard', () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    bridge.addMonotonicToolGuard((call) =>
      call.taskId === 'allowed' ? { kind: 'allow' } : { kind: 'deny', reason: 'task policy denied' },
    )
    const guard = context.tools.guards[0]

    expect(guard?.({ name: 'data_worker_run', arguments: { taskId: 'blocked' } })).toBe('task policy denied')
    expect(guard?.({ name: 'data_worker_run', arguments: { taskId: 'allowed' } })).toBeUndefined()
  })

  test('delegates async allow decisions and preserves deny or ask decisions', async () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    bridge.addToolPolicy(async (call) =>
      call.taskId === 'allow'
        ? { kind: 'allow' }
        : call.taskId === 'ask'
          ? { kind: 'ask', requestId: 'approval-1', summary: 'Confirm network access' }
          : { kind: 'deny', reason: 'policy denied' },
    )
    const listener = context.listeners('tools/pre-execute')[0] as any
    const next = vi.fn(async () => ({ kind: 'allow' }))

    await expect(listener({ name: 'tool', arguments: { taskId: 'allow' } }, next)).resolves.toEqual({ kind: 'allow' })
    await expect(listener({ name: 'tool', arguments: { taskId: 'deny' } }, next)).resolves.toEqual({ kind: 'deny', reason: 'policy denied' })
    await expect(listener({ name: 'tool', arguments: { taskId: 'ask' } }, next)).resolves.toEqual({ kind: 'ask', reason: 'Confirm network access' })
    expect(next).toHaveBeenCalledOnce()
  })

  test('observes final tool results through the project call shape', () => {
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)
    const listener = vi.fn()
    bridge.observeToolResult(listener)
    const upstreamListener = context.listeners('tools/result')[0] as any

    upstreamListener(
      { name: 'data_worker_run', arguments: { taskId: 'task-1', stageId: 'S001', runId: 'run-1' } },
      { isError: false, value: { ok: true } },
    )

    expect(listener).toHaveBeenCalledWith(
      { toolName: 'data_worker_run', args: { taskId: 'task-1', stageId: 'S001', runId: 'run-1' }, taskId: 'task-1', stageId: 'S001', runId: 'run-1' },
      { isError: false, value: { ok: true } },
    )
  })
})
