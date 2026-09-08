import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, expect, test } from 'vitest'
import { runCodexBrowser, validateCodexUiReceipt } from '../../scripts/live-web-codex.mjs'
import { lockedHarnessOverrides, parseLiveWebOptions, workflowEvidence } from '../../scripts/live-web.mjs'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

test('the final evidence collector resolves workflow-core and rejects an empty task', async () => {
  const taskRoot = await mkdtemp(path.join(os.tmpdir(), 'da-codex-evidence-'))
  roots.push(taskRoot)
  await mkdir(path.join(taskRoot, 'work'))
  await expect(workflowEvidence('20260908-empty', taskRoot)).rejects.toThrow('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
})

test('isolated Web installation pins transitive Harness packages to the tested lockfile', () => {
  const lock = "packages:\n  '@deepseek-ai/dsh-skill@0.1.0-rc.6':\n  '@deepseek-ai/cordis@4.0.1':\n"
  expect(lockedHarnessOverrides(lock)).toEqual({ '@deepseek-ai/dsh-skill': '0.1.0-rc.6', '@deepseek-ai/cordis': '4.0.1' })
  expect(() => lockedHarnessOverrides('packages: {}')).toThrow('LIVE_WEB_HARNESS_LOCK_MISSING')
  expect(() => lockedHarnessOverrides(`${lock}  '@deepseek-ai/dsh-skill@0.1.0-rc.7':\n`)).toThrow('LIVE_WEB_HARNESS_LOCK_AMBIGUOUS')
})

test('Codex mode has an explicit finite deadline without requiring an installed external browser', () => {
  const args = ['--surface-smoke', '--model', 'deepseek-v4-flash']
  expect(parseLiveWebOptions([...args, '--browser', 'codex'])).toMatchObject({ browser: 'codex', timeoutMs: 1_800_000 })
  expect(parseLiveWebOptions(args)).toMatchObject({ browser: 'playwright', timeoutMs: 600_000 })
  expect(() => parseLiveWebOptions([...args, '--browser', 'unknown'])).toThrow('LIVE_WEB_ARGUMENT_INVALID')
  expect(() => parseLiveWebOptions([...args, '--browser', 'codex', '--timeout-ms', '1800001'])).toThrow('LIVE_WEB_LIMIT_INVALID')
})

test('stale receipts and a surface-only receipt cannot finish a real workflow', () => {
  const receipt = { schemaVersion: '1.0', driver: 'codex', runId: 'current', complete: true,
    ui: { workspaceSelected: true, refreshed: true, surfaceReady: true } }
  expect(validateCodexUiReceipt(receipt, 'current', true)).toBe(true)
  expect(validateCodexUiReceipt(receipt, 'previous', true)).toBe(false)
  expect(validateCodexUiReceipt(receipt, 'current', false)).toBe(false)
  expect(validateCodexUiReceipt({ ...receipt, ui: { ...receipt.ui, submitted: true } }, 'current', false)).toBe(true)
})

test('waiting for the UI times out and writes a connection for exactly this task', async () => {
  const runRoot = await mkdtemp(path.join(os.tmpdir(), 'da-codex-web-'))
  roots.push(runRoot)
  const task = { workspaceRoot: path.join(runRoot, 'workspace'), taskId: 'test', taskRoot: path.join(runRoot, 'workspace/tasks/test') }
  await expect(runCodexBrowser({ url: 'http://127.0.0.1:1234', task, options: { surfaceSmoke: true },
    runRoot, deadline: Date.now() + 25, sessionsRoot: path.join(runRoot, 'sessions'), sessionStartedAt: Date.now(),
  })).rejects.toThrow('LIVE_WEB_TOTAL_TIMEOUT')
  expect(JSON.parse(await readFile(path.join(runRoot, 'browser-connection.json'), 'utf8'))).toMatchObject(task)
})

test('an explicit abort stops an owned run without claiming UI completion', async () => {
  const runRoot = await mkdtemp(path.join(os.tmpdir(), 'da-codex-web-'))
  roots.push(runRoot)
  await writeFile(path.join(runRoot, 'ui-evidence.json'), '\uFEFF' + JSON.stringify({ runId: path.basename(runRoot), abort: true }))
  await expect(runCodexBrowser({ url: 'http://127.0.0.1:1234', task: {}, options: { surfaceSmoke: true },
    runRoot, deadline: Date.now() + 1000, sessionsRoot: '', sessionStartedAt: Date.now(),
  })).rejects.toThrow('LIVE_WEB_CODEX_ABORTED')
})
