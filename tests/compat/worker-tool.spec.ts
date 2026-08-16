import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { createWorkerTool } from '../../packages/tools/src/worker-tool.js'
import { assertTargetSurfaceResolution } from './surface-resolution.js'


describe('compatibility Worker Tool contract', () => {
  test('publishes stable schemas and invokes the injected offline executor', async () => {
    assertTargetSurfaceResolution()
    const taskRoot = path.resolve('try', 'compat-worker-contract')
    const definition = createWorkerTool({
      taskRootFor: () => taskRoot,
      executeWorker: async () => ({ schemaVersion: '1.0', status: 'ok', artifacts: [], warnings: [], metrics: { elapsedMs: 1 } }),
    })

    expect(definition).toMatchObject({ name: 'worker_run', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } })
    await expect(definition.execute({
      taskId: 'compat-task', schemaVersion: '1.0', taskRoot, stageId: 'stage-1', runId: 'run-1',
      capability: 'quality', operation: 'quality.profile', inputs: [], parameters: {},
      outputDir: 'work/stages/stage-1/runs/run-1', limits: { timeoutSeconds: 5, maxOutputBytes: 4096 },
    }, new AbortController().signal)).resolves.toMatchObject({ status: 'ok', metrics: { elapsedMs: 1 } })
  })
})
