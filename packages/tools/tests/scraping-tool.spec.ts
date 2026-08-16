import { describe, expect, test, vi } from 'vitest'

import type { WorkerResponse } from '@data-analysis-agent/contracts'
import { createScrapingTool } from '../src/scraping-tool.js'
import type { ScopedWorkerRequest, WorkerExecutor } from '../src/worker-tool.js'


const ok: WorkerResponse = {
  schemaVersion: '1.0', status: 'ok', artifacts: [], warnings: [], metrics: { elapsedMs: 1 },
}


function request(capability = 'acquisition'): ScopedWorkerRequest {
  return {
    taskId: 'task-1', schemaVersion: '1.0', taskRoot: 'D:\\tasks\\task-1',
    stageId: 'stage-1', runId: 'run-1', capability, operation: 'acquisition.crawl',
    inputs: [], parameters: { url: 'https://public.example/data' },
    outputDir: 'work/stages/stage-1/runs/run-1', limits: { timeoutSeconds: 10, maxOutputBytes: 4096 },
  }
}


describe('scraping_run tool', () => {
  test('forces acquisition scope and propagates the exact AbortSignal', async () => {
    const executeWorker = vi.fn<WorkerExecutor>(async () => ok)
    const signal = new AbortController().signal
    const definition = createScrapingTool({
      executeWorker,
      taskRootFor: () => 'D:\\tasks\\task-1',
    })

    await expect(definition.execute(request(), signal)).resolves.toEqual(ok)
    expect(executeWorker).toHaveBeenCalledWith(expect.objectContaining({
      capability: 'acquisition', operation: 'acquisition.crawl',
    }), signal)
  })

  test('blocks another capability before starting the Worker', async () => {
    const executeWorker = vi.fn<WorkerExecutor>(async () => ok)
    const definition = createScrapingTool({ executeWorker, taskRootFor: () => 'D:\\tasks\\task-1' })

    const result = await definition.execute(request('statistics'), new AbortController().signal) as WorkerResponse
    expect(result).toMatchObject({
      status: 'blocked', error: { code: 'SCRAPING_CAPABILITY_REQUIRED', retryable: false },
    })
    expect(executeWorker).not.toHaveBeenCalled()
  })

  test('rejects a Worker result that violates the shared response schema', async () => {
    const executeWorker: WorkerExecutor = async () => ({ status: 'ok' } as unknown as WorkerResponse)
    const definition = createScrapingTool({ executeWorker, taskRootFor: () => 'D:\\tasks\\task-1' })

    await expect(definition.execute(request(), new AbortController().signal))
      .rejects.toMatchObject({ code: 'CONTRACT_SCHEMA_INVALID' })
  })
})
