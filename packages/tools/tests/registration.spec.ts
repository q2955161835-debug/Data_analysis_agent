import { describe, expect, test, vi } from 'vitest'

import { createHarnessBridge } from '@data-analysis-agent/harness-adapter'
import { installDataAnalysisTools, type WorkerExecutor } from '../src/index.js'


describe('Data Analysis Harness tool registration', () => {
  test('registers the planning and three execution tools and disposes them in reverse order', () => {
    const catalog: Array<Record<string, unknown>> = []
    const context = {
      harnessVersion: '0.1.0-rc.6',
      profile: { bundles: [] },
      tools: {
        register(definition: Record<string, unknown>) {
          catalog.push(definition)
          return () => { catalog.splice(catalog.indexOf(definition), 1) }
        },
        guard: () => () => {},
      },
      sessions: { get: () => undefined, fork: async () => {} },
      skills: { list: async () => [], get: async () => undefined },
      approval: { request: async () => 'denied' },
      on: () => () => {},
    }
    const executeWorker = vi.fn<WorkerExecutor>()
    const dispose = installDataAnalysisTools(createHarnessBridge(context), {
      executeWorker,
      taskRootFor: () => 'D:\\workspace\\tasks\\task-1',
      getState: async () => ({ taskId: 'task-1', planVersion: 1, stages: {}, approvals: {}, artifacts: [] }),
    })

    expect(catalog.map(tool => tool.name)).toEqual(['workflow_plan', 'worker_run', 'scraping_run', 'delivery_publish'])
    expect(catalog.every(tool => typeof tool.execute === 'function')).toBe(true)
    dispose()
    expect(catalog).toEqual([])
  })
})
