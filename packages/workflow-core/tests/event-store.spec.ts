import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import type { WorkflowEvent } from '@data-analysis-agent/contracts'
import { EventStore } from '../src/event-store.js'


const roots: string[] = []


function taskRoot(): string {
  const root = mkdtempSync(path.resolve('try', 'workflow-event-store-'))
  roots.push(root)
  mkdirSync(path.join(root, 'work'), { recursive: true })
  return root
}


function event(
  eventId: string,
  type: WorkflowEvent['type'] = 'plan.proposed',
  occurredAt = '2026-08-16T01:00:00.000Z',
): WorkflowEvent {
  return {
    schemaVersion: '1.0',
    eventId,
    taskId: '20260816-events',
    runId: 'run-001',
    type,
    occurredAt,
    payload: {},
  }
}


async function collect(store: EventStore, taskId = '20260816-events'): Promise<WorkflowEvent[]> {
  const events: WorkflowEvent[] = []
  for await (const item of store.read(taskId)) events.push(item)
  return events
}


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})


describe('EventStore', () => {
  test('validates the current plan version under the append lock before accepting approval', async () => {
    const store = new EventStore(taskRoot())
    const plan = { schemaVersion: '1.0', taskId: '20260816-events', planVersion: 1, stages: [] }
    await store.appendBatch([
      { ...event('evt-1'), payload: { plan } },
      { ...event('evt-2', 'plan.revised'), payload: { plan: { ...plan, planVersion: 2 } } },
    ], { validateProjection: true })
    await expect(store.appendBatch([
      { ...event('evt-3', 'plan.approved'), payload: { requestId: 'plan:1', planVersion: 1, actor: 'user' } },
    ], { validateProjection: true })).rejects.toMatchObject({ code: 'WORKFLOW_PLAN_APPROVAL_STALE' })
    expect(await collect(store)).toHaveLength(2)
  })
  test('rejects an entire batch when a later event duplicates existing evidence', async () => {
    const store = new EventStore(taskRoot())
    await store.append(event('evt-1'))
    await expect(store.appendBatch([event('evt-2'), event('evt-1')])).rejects.toMatchObject({ code: 'EVENT_ID_DUPLICATE' })
    expect((await collect(store)).map(item => item.eventId)).toEqual(['evt-1'])
  })

  test('publishes all batch records together and rejects mixed task identities', async () => {
    const store = new EventStore(taskRoot())
    await store.appendBatch([event('evt-1'), event('evt-2')])
    await expect(store.appendBatch([event('evt-3'), { ...event('evt-4'), taskId: 'foreign' }]))
      .rejects.toMatchObject({ code: 'EVENT_TASK_ID_MISMATCH' })
    expect((await collect(store)).map(item => item.eventId)).toEqual(['evt-1', 'evt-2'])
  })
  test('preserves append order even when timestamps are out of order', async () => {
    const store = new EventStore(taskRoot())
    await store.append(event('evt-1', 'plan.proposed', '2026-08-16T02:00:00.000Z'))
    await store.append(event('evt-2', 'plan.approved', '2026-08-16T01:00:00.000Z'))

    expect((await collect(store)).map(item => item.eventId)).toEqual(['evt-1', 'evt-2'])
  })

  test('rejects duplicate event ids without appending a second line', async () => {
    const root = taskRoot()
    const store = new EventStore(root)
    await store.append(event('evt-1'))

    await expect(store.append(event('evt-1', 'plan.approved'))).rejects.toMatchObject({
      code: 'EVENT_ID_DUPLICATE',
    })
    expect(readFileSync(path.join(root, 'work', 'workflow', 'events.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
  })

  test('rejects unknown schemas before writing', async () => {
    const store = new EventStore(taskRoot())
    const unsupported = { ...event('evt-1'), schemaVersion: '2.0' } as unknown as WorkflowEvent

    await expect(store.append(unsupported)).rejects.toMatchObject({ code: 'CONTRACT_SCHEMA_INVALID' })
  })

  test('preserves a partial tail as evidence and blocks reads and future appends', async () => {
    const root = taskRoot()
    const store = new EventStore(root)
    await store.append(event('evt-1'))
    const logPath = path.join(root, 'work', 'workflow', 'events.jsonl')
    appendFileSync(logPath, '{"schemaVersion":"1.0","eventId":"partial', 'utf8')

    await expect(collect(store)).rejects.toMatchObject({ code: 'EVENT_LOG_CORRUPT' })
    await expect(store.append(event('evt-2'))).rejects.toMatchObject({ code: 'EVENT_LOG_CORRUPT' })
    expect(readFileSync(logPath, 'utf8')).toContain('"eventId":"partial')
  })

  test('allows only one concurrent append with the same event id', async () => {
    const root = taskRoot()
    const outcomes = await Promise.allSettled([
      new EventStore(root).append(event('evt-1')),
      new EventStore(root).append(event('evt-1')),
    ])

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1)
    expect(await collect(new EventStore(root))).toHaveLength(1)
  })
})
