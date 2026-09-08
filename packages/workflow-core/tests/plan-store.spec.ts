import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import type { WorkflowPlan } from '@data-analysis-agent/contracts'
import { PlanStore } from '../src/plan-store.js'


const roots: string[] = []


function taskRoot(): string {
  const root = mkdtempSync(path.resolve('try', 'workflow-plan-store-'))
  roots.push(root)
  mkdirSync(path.join(root, 'work'), { recursive: true })
  return root
}


function plan(planVersion: number): WorkflowPlan {
  return {
    schemaVersion: '1.0',
    taskId: '20260816-plan-store',
    planVersion,
    stages: [],
  }
}


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})


describe('PlanStore', () => {
  test('restores the previous plan when its event evidence cannot be committed', async () => {
    const store = new PlanStore(taskRoot())
    const failEvidence = async () => { throw new Error('injected evidence failure') }
    await expect(store.append(plan(1), 'initial', failEvidence)).rejects.toMatchObject({ code: 'PLAN_STORE_WRITE_FAILED' })
    expect(await store.history('20260816-plan-store')).toEqual([])
    await store.append(plan(1), 'initial')
    await expect(store.append(plan(2), 'revision', failEvidence)).rejects.toMatchObject({ code: 'PLAN_STORE_WRITE_FAILED' })
    expect(await store.latest('20260816-plan-store')).toEqual(plan(1))
    expect(await store.history('20260816-plan-store')).toEqual([plan(1)])
  })
  test('appends monotonic versions, preserves history, and atomically updates current', async () => {
    const root = taskRoot()
    const store = new PlanStore(root)

    await store.append(plan(1), 'initial proposal')
    await store.append(plan(2), 'new evidence')

    await expect(store.latest('20260816-plan-store')).resolves.toEqual(plan(2))
    await expect(store.history('20260816-plan-store')).resolves.toEqual([plan(1), plan(2)])
    const planRoot = path.join(root, 'work', 'workflow', 'plans')
    expect(readdirSync(planRoot).sort()).toEqual(['current.json', 'plan-v001.json', 'plan-v002.json'])
    const stored = JSON.parse(readFileSync(path.join(planRoot, 'plan-v002.json'), 'utf8'))
    expect(stored.reason).toBe('new evidence')
    expect(stored.plan).toEqual(plan(2))
    expect(readdirSync(planRoot).some(name => name.endsWith('.tmp'))).toBe(false)
  })

  test('rejects non-monotonic versions without overwriting history', async () => {
    const root = taskRoot()
    const store = new PlanStore(root)
    await store.append(plan(1), 'initial')

    await expect(store.append(plan(1), 'overwrite')).rejects.toMatchObject({ code: 'PLAN_VERSION_CONFLICT' })
    await expect(store.append(plan(3), 'skip')).rejects.toMatchObject({ code: 'PLAN_VERSION_CONFLICT' })
    await expect(store.history('20260816-plan-store')).resolves.toEqual([plan(1)])
  })

  test('allows only one concurrent append for the same next version', async () => {
    const root = taskRoot()
    const first = new PlanStore(root)
    const second = new PlanStore(root)

    const outcomes = await Promise.allSettled([
      first.append(plan(1), 'writer one'),
      second.append(plan(1), 'writer two'),
    ])

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1)
    await expect(first.history('20260816-plan-store')).resolves.toEqual([plan(1)])
  })

  test('rejects task-id mismatches and leaves no partial files', async () => {
    const root = taskRoot()
    const store = new PlanStore(root)
    await store.append(plan(1), 'initial')

    await expect(store.latest('20260816-other')).rejects.toMatchObject({ code: 'PLAN_TASK_ID_MISMATCH' })
    expect(existsSync(path.join(root, 'work', 'workflow', 'plans', 'plan-v002.json'))).toBe(false)
  })
})
