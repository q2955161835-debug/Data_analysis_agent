import { describe, expect, test } from 'vitest'

import type { WorkflowPlan } from '@data-analysis-agent/contracts'
import { nextRunnableStages } from '../src/router.js'
import type { WorkflowState } from '../src/state.js'


const plan: WorkflowPlan = {
  schemaVersion: '1.0',
  taskId: '20260816-router',
  planVersion: 2,
  stages: [
    {
      id: 'S001-quality', capability: 'quality', operation: 'quality.run', dependsOn: [], skills: [], inputs: [], outputs: [], risks: ['read'], acceptance: [],
    },
    {
      id: 'S002-statistics', capability: 'statistics', operation: 'statistics.run', dependsOn: ['S001-quality'], skills: [], inputs: [], outputs: [], risks: ['read'], acceptance: [],
    },
    {
      id: 'S003-delivery-a', capability: 'delivery', operation: 'delivery.a', dependsOn: ['S001-quality'], skills: [], inputs: [], outputs: [], risks: ['write'], acceptance: [],
    },
    {
      id: 'S004-delivery-b', capability: 'delivery', operation: 'delivery.b', dependsOn: ['S001-quality'], skills: [], inputs: [], outputs: [], risks: ['destructive'], acceptance: [],
    },
  ],
}


function state(planApproved: boolean): WorkflowState {
  return {
    taskId: plan.taskId,
    planVersion: plan.planVersion,
    stages: {
      'S001-quality': { status: 'completed', attempts: 1 },
      'S002-statistics': { status: 'pending', attempts: 0 },
      'S003-delivery-a': { status: 'pending', attempts: 0 },
      'S004-delivery-b': { status: 'pending', attempts: 0 },
    },
    approvals: planApproved
      ? { 'plan:2': { decision: 'approved', actor: 'user', occurredAt: '2026-08-16T01:00:00.000Z' } }
      : {},
    artifacts: [],
  }
}


describe('nextRunnableStages', () => {
  test('returns nothing before the current plan is approved', () => {
    expect(nextRunnableStages(plan, state(false))).toEqual([])
  })

  test('returns dependency-ready stages while serializing mutating work', () => {
    expect(nextRunnableStages(plan, state(true)).map(stage => stage.id)).toEqual([
      'S003-delivery-a',
      'S002-statistics',
    ])
  })

  test('rejects plan/state identity drift', () => {
    expect(() => nextRunnableStages(plan, { ...state(true), planVersion: 1 })).toThrowError(
      expect.objectContaining({ code: 'WORKFLOW_STATE_PLAN_MISMATCH' }),
    )
  })
})
