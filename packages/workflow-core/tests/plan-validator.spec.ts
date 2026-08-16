import { describe, expect, test } from 'vitest'

import type { CapabilityDescriptor } from '../src/types.js'
import { validatePlan } from '../src/plan-validator.js'
import type { StageSpec, WorkflowPlan } from '@data-analysis-agent/contracts'


const capabilities: CapabilityDescriptor[] = [
  {
    id: 'quality',
    operations: ['quality.run'],
    requiredSkills: [],
    accepts: ['application/vnd.da.raw+json'],
    produces: ['application/vnd.da.clean+json'],
    defaultRisks: ['read'],
  },
  {
    id: 'statistics',
    operations: ['statistics.run'],
    requiredSkills: [],
    accepts: ['application/vnd.da.clean+json'],
    produces: ['application/vnd.da.analysis+json'],
    defaultRisks: ['read'],
  },
]


function stage(id: string, capability: string, overrides: Partial<StageSpec> = {}): StageSpec {
  return {
    id,
    capability,
    operation: `${capability}.run`,
    dependsOn: [],
    skills: [],
    inputs: [],
    outputs: [],
    risks: ['read'],
    acceptance: [],
    ...overrides,
  }
}


function plan(stages: StageSpec[]): WorkflowPlan {
  return { schemaVersion: '1.0', taskId: '20260816-validator', planVersion: 1, stages }
}


describe('validatePlan', () => {
  test('accepts an acyclic plan whose dependencies and capabilities exist', () => {
    expect(() => validatePlan(plan([
      stage('S001-quality', 'quality'),
      stage('S002-statistics', 'statistics', { dependsOn: ['S001-quality'] }),
    ]), capabilities)).not.toThrow()
  })

  test.each([
    {
      name: 'duplicate stage ids',
      stages: [stage('S001-quality', 'quality'), stage('S001-quality', 'statistics')],
      code: 'PLAN_STAGE_ID_DUPLICATE',
    },
    {
      name: 'missing dependencies',
      stages: [stage('S001-quality', 'quality', { dependsOn: ['S999-missing'] })],
      code: 'PLAN_DEPENDENCY_UNKNOWN',
    },
    {
      name: 'cycles',
      stages: [
        stage('S001-quality', 'quality', { dependsOn: ['S002-statistics'] }),
        stage('S002-statistics', 'statistics', { dependsOn: ['S001-quality'] }),
      ],
      code: 'PLAN_DEPENDENCY_CYCLE',
    },
    {
      name: 'duplicate output paths',
      stages: [
        stage('S001-quality', 'quality', { outputs: [{ path: 'work/shared.json', mediaType: 'application/json' }] }),
        stage('S002-statistics', 'statistics', { outputs: [{ path: 'work/shared.json', mediaType: 'application/json' }] }),
      ],
      code: 'PLAN_OUTPUT_PATH_DUPLICATE',
    },
    {
      name: 'unknown capabilities',
      stages: [stage('S001-mystery', 'mystery')],
      code: 'PLAN_CAPABILITY_UNKNOWN',
    },
  ])('rejects $name', ({ stages, code }) => {
    expect(() => validatePlan(plan(stages), capabilities)).toThrowError(expect.objectContaining({ code }))
  })

  test.each([
    'C:\\outside\\result.json',
    '/outside/result.json',
    '../outside/result.json',
    'work/../outside/result.json',
  ])('rejects unsafe output path %s', (outputPath) => {
    const invalid = plan([
      stage('S001-quality', 'quality', { outputs: [{ path: outputPath, mediaType: 'application/json' }] }),
    ])

    expect(() => validatePlan(invalid, capabilities)).toThrowError(
      expect.objectContaining({ code: 'PLAN_OUTPUT_PATH_INVALID' }),
    )
  })
})
