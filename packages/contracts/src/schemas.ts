import path from 'node:path'

import { Ajv, type ErrorObject, type JSONSchemaType, type ValidateFunction } from 'ajv'

import type { ArtifactRef, WorkflowPlan } from './workflow.js'
import type { WorkflowEvent } from './events.js'
import type { WorkerRequest, WorkerResponse } from './worker.js'


const artifactRefSchema: JSONSchemaType<ArtifactRef> = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: {
    path: { type: 'string', minLength: 1 },
    sha256: { type: 'string', nullable: true, pattern: '^[a-f0-9]{64}$' },
    mediaType: { type: 'string', nullable: true, minLength: 1 },
  },
}

export const workflowPlanSchema: JSONSchemaType<WorkflowPlan> = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'taskId', 'planVersion', 'stages'],
  properties: {
    schemaVersion: { type: 'string', const: '1.0' },
    taskId: { type: 'string', minLength: 1 },
    planVersion: { type: 'integer', minimum: 1 },
    stages: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'capability',
          'operation',
          'dependsOn',
          'skills',
          'inputs',
          'outputs',
          'risks',
          'acceptance',
        ],
        properties: {
          id: { type: 'string', minLength: 1 },
          capability: { type: 'string', minLength: 1 },
          operation: { type: 'string', minLength: 1 },
          dependsOn: { type: 'array', items: { type: 'string', minLength: 1 } },
          skills: { type: 'array', items: { type: 'string', minLength: 1 } },
          inputs: { type: 'array', items: artifactRefSchema },
          outputs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['path', 'mediaType'],
              properties: {
                path: { type: 'string', minLength: 1 },
                mediaType: { type: 'string', minLength: 1 },
              },
            },
          },
          risks: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['read', 'write', 'network', 'destructive', 'external_code'],
            },
          },
          acceptance: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'description'],
              properties: {
                id: { type: 'string', minLength: 1 },
                description: { type: 'string', minLength: 1 },
                command: { type: 'string', nullable: true, minLength: 1 },
              },
            },
          },
        },
      },
    },
  },
}

export const workflowEventSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'eventId', 'taskId', 'runId', 'type', 'occurredAt', 'payload'],
  properties: {
    schemaVersion: { type: 'string', const: '1.0' },
    eventId: { type: 'string', minLength: 1 },
    taskId: { type: 'string', minLength: 1 },
    runId: { type: 'string', minLength: 1 },
    stageId: { type: 'string', nullable: true, minLength: 1 },
    type: {
      type: 'string',
      enum: [
        'plan.proposed',
        'plan.approved',
        'plan.revised',
        'stage.started',
        'stage.completed',
        'stage.blocked',
        'stage.failed',
        'stage.cancelled',
        'stage.retry-requested',
        'tool.requested',
        'tool.approved',
        'tool.denied',
        'artifact.published',
        'delivery.approved',
      ],
    },
    occurredAt: { type: 'string', minLength: 1 },
    payload: { type: 'object', required: [], additionalProperties: true },
  },
} as const

const workerIssueSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'message', 'retryable'],
  properties: {
    code: { type: 'string', minLength: 1 },
    message: { type: 'string', minLength: 1 },
    retryable: { type: 'boolean' },
    details: { type: 'object', nullable: true, required: [], additionalProperties: true },
  },
} as const

export const workerRequestSchema: JSONSchemaType<WorkerRequest> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'taskRoot',
    'stageId',
    'runId',
    'capability',
    'operation',
    'inputs',
    'parameters',
    'outputDir',
    'limits',
  ],
  properties: {
    schemaVersion: { type: 'string', const: '1.0' },
    taskRoot: { type: 'string', minLength: 1 },
    stageId: { type: 'string', minLength: 1 },
    runId: { type: 'string', minLength: 1 },
    capability: { type: 'string', minLength: 1 },
    operation: { type: 'string', minLength: 1 },
    inputs: { type: 'array', items: artifactRefSchema },
    parameters: { type: 'object', required: [], additionalProperties: true },
    outputDir: { type: 'string', minLength: 1 },
    limits: {
      type: 'object',
      additionalProperties: false,
      required: ['timeoutSeconds', 'maxOutputBytes'],
      properties: {
        timeoutSeconds: { type: 'integer', minimum: 1 },
        maxOutputBytes: { type: 'integer', minimum: 1 },
        maxMemoryBytes: { type: 'integer', nullable: true, not: { type: 'null' }, minimum: 67108864, maximum: 8589934592 },
      },
    },
  },
}

export const workerResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'status', 'artifacts', 'warnings', 'metrics'],
  properties: {
    schemaVersion: { type: 'string', const: '1.0' },
    status: { type: 'string', enum: ['ok', 'blocked', 'error'] },
    artifacts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'sha256', 'bytes', 'createdAt'],
        properties: {
          path: { type: 'string', minLength: 1 },
          sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          mediaType: { type: 'string', nullable: true, minLength: 1 },
          bytes: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', minLength: 1 },
        },
      },
    },
    warnings: { type: 'array', items: workerIssueSchema },
    error: { ...workerIssueSchema, nullable: true },
    metrics: {
      type: 'object',
      additionalProperties: false,
      required: ['elapsedMs'],
      properties: {
        elapsedMs: { type: 'integer', minimum: 0 },
        rowsRead: { type: 'integer', nullable: true, minimum: 0 },
        rowsWritten: { type: 'integer', nullable: true, minimum: 0 },
      },
    },
  },
} as const

export class ContractValidationError extends Error {
  constructor(
    readonly code: 'CONTRACT_SCHEMA_INVALID' | 'CONTRACT_PATH_INVALID' | 'WORKFLOW_DEPENDENCY_CYCLE',
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ContractValidationError'
  }
}

const ajv = new Ajv({ allErrors: true, strict: true })
const validateWorkflow = ajv.compile(workflowPlanSchema)
const validateWorkflowEvent = ajv.compile<WorkflowEvent>(workflowEventSchema)
const validateWorkerRequest = ajv.compile(workerRequestSchema)
const validateWorkerResponse = ajv.compile<WorkerResponse>(workerResponseSchema)

function schemaError(errors: ErrorObject[] | null | undefined): never {
  throw new ContractValidationError('CONTRACT_SCHEMA_INVALID', 'Contract schema validation failed', errors ?? [])
}

function assertSchema<T>(validator: ValidateFunction<T>, value: unknown): asserts value is T {
  if (!validator(value)) schemaError(validator.errors)
}

export function assertRelativeArtifactPath(value: string): void {
  const segments = value.split(/[\\/]/u)
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || segments.includes('..')) {
    throw new ContractValidationError('CONTRACT_PATH_INVALID', `Artifact path must stay inside taskRoot: ${value}`)
  }
}

function assertPlanPaths(plan: WorkflowPlan): void {
  for (const stage of plan.stages) {
    for (const artifact of stage.inputs) assertRelativeArtifactPath(artifact.path)
    for (const artifact of stage.outputs) assertRelativeArtifactPath(artifact.path)
  }
}

function assertAcyclic(plan: WorkflowPlan): void {
  const dependencies = new Map(plan.stages.map((stage) => [stage.id, stage.dependsOn]))
  const visiting = new Set<string>()
  const visited = new Set<string>()

  const visit = (id: string): void => {
    if (visiting.has(id)) {
      throw new ContractValidationError('WORKFLOW_DEPENDENCY_CYCLE', `Workflow dependency cycle includes ${id}`)
    }
    if (visited.has(id)) return
    visiting.add(id)
    for (const dependency of dependencies.get(id) ?? []) visit(dependency)
    visiting.delete(id)
    visited.add(id)
  }

  for (const stage of plan.stages) visit(stage.id)
}

export function parseWorkflowPlan(value: unknown): WorkflowPlan {
  assertSchema(validateWorkflow, value)
  assertPlanPaths(value)
  assertAcyclic(value)
  return value
}

export function parseWorkflowEvent(value: unknown): WorkflowEvent {
  assertSchema(validateWorkflowEvent, value)
  const timestamp = new Date(value.occurredAt)
  if (Number.isNaN(timestamp.getTime()) || timestamp.toISOString() !== value.occurredAt) {
    throw new ContractValidationError(
      'CONTRACT_SCHEMA_INVALID',
      'Workflow event occurredAt must be a canonical UTC ISO-8601 timestamp',
    )
  }
  return value
}

export function parseWorkerRequest(value: unknown): WorkerRequest {
  assertSchema(validateWorkerRequest, value)
  for (const artifact of value.inputs) assertRelativeArtifactPath(artifact.path)
  assertRelativeArtifactPath(value.outputDir)
  return value
}

export function parseWorkerResponse(value: unknown): WorkerResponse {
  assertSchema(validateWorkerResponse, value)
  for (const artifact of value.artifacts) assertRelativeArtifactPath(artifact.path)
  return value
}
