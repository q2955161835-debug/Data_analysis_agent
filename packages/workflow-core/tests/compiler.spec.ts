import { describe, expect, test } from 'vitest'

import { compilePlan } from '../src/compiler.js'
import type { CapabilityDescriptor, RequirementSpec } from '../src/types.js'


const requirement: RequirementSpec = {
  taskId: '20260816-integrated',
  objective: '清洗数据、完成统计分析并交付报告',
  availableInputs: [{ path: 'input/source.json', mediaType: 'application/vnd.da.raw+json' }],
  requestedOutputs: [{ path: 'output/candidate/report.docx', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }],
  constraints: ['离线执行'],
  acceptance: [{ id: 'A1', description: '报告可打开' }],
}


const capabilities: CapabilityDescriptor[] = [
  {
    id: 'delivery',
    operations: ['delivery.docx'],
    requiredSkills: ['deliverable-production'],
    accepts: ['application/vnd.da.analysis+json'],
    produces: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    defaultRisks: ['write'],
  },
  {
    id: 'statistics',
    operations: ['statistics.describe'],
    requiredSkills: ['statistical-analysis'],
    accepts: ['application/vnd.da.clean+json'],
    produces: ['application/vnd.da.analysis+json'],
    defaultRisks: ['read'],
  },
  {
    id: 'quality',
    operations: ['quality.profile'],
    requiredSkills: ['data-quality-provenance'],
    accepts: ['application/vnd.da.raw+json'],
    produces: ['application/vnd.da.clean+json'],
    defaultRisks: ['read'],
  },
]


describe('compilePlan', () => {
  test('builds a deterministic topologically sorted stage DAG', () => {
    const compiled = compilePlan(requirement, capabilities)
    const reversed = compilePlan(requirement, [...capabilities].reverse())

    expect(compiled).toEqual(reversed)
    expect(compiled.planVersion).toBe(1)
    expect(compiled.stages.map(stage => stage.id)).toEqual([
      'S001-quality',
      'S002-statistics',
      'S003-delivery',
    ])
    expect(compiled.stages.map(stage => stage.dependsOn)).toEqual([
      [],
      ['S001-quality'],
      ['S002-statistics'],
    ])
    expect(compiled.stages[2]?.outputs).toEqual(requirement.requestedOutputs)
    expect(compiled.stages[2]?.acceptance).toEqual(requirement.acceptance)
    expect(new Set(compiled.stages.flatMap(stage => stage.outputs.map(output => output.path))).size).toBe(
      compiled.stages.flatMap(stage => stage.outputs).length,
    )
  })

  test('chooses the shortest compatible route and breaks equal routes by capability id', () => {
    const alternatives: CapabilityDescriptor[] = [
      ...capabilities,
      {
        id: 'z-direct-delivery',
        operations: ['delivery.direct'],
        requiredSkills: [],
        accepts: ['application/vnd.da.raw+json'],
        produces: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        defaultRisks: ['write'],
      },
      {
        id: 'a-direct-delivery',
        operations: ['delivery.direct'],
        requiredSkills: [],
        accepts: ['application/vnd.da.raw+json'],
        produces: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        defaultRisks: ['write'],
      },
    ]

    expect(compilePlan(requirement, alternatives).stages.map(stage => stage.capability)).toEqual([
      'a-direct-delivery',
    ])
  })

  test('rejects unreachable requested outputs', () => {
    expect(() => compilePlan(requirement, capabilities.filter(item => item.id !== 'delivery'))).toThrowError(
      expect.objectContaining({ code: 'PLAN_OUTPUT_UNREACHABLE' }),
    )
  })

  test('rejects duplicate capability ids before planning', () => {
    expect(() => compilePlan(requirement, [...capabilities, capabilities[0]!])).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_ID_DUPLICATE' }),
    )
  })
})
