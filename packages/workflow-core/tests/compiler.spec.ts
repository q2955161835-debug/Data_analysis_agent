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
    operations: ['statistics.descriptive'],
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

  test('reuses explicitly requested intermediate outputs across a multi-target route', () => {
    const multiTargetRequirement: RequirementSpec = {
      ...requirement,
      requestedOutputs: [
        { path: 'work/statistics.json', mediaType: 'application/vnd.da.statistics+json' },
        { path: 'work/enterprise.json', mediaType: 'application/vnd.da.enterprise-analysis+json' },
        { path: 'output/final/report.bin', mediaType: 'application/vnd.da.final-artifact' },
      ],
    }
    const multiTargetCapabilities: CapabilityDescriptor[] = [
      {
        id: 'acquisition', operations: ['acquisition.collect'], requiredSkills: [],
        accepts: ['application/vnd.da.raw+json'], produces: ['application/vnd.da.dataset+json'], defaultRisks: ['read'],
      },
      {
        id: 'quality', operations: ['quality.profile'], requiredSkills: [],
        accepts: ['application/vnd.da.dataset+json'], produces: ['application/vnd.da.clean-dataset+json'], defaultRisks: ['read'],
      },
      {
        id: 'statistics', operations: ['statistics.descriptive'], requiredSkills: [],
        accepts: ['application/vnd.da.clean-dataset+json'], produces: ['application/vnd.da.statistics+json'], defaultRisks: ['read'],
      },
      {
        id: 'econometrics', operations: ['econometrics.panel'], requiredSkills: [],
        accepts: ['application/vnd.da.clean-dataset+json'], produces: ['application/vnd.da.econometrics+json'], defaultRisks: ['read'],
      },
      {
        id: 'enterprise', operations: ['enterprise.analyze'], requiredSkills: [],
        accepts: ['application/vnd.da.statistics+json', 'application/vnd.da.econometrics+json'],
        produces: ['application/vnd.da.enterprise-analysis+json'], defaultRisks: ['read'],
      },
      {
        id: 'validation', operations: ['validation.verify'], requiredSkills: [],
        accepts: ['application/vnd.da.enterprise-analysis+json'], produces: ['application/vnd.da.validation+json'], defaultRisks: ['read'],
      },
      {
        id: 'delivery', operations: ['delivery.publish'], requiredSkills: [],
        accepts: ['application/vnd.da.validation+json'], produces: ['application/vnd.da.final-artifact'], defaultRisks: ['write'],
      },
    ]

    const compiled = compilePlan(multiTargetRequirement, multiTargetCapabilities)

    expect(compiled.stages.map(stage => stage.capability)).toEqual([
      'acquisition', 'quality', 'statistics', 'enterprise', 'validation', 'delivery',
    ])
    expect(compiled.stages.map(stage => stage.dependsOn)).toEqual([
      [], ['S001-acquisition'], ['S002-quality'], ['S003-statistics'], ['S004-enterprise'], ['S005-validation'],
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
