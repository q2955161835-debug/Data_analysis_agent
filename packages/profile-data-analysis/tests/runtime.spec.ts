import path from 'node:path'

import { describe, expect, test, vi } from 'vitest'

import { apply } from '../src/index.js'
import { createFakeProfileContext } from './offline-fixture.js'


describe('Data Analysis Profile runtime assembly', () => {
  test('mounts real guards, policy, tools, workflow state, and runtime observers', async () => {
    const context = createFakeProfileContext()
    const dispose = await apply(context)

    expect(context.tools.catalog.map(tool => tool.name)).toEqual([
      'worker_run', 'scraping_run', 'delivery_publish',
    ])
    expect(context.tools.guards).toHaveLength(1)
    expect(context.handlers.get('tools/pre-execute')).toHaveLength(1)
    expect(context.handlers.get('tools/result')?.length).toBeGreaterThanOrEqual(2)
    expect(context.handlers.get('session/event')).toHaveLength(1)

    const taskId = '20260816-offline'
    const execution = {
      name: 'worker_run',
      arguments: {
        taskId,
        taskRoot: path.join(context.dataAnalysis.workspaceRoot, 'tasks', taskId),
        stageId: 'stage-1',
        runId: 'run-1',
      },
    }
    const policy = context.handlers.get('tools/pre-execute')?.[0]
    await expect(policy?.(execution, async () => ({ kind: 'ran' }))).resolves.toEqual({
      kind: 'deny', reason: 'POLICY_WORKFLOW_STATE_UNAVAILABLE',
    })

    dispose()
    expect(context.tools.catalog).toEqual([])
    expect(context.tools.guards).toEqual([])
    expect(context.handlers.get('tools/pre-execute')).toEqual([])
    expect(context.handlers.get('tools/result')).toEqual([])
    expect(context.handlers.get('session/event')).toEqual([])
    expect(context.systemPrompt.sections).toEqual([])
  })

  test('fails closed when no explicit workspace root is configured', async () => {
    vi.stubEnv('DA_WORKSPACE_ROOT', '')
    const context = createFakeProfileContext()
    context.dataAnalysis.workspaceRoot = ''
    await expect(apply(context)).rejects.toThrow('PROFILE_WORKSPACE_ROOT_REQUIRED')
    vi.unstubAllEnvs()
  })

})
