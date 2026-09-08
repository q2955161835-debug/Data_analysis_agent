import { describe, expect, test } from 'vitest'

import { parseWorkflowPlan, type ArtifactRecord, type StageSpec, type WorkflowPlan } from '@data-analysis-agent/contracts'
import { CapabilityRegistry } from '../src/capability-registry.js'
import { assertReplanSafety, revisePlan } from '../src/replanner.js'
import type { CapabilityDescriptor, ReplanRequest } from '../src/types.js'


function capability(
  id: string,
  accepts: string[],
  produces: string[],
  operations = [`${id}.run`],
): CapabilityDescriptor {
  return {
    id,
    operations,
    requiredSkills: [],
    accepts,
    produces,
    defaultRisks: id === 'delivery' ? ['write'] : ['read'],
  }
}


function stage(
  id: string,
  capabilityId: string,
  outputPath: string,
  outputMedia: string,
  overrides: Partial<StageSpec> = {},
): StageSpec {
  return {
    id,
    capability: capabilityId,
    operation: `${capabilityId}.run`,
    dependsOn: [],
    skills: [],
    inputs: [],
    outputs: [{ path: outputPath, mediaType: outputMedia }],
    risks: ['read'],
    acceptance: [],
    ...overrides,
  }
}


function registry(...descriptors: CapabilityDescriptor[]): CapabilityRegistry {
  const result = new CapabilityRegistry()
  for (const descriptor of descriptors) result.register(descriptor)
  return result
}


function request(
  current: WorkflowPlan,
  evidencePath: string,
  evidenceMedia: string,
  reason: ReplanRequest['reason'] = 'new-evidence',
): ReplanRequest {
  return {
    current,
    completedStageIds: current.stages
      .filter(item => item.outputs.some(output => output.path === evidencePath))
      .map(item => item.id),
    reason,
    evidence: [{ path: evidencePath, mediaType: evidenceMedia, sha256: 'a'.repeat(64) }],
  }
}


describe('revisePlan', () => {
  test('switches acquisition → quality → acquisition when quality exposes a collection gap', () => {
    const current: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-acquisition-loop', planVersion: 1,
      stages: [
        stage('S001-acquisition', 'acquisition', 'work/raw.json', 'da/raw'),
        stage('S002-quality', 'quality', 'work/gap.json', 'da/acquisition-request', { dependsOn: ['S001-acquisition'] }),
      ],
    }
    const revised = revisePlan(
      request(current, 'work/gap.json', 'da/acquisition-request'),
      registry(capability('acquisition', ['da/acquisition-request'], ['da/raw'])),
    )

    expect(revised.stages.at(-1)).toMatchObject({
      id: 'S003-acquisition',
      capability: 'acquisition',
      dependsOn: ['S002-quality'],
    })
  })

  test('inserts quality repair before a pending statistics stage', () => {
    const current: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-quality-repair', planVersion: 1,
      stages: [stage('S001-statistics', 'statistics', 'work/stats.json', 'da/statistics', {
        inputs: [{ path: 'work/clean.json', mediaType: 'da/clean' }],
      })],
    }
    const revised = revisePlan(
      request(current, 'input/raw.json', 'da/raw'),
      registry(
        capability('quality', ['da/raw'], ['da/clean']),
        capability('statistics', ['da/clean'], ['da/statistics']),
      ),
    )

    expect(revised.stages.find(item => item.capability === 'quality')?.id).toBe('S002-quality')
    expect(revised.stages.find(item => item.capability === 'statistics')?.dependsOn).toEqual(['S002-quality'])
  })

  test('reuses a failed compatible quality stage instead of leaving a dead dependency', () => {
    const current: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-quality-retry', planVersion: 1,
      stages: [
        stage('S001-acquisition', 'acquisition', 'work/raw.json', 'da/raw'),
        stage('S002-quality', 'quality', 'work/clean.json', 'da/clean', {
          operation: 'quality.profile', dependsOn: ['S001-acquisition'],
          inputs: [{ path: 'work/raw.json', mediaType: 'da/raw' }],
        }),
        stage('S003-statistics', 'statistics', 'work/stats.json', 'da/statistics', {
          dependsOn: ['S002-quality'], inputs: [{ path: 'work/clean.json', mediaType: 'da/clean' }],
        }),
      ],
    }
    const workerEvidence: ArtifactRecord = {
      path: 'work/raw.json', mediaType: 'da/raw', sha256: 'a'.repeat(64),
      bytes: 12, createdAt: '2026-08-16T01:00:00.000Z',
    }
    const revised = revisePlan(
      {
        ...request(current, 'work/raw.json', 'da/raw', 'failed-assumption'),
        evidence: [workerEvidence],
      },
      registry(
        capability('quality', ['da/raw'], ['da/clean'], ['quality.profile', 'quality.clean']),
        capability('statistics', ['da/clean'], ['da/statistics']),
      ),
    )

    expect(revised.stages).toHaveLength(3)
    expect(revised.stages[1]).toMatchObject({
      id: 'S002-quality', operation: 'quality.clean', dependsOn: ['S001-acquisition'],
    })
    expect(revised.stages[2]?.dependsOn).toEqual(['S002-quality'])
    expect(revised.stages[1]?.inputs).toEqual([{
      path: 'work/raw.json', mediaType: 'da/raw', sha256: 'a'.repeat(64),
    }])
    expect(() => parseWorkflowPlan(revised)).not.toThrow()
  })

  test('routes failed econometrics evidence to the diagnostic-capable panel operation', () => {
    const current: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-econometrics-diagnostic', planVersion: 1,
      stages: [stage('S001-econometrics', 'econometrics', 'work/model.json', 'da/econometrics')],
    }
    const revised = revisePlan(
      request(current, 'work/diagnostic-request.json', 'da/econometrics-diagnostic-request', 'failed-assumption'),
      registry(capability(
        'econometrics',
        ['da/econometrics-diagnostic-request'],
        ['da/econometrics'],
        ['econometrics.panel', 'econometrics.did', 'econometrics.iv', 'econometrics.timeseries'],
      )),
    )

    expect(revised.stages.at(-1)?.operation).toBe('econometrics.panel')
  })

  test.each([
    {
      name: 'enterprise reuses a completed statistics artifact',
      current: {
        schemaVersion: '1.0', taskId: 'task-enterprise', planVersion: 1,
        stages: [stage('S001-statistics', 'statistics', 'work/stats.json', 'da/statistics')],
      } satisfies WorkflowPlan,
      descriptor: capability('enterprise', ['da/statistics'], ['da/enterprise']),
      evidencePath: 'work/stats.json',
      evidenceMedia: 'da/statistics',
      expectedCapability: 'enterprise',
      expectedDependency: 'S001-statistics',
    },
    {
      name: 'delivery backfills validation evidence before publishing',
      current: {
        schemaVersion: '1.0', taskId: 'task-validation-backfill', planVersion: 1,
        stages: [stage('S001-delivery', 'delivery', 'output/final/report.docx', 'da/final', {
          inputs: [{ path: 'work/validation.json', mediaType: 'da/validation' }],
          risks: ['write'],
        })],
      } satisfies WorkflowPlan,
      descriptor: capability('validation', ['da/candidate'], ['da/validation']),
      evidencePath: 'output/candidate/report.docx',
      evidenceMedia: 'da/candidate',
      expectedCapability: 'validation',
      expectedDependency: undefined,
    },
  ])('$name', ({ current, descriptor, evidencePath, evidenceMedia, expectedCapability, expectedDependency }) => {
    const revised = revisePlan(
      request(current, evidencePath, evidenceMedia),
      registry(descriptor, capability('delivery', ['da/validation'], ['da/final'])),
    )
    const inserted = revised.stages.find(item => item.capability === expectedCapability)
    expect(inserted).toBeDefined()
    if (expectedDependency !== undefined) expect(inserted?.dependsOn).toContain(expectedDependency)
    if (expectedCapability === 'validation') {
      expect(revised.stages.find(item => item.capability === 'delivery')?.dependsOn).toContain(inserted?.id)
    }
  })

  test('rejects proposed revisions that delete history, mutate outputs, or lower risk', () => {
    const previous: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-safety', planVersion: 1,
      stages: [stage('S001-delivery', 'delivery', 'output/candidate/report.docx', 'da/candidate', {
        risks: ['write', 'network'],
      })],
    }
    const deleted: WorkflowPlan = { ...previous, planVersion: 2, stages: [] }
    const outputChanged: WorkflowPlan = {
      ...previous,
      planVersion: 2,
      stages: [{ ...previous.stages[0]!, outputs: [{ path: 'output/replaced.docx', mediaType: 'da/candidate' }] }],
    }
    const riskLowered: WorkflowPlan = {
      ...previous,
      planVersion: 2,
      stages: [{ ...previous.stages[0]!, risks: ['write'] }],
    }

    expect(() => assertReplanSafety(previous, deleted, ['S001-delivery'])).toThrowError(
      expect.objectContaining({ code: 'REPLAN_HISTORY_REMOVED' }),
    )
    expect(() => assertReplanSafety(previous, outputChanged, [])).toThrowError(
      expect.objectContaining({ code: 'REPLAN_OUTPUT_MUTATED' }),
    )
    expect(() => assertReplanSafety(previous, riskLowered, [])).toThrowError(
      expect.objectContaining({ code: 'REPLAN_RISK_DOWNGRADED' }),
    )
  })

  test('compares stage declarations by JSON value rather than object key order', () => {
    const priorStage = stage('S001-quality', 'quality', 'work/quality.json', 'da/quality')
    const previous: WorkflowPlan = {
      schemaVersion: '1.0', taskId: 'task-key-order', planVersion: 1, stages: [priorStage],
    }
    const reordered = Object.fromEntries(Object.entries(priorStage).reverse()) as typeof priorStage
    reordered.outputs = priorStage.outputs.map(output => ({ mediaType: output.mediaType, path: output.path }))
    const revised: WorkflowPlan = { ...previous, planVersion: 2, stages: [reordered] }
    expect(() => assertReplanSafety(previous, revised, ['S001-quality'])).not.toThrow()
    revised.stages[0]!.outputs[0]!.mediaType = 'da/changed'
    expect(() => assertReplanSafety(previous, revised, []))
      .toThrowError(expect.objectContaining({ code: 'REPLAN_OUTPUT_MUTATED' }))
  })
})
