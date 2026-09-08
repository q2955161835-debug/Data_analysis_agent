import { mkdir, rm, readFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { WorkerResponse } from '@data-analysis-agent/contracts'
import {
  createSubprocessWorkerExecutor,
  createWorkerTool,
  type ScopedWorkerRequest,
} from '../src/worker-tool.js'


const taskRoot = path.resolve('try', 'tools-worker-task')
const fixture = path.resolve('packages', 'tools', 'tests', 'fixtures', 'fake-worker.mjs')


function request(operation = 'test.ok', timeoutSeconds = 3): ScopedWorkerRequest {
  return {
    taskId: 'task-1', schemaVersion: '1.0', taskRoot, stageId: 'stage-1', runId: 'run-1',
    capability: 'test', operation, inputs: [], parameters: {},
    outputDir: 'work/stages/stage-1/runs/run-1',
    limits: { timeoutSeconds, maxOutputBytes: 4096 },
  }
}


async function createTaskRoot(): Promise<void> {
  await mkdir(path.join(taskRoot, 'work', 'workflow'), { recursive: true })
}


beforeEach(async () => {
  await rm(taskRoot, { recursive: true, force: true })
  await createTaskRoot()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(taskRoot, { recursive: true, force: true })
})


function tool(maxStdoutBytes = 4096) {
  const executeWorker = createSubprocessWorkerExecutor({
    command: process.execPath,
    commandPrefix: [fixture],
    pythonModuleRoot: path.resolve('python'),
    taskRootFor: () => taskRoot,
    maxStdoutBytes,
  })
  return createWorkerTool({ executeWorker, taskRootFor: () => taskRoot })
}


function errorCode(response: WorkerResponse): string | undefined {
  return response.error?.code
}


describe('worker_run tool', () => {
  test('publishes typed input/output schemas and validates a successful response', async () => {
    const definition = tool()
    expect(definition.name).toBe('worker_run')
    expect(definition.inputSchema).toMatchObject({ type: 'object' })
    expect(definition.outputSchema).toMatchObject({ type: 'object' })

    await expect(definition.execute(request(), new AbortController().signal)).resolves.toEqual({
      schemaVersion: '1.0', status: 'ok', artifacts: [], warnings: [], metrics: { elapsedMs: 1 },
    })
  })

  test.each([
    ['test.nonzero', 3, 4096, 'WORKER_PROCESS_FAILED'],
    ['test.stdout-large', 3, 512, 'WORKER_STDOUT_LIMIT'],
    ['test.invalid-response', 3, 4096, 'WORKER_RESPONSE_INVALID'],
    ['test.sleep', 1, 4096, 'WORKER_TIMEOUT'],
  ])('returns a stable WorkerResponse for %s', async (operation, timeout, stdoutLimit, code) => {
    const response = await tool(stdoutLimit).execute(
      request(operation, timeout), new AbortController().signal,
    ) as WorkerResponse
    expect(response.status).toBe('error')
    expect(errorCode(response)).toBe(code)
  }, 5000)

  test('propagates cancellation to the child process', async () => {
    const controller = new AbortController()
    const pending = tool().execute(request('test.sleep'), controller.signal) as Promise<WorkerResponse>
    setTimeout(() => controller.abort(), 30)

    const response = await pending
    expect(response.status).toBe('error')
    expect(errorCode(response)).toBe('WORKER_CANCELLED')
  })

  test.each(['cancel', 'timeout'])('reclaims a spawned descendant after %s', async mode => {
    const controller = new AbortController()
    const pending = tool().execute(request('test.child-tree', mode === 'timeout' ? 2 : 10), controller.signal) as Promise<WorkerResponse>
    let childPid: number | undefined
    try {
      for (let i = 0; i < 100; i++) {
        const contents = await readFile(path.join(taskRoot, 'child-pid.json'), 'utf8').catch(() => undefined)
        if (contents) { childPid = JSON.parse(contents).pid; break }
        await new Promise(resolve => setTimeout(resolve, 15))
      }
      expect(childPid).toBeTypeOf('number')
      if (mode === 'cancel') controller.abort()
      expect((await pending).error?.code).toBe(mode === 'cancel' ? 'WORKER_CANCELLED' : 'WORKER_TIMEOUT')
      expect(() => process.kill(childPid!, 0)).toThrow()
    } finally {
      controller.abort()
      await pending
      if (childPid !== undefined) {
        try { process.kill(childPid, 'SIGKILL') } catch { /* already reclaimed */ }
      }
    }
  }, 12000)

  test('rejects a task root that differs from the trusted task boundary', async () => {
    await expect(tool().execute({ ...request(), taskRoot: path.resolve('try', 'other-task') }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'WORKER_TASK_ROOT_MISMATCH' })
  })

  test('does not inherit provider credentials from the Profile process', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-parent-secret')
    const response = await tool().execute(
      request('test.environment'), new AbortController().signal,
    ) as WorkerResponse
    expect(response.warnings).toEqual([expect.objectContaining({ message: 'isolated' })])
  })
})
