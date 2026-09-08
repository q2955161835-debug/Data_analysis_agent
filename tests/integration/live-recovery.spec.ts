import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { createSubprocessWorkerExecutor } from '../../packages/tools/src/worker-tool.js'
import { createTask } from '../../packages/workspace/src/index.js'
import { createRecoverySpec, expectedWorkerReasons, prepareRecoveryRuntime } from '../../scripts/live-recovery-fixture.mjs'
import { recoveryProfilePatch } from '../../scripts/live-recovery-runner.mjs'
import { readJson, reasonDigest, waitForReceipt, writeJson } from '../fixtures/live/recovery-driver/protocol.js'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function root() { const value = await mkdtemp(path.join(os.tmpdir(), 'da-recovery-')); roots.push(value); return value }

describe('real recovery runner boundaries', () => {
  test('the receipt binds the exact session and approval digest and accepts BOM', async () => {
    const filename = path.join(await root(), 'receipt.json')
    const receipt = { sessionId: 'owned', digest: reasonDigest('exact request'), decision: 'denied' }
    await writeFile(filename, '\uFEFF' + JSON.stringify(receipt))
    expect(await readJson(filename)).toEqual(receipt)
    await expect(waitForReceipt(filename, value => value.sessionId === 'foreign', { deadline: Date.now() + 1000 }))
      .rejects.toThrow('LIVE_RECOVERY_RECEIPT_INVALID')
    expect(await waitForReceipt(filename, value => value.digest === receipt.digest, { deadline: Date.now() + 1000 })).toEqual(receipt)
  })

  test('a missing decision times out and a cancelled wait does not approve', async () => {
    const filename = path.join(await root(), 'missing.json')
    await expect(waitForReceipt(filename, () => true, { deadline: Date.now() - 1 })).rejects.toThrow('LIVE_RECOVERY_TOTAL_TIMEOUT')
    await expect(waitForReceipt(filename, () => true, { deadline: Date.now() + 1000, signal: AbortSignal.abort() }))
      .rejects.toThrow('LIVE_RECOVERY_CANCELLED')
  })

  test('the budget ledger is atomically replaced without carrying prior values', async () => {
    const filename = path.join(await root(), 'budget.json')
    await writeJson(filename, { modelCalls: 1 })
    await writeJson(filename, { modelCalls: 2 })
    expect(await readJson(filename)).toEqual({ modelCalls: 2 })
  })

  test('only the test driver replaces the one-shot Headless runner, leaving business tools intact', () => {
    const patch = recoveryProfilePatch()
    expect(patch).toContain('- id: headless-runner\n  disabled: true')
    expect(patch).toContain('@data-analysis-agent/live-recovery-driver')
    expect(patch).not.toMatch(/worker_run|data-analysis-profile|approval.*disabled/u)
  })

  test('a real first Python process times out, then the unchanged Worker produces quality artifacts in a new run', async () => {
    const workspaceRoot = path.join(await root(), 'workspace')
    const task = await createTask({ workspaceRoot, date: '20260908', slug: 'recovery', title: 'Recovery' })
    const input = await readFile(path.resolve('tests/fixtures/live/small-analysis-task/input/data.csv'))
    await writeFile(path.join(task.taskRoot, 'input', 'data.csv'), input)
    const runtimeRoot = path.join(path.dirname(workspaceRoot), 'runtime')
    await mkdir(runtimeRoot)
    await prepareRecoveryRuntime(process.cwd(), runtimeRoot, task.taskRoot)
    const spec = createRecoverySpec({ ...task, workspaceRoot }, Date.now() + 60000, 'source', 'child')
    expect(new Set(expectedWorkerReasons(spec)).size).toBe(2)
    const executor = createSubprocessWorkerExecutor({
      command: path.resolve('.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
      pythonModuleRoot: path.join(runtimeRoot, 'python'), taskRootFor: () => task.taskRoot,
    })
    const first = await executor(spec.workers[0], new AbortController().signal)
    expect(first).toMatchObject({ status: 'error', error: { code: 'WORKER_TIMEOUT', retryable: true } })
    const marker = path.join(task.taskRoot, 'work', 'recovery-first-worker.json')
    const original = await readJson(marker)
    expect(original.runId).toBe('timeout-first')
    const second = await executor(spec.workers[1], new AbortController().signal)
    expect(second.status).toBe('ok')
    expect(second.artifacts.length).toBeGreaterThan(0)
    expect(second.artifacts.every(artifact => artifact.path.startsWith(`work/stages/${spec.stageId}/runs/recovery-second/`))).toBe(true)
    expect(await readJson(marker)).toEqual(original)
    expect(await readFile(path.join(task.taskRoot, 'input', 'data.csv'))).toEqual(input)
  }, 60000)
})
