import { describe, expect, test } from 'vitest'

import { compileOperationPlan } from '../src/operation-compiler.js'
import type { OperationRouteDescriptor, RequirementSpec } from '../src/types.js'


const requirement: RequirementSpec = {
  taskId: '20260816-operation-route',
  objective: '从分析结果生成候选、独立验证并发布',
  availableInputs: [{ path: 'work/analysis.json', mediaType: 'application/vnd.da.analysis+json' }],
  requestedOutputs: [{ path: 'output/final/v001', mediaType: 'application/vnd.da.final-artifact' }],
  constraints: [],
  acceptance: [{ id: 'A1', description: '最终文件只在验证和批准后发布' }],
}


const operations: OperationRouteDescriptor[] = [
  {
    capability: 'delivery',
    operation: 'delivery.publish',
    execution: 'harness-tool',
    requiredSkills: ['deliverable-production'],
    accepts: ['application/vnd.da.validation+json'],
    produces: ['application/vnd.da.final-artifact'],
    defaultRisks: ['write'],
  },
  {
    capability: 'validation',
    operation: 'validation.verify',
    execution: 'worker',
    requiredSkills: ['delivery-validation'],
    accepts: ['application/vnd.da.candidate-manifest+json'],
    produces: ['application/vnd.da.validation+json'],
    defaultRisks: ['read', 'external_code'],
  },
  {
    capability: 'delivery',
    operation: 'delivery.package',
    execution: 'worker',
    requiredSkills: ['deliverable-production'],
    accepts: ['application/vnd.da.analysis+json'],
    produces: ['application/vnd.da.candidate-manifest+json'],
    defaultRisks: ['write', 'external_code'],
  },
]


describe('compileOperationPlan', () => {
  test('compiles candidate, validation and publish as distinct operation stages', () => {
    const compiled = compileOperationPlan(requirement, operations)
    const reversed = compileOperationPlan(requirement, [...operations].reverse())

    expect(compiled).toEqual(reversed)
    expect(compiled.stages.map(stage => [stage.capability, stage.operation])).toEqual([
      ['delivery', 'delivery.package'],
      ['validation', 'validation.verify'],
      ['delivery', 'delivery.publish'],
    ])
    expect(compiled.stages.map(stage => stage.dependsOn)).toEqual([
      [],
      ['S001-delivery-delivery-package'],
      ['S002-validation-validation-verify'],
    ])
    expect(compiled.stages.at(-1)?.outputs).toEqual(requirement.requestedOutputs)
    expect(compiled.stages.at(-1)?.acceptance).toEqual(requirement.acceptance)
  })

  test('does not allow final publication when validation is absent', () => {
    expect(() => compileOperationPlan(
      requirement,
      operations.filter(item => item.operation !== 'validation.verify'),
    )).toThrowError(expect.objectContaining({ code: 'PLAN_OUTPUT_UNREACHABLE' }))
  })

  test('rejects duplicate capability and operation keys', () => {
    expect(() => compileOperationPlan(requirement, [...operations, operations[0]!])).toThrowError(
      expect.objectContaining({ code: 'OPERATION_KEY_DUPLICATE' }),
    )
  })

  test('cannot select an operation that is not present in the executable catalog', () => {
    const plannedOnlyOutput = {
      ...requirement,
      requestedOutputs: [{ path: 'work/planned.json', mediaType: 'application/vnd.da.planned-only+json' }],
    }

    expect(() => compileOperationPlan(plannedOnlyOutput, operations)).toThrowError(
      expect.objectContaining({ code: 'PLAN_OUTPUT_UNREACHABLE' }),
    )
  })
})
