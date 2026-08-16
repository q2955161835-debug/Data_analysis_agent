import { describe, expect, test } from 'vitest'

import {
  ContractValidationError,
  parseWorkerResponse,
  parseWorkflowPlan,
  workerResponseSchema,
  workflowPlanSchema,
} from '../../packages/contracts/src/index.js'

const validStage = {
  id: 'S001-quality',
  capability: 'quality',
  operation: 'quality.profile',
  dependsOn: [],
  skills: ['data-quality-provenance'],
  inputs: [{ path: 'input/data.csv', mediaType: 'text/csv' }],
  outputs: [{ path: 'work/stages/S001-quality/profile.json', mediaType: 'application/json' }],
  risks: ['read'],
  acceptance: [{ id: 'quality-json', description: 'Quality JSON is valid' }],
}

function validPlan() {
  return {
    schemaVersion: '1.0',
    taskId: '20260816-smoke',
    planVersion: 1,
    stages: [validStage],
  }
}

describe('workflow plan contract', () => {
  test('rejects an unknown risk class', () => {
    const input = validPlan()
    input.stages = [{ ...validStage, risks: ['completed'] }]

    expect(() => parseWorkflowPlan(input)).toThrowError(
      expect.objectContaining<Partial<ContractValidationError>>({ code: 'CONTRACT_SCHEMA_INVALID' }),
    )
  })

  test.each(['C:/secrets/data.csv', '/etc/passwd', '../outside.csv'])(
    'rejects artifact paths outside taskRoot: %s',
    (path) => {
      const input = validPlan()
      input.stages = [{ ...validStage, inputs: [{ path, mediaType: 'text/csv' }] }]

      expect(() => parseWorkflowPlan(input)).toThrowError(
        expect.objectContaining<Partial<ContractValidationError>>({ code: 'CONTRACT_PATH_INVALID' }),
      )
    },
  )

  test('rejects a dependency cycle', () => {
    const input = validPlan()
    input.stages = [
      { ...validStage, id: 'S001', dependsOn: ['S002'] },
      { ...validStage, id: 'S002', dependsOn: ['S001'] },
    ]

    expect(() => parseWorkflowPlan(input)).toThrowError(
      expect.objectContaining<Partial<ContractValidationError>>({ code: 'WORKFLOW_DEPENDENCY_CYCLE' }),
    )
  })

  test('publishes strict JSON Schemas', () => {
    expect(workflowPlanSchema.additionalProperties).toBe(false)
    expect(workerResponseSchema.additionalProperties).toBe(false)
  })
})

describe('worker response contract', () => {
  test('rejects an invalid response status', () => {
    const response = {
      schemaVersion: '1.0',
      status: 'completed',
      artifacts: [],
      warnings: [],
      metrics: { elapsedMs: 3 },
    }

    expect(() => parseWorkerResponse(response)).toThrowError(
      expect.objectContaining<Partial<ContractValidationError>>({ code: 'CONTRACT_SCHEMA_INVALID' }),
    )
  })

  test('rejects an ok response whose artifact lacks sha256', () => {
    const response = {
      schemaVersion: '1.0',
      status: 'ok',
      artifacts: [
        {
          path: 'work/stages/S001-quality/profile.json',
          mediaType: 'application/json',
          bytes: 42,
          createdAt: '2026-08-16T00:00:00.000Z',
        },
      ],
      warnings: [],
      metrics: { elapsedMs: 3 },
    }

    expect(() => parseWorkerResponse(response)).toThrowError(
      expect.objectContaining<Partial<ContractValidationError>>({ code: 'CONTRACT_SCHEMA_INVALID' }),
    )
  })
})
