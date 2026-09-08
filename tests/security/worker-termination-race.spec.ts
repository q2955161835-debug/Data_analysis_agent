import { mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { expect, it, vi } from 'vitest'
import * as termination from '../../packages/tools/src/worker-process.js'
import { createSubprocessWorkerExecutor, type ScopedWorkerRequest } from '../../packages/tools/src/worker-tool.js'

it.each(['complete', 'fail'])('awaits tree termination after the direct child closes: %s', async outcome => {
  const taskRoot = await mkdtemp(path.join(os.tmpdir(), 'worker-termination-race-'))
  let release!: () => void
  let reject!: (error: Error) => void
  let closed!: () => void
  const childClosed = new Promise<void>(resolve => { closed = resolve })
  const barrier = new Promise<void>((resolve, no) => { release = resolve; reject = no })
  const spy = vi.spyOn(termination, 'terminateWorkerTree').mockImplementation(async child => {
    await new Promise<void>(resolve => { child.once('close', () => resolve()); child.kill() })
    closed()
    await barrier
  })
  const controller = new AbortController()
  try {
    const execute = createSubprocessWorkerExecutor({ command: process.execPath,
      commandPrefix: [path.resolve('packages/tools/tests/fixtures/fake-worker.mjs')],
      pythonModuleRoot: path.resolve('python'), taskRootFor: () => taskRoot })
    const request: ScopedWorkerRequest = { schemaVersion: '1.0', taskId: 'task', taskRoot, stageId: 'stage', runId: 'run',
      capability: 'test', operation: 'test.sleep', inputs: [], parameters: {}, outputDir: 'work/stages/stage/runs/run',
      limits: { timeoutSeconds: 2, maxOutputBytes: 4096 } }
    let settled = false
    const pending = execute(request, controller.signal).then(response => { settled = true; return response })
    await childClosed
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(settled).toBe(false)
    if (outcome === 'complete') release()
    else reject(new Error('synthetic termination failure'))
    expect((await pending).error?.code).toBe(outcome === 'complete' ? 'WORKER_TIMEOUT' : 'WORKER_TERMINATION_FAILED')
  } finally {
    release()
    controller.abort()
    spy.mockRestore()
    await rm(taskRoot, { recursive: true, force: true })
  }
}, 10000)
