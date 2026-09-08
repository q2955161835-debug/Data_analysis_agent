import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, test } from 'vitest'
import { assertWebRunCleanup, createWebRunFinalizer, safeWebRunLimits } from '../../scripts/live-web-cleanup.mjs'
import { stopOwnedProcess, prepareBlindTask } from '../../scripts/live-web.mjs'
import { evaluateNativeTaskRead } from '../../packages/policies/src/native-read-policy.js'

test('blind chat copies can be read through the actual task policy before planning', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'da-blind-chat-'))
  const { mkdir } = await import('node:fs/promises')
  const source = path.join(root, 'source')
  await mkdir(path.join(source, 'input'), { recursive: true })
  await writeFile(path.join(source, 'input', 'data.csv'), 'a\n1')
  await writeFile(path.join(source, 'chat.md'), '原始用户需求')
  try {
    const task = await prepareBlindTask(path.join(root, 'run'), source, Date.now() + 30000)
    const chat = path.join(task.taskRoot, 'input', 'context', 'chat.md')
    expect(evaluateNativeTaskRead({ toolName: 'read', taskId: '', args: { file_path: chat } }, task.workspaceRoot)).toEqual({ kind: 'allow' })
    expect(await readFile(chat, 'utf8')).toBe('原始用户需求')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('releases a real child watching the workspace before removing its data', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'da-web-watcher-'))
  const child = spawn(process.execPath, ['-e', "require('node:fs').watch('.',()=>{});process.stdout.write('ready')"],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  try {
    await once(child.stdout!, 'data')
    const finish = createWebRunFinalizer({
      stopRuntime: () => stopOwnedProcess(child),
      cleanupSessions: async () => ({ outcome: 'removed', artifacts: 1 }),
      removeData: () => rm(root, { recursive: true }), removeProfile: async () => {},
    })
    assertWebRunCleanup(await finish())
    await expect(readFile(path.join(root, 'any-file'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
    expect(() => assertWebRunCleanup({})).toThrow('LIVE_WEB_CLEANUP_EVIDENCE_MISSING')
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); await rm(root, { recursive: true, force: true }) }
})

test('failed runtime termination preserves task data and reports cleanup as blocked', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'da-web-finalizer-'))
  const filename = path.join(root, 'input.csv')
  await writeFile(filename, 'original')
  let deletions = 0
  const remove = async () => { deletions++; await rm(root, { recursive: true }) }
  const finish = createWebRunFinalizer({
    stopRuntime: async () => { throw new Error('private path or process details') },
    cleanupSessions: remove, removeData: remove, removeProfile: remove,
  })
  try {
    const result = await finish()
    expect(result.runtimeCleanup).toMatchObject({ outcome: 'blocked' })
    expect(result.runDataCleanup).toMatchObject({ outcome: 'blocked' })
    expect(deletions).toBe(0)
    expect(await readFile(filename, 'utf8')).toBe('original')
    expect(JSON.stringify(result)).not.toContain('private path')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('waits for runtime shutdown, attempts independent cleanup and memoizes the real outcome', async () => {
  let closed = false
  let calls = 0
  const finish = createWebRunFinalizer({
    stopRuntime: async () => { await new Promise(resolve => setTimeout(resolve, 10)); closed = true },
    cleanupSessions: async () => { expect(closed).toBe(true); return { outcome: 'removed', artifacts: 1 } },
    removeData: async () => { expect(closed).toBe(true); calls++; throw new Error('EPERM') },
    removeProfile: async () => { expect(closed).toBe(true); calls++ },
  })
  const [first, second] = await Promise.all([finish(), finish()])
  expect(first).toEqual(second)
  expect(first.sessionCleanup).toEqual({ outcome: 'removed', artifacts: 1 })
  expect(first.runDataCleanup).toEqual({ outcome: 'blocked', code: 'LIVE_WEB_RUN_DATA_CLEANUP_FAILED' })
  expect(first.profileCleanup).toEqual({ outcome: 'removed' })
  expect(calls).toBe(2)
})

test('safe reports never serialize a private archived project path or arbitrary options', () => {
  const limits = safeWebRunLimits({ browser: 'codex', surfaceSmoke: false, model: 'deepseek-v4-flash',
    maxModelCalls: 16, maxTokens: 2048, timeoutMs: 1800000, archivedProject: 'private archive', token: 'private value' })
  expect(limits).toEqual({ browser: 'codex', surfaceSmoke: false, maxModelCalls: 16, maxTokens: 2048, timeoutMs: 1800000 })
  expect(JSON.stringify(limits)).not.toContain('private')
})
