import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { evaluateNativeTaskRead } from '../src/native-read-policy.js'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function fixture() {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'da-native-read-'))
  roots.push(workspace)
  const input = path.join(workspace, 'tasks/20260908-test/input')
  await mkdir(input, { recursive: true })
  await writeFile(path.join(input, 'request.txt'), 'Analyze the supplied records.')
  return { workspace, input }
}

test('reads and discovers actual inputs before a workflow plan exists without inventing taskId arguments', async () => {
  const { workspace, input } = await fixture()
  expect(evaluateNativeTaskRead({ toolName: 'read', taskId: '', args: { file_path: path.join(input, 'request.txt') } }, workspace)).toEqual({ kind: 'allow' })
  expect(evaluateNativeTaskRead({ toolName: 'glob', taskId: '', args: { path: input, pattern: '**/*' } }, workspace)).toEqual({ kind: 'allow' })
})

test('reads current task requirement documents while retaining task and link boundaries', async () => {
  const { workspace, input } = await fixture()
  const documents = path.join(input, '..', 'doc')
  await mkdir(documents)
  await writeFile(path.join(documents, 'requirements.md'), 'Task requirements')
  expect(evaluateNativeTaskRead({ toolName: 'read', taskId: '', args: { file_path: path.join(documents, 'requirements.md') } }, workspace)).toEqual({ kind: 'allow' })
  await symlink(input, path.join(documents, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(evaluateNativeTaskRead({ toolName: 'read', taskId: '', args: { file_path: path.join(documents, 'linked/request.txt') } }, workspace)?.kind).toBe('deny')
})

test('rejects unbound relative paths, workspace-wide searches, traversal and conflicting task identities', async () => {
  const { workspace, input } = await fixture()
  const call = { toolName: 'glob', taskId: '', args: { path: input, pattern: '**/*' } }
  for (const args of [{ path: 'input', pattern: '*' }, { path: workspace, pattern: '**/*' }, { path: input, pattern: '../**/*' }]) {
    expect(evaluateNativeTaskRead({ ...call, args }, workspace)?.kind).toBe('deny')
  }
  expect(evaluateNativeTaskRead({ ...call, taskId: '20260908-other' }, workspace)).toEqual({ kind: 'deny', reason: 'POLICY_TASK_ID_CHANGED' })
  expect(evaluateNativeTaskRead({ ...call, toolName: 'pwsh' }, workspace)).toBeUndefined()
})

test('blocks links to another task for both direct reads and recursive searches', async () => {
  const { workspace, input } = await fixture()
  const other = path.join(workspace, 'tasks/20260908-other/input')
  await mkdir(other, { recursive: true })
  await writeFile(path.join(other, 'private.txt'), 'other task')
  await symlink(other, path.join(input, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(evaluateNativeTaskRead({ toolName: 'read', taskId: '', args: { file_path: path.join(input, 'linked/private.txt') } }, workspace)).toEqual({ kind: 'deny', reason: 'POLICY_PATH_ESCAPE' })
  expect(evaluateNativeTaskRead({ toolName: 'glob', taskId: '', args: { path: input, pattern: '**/*' } }, workspace)).toEqual({ kind: 'deny', reason: 'POLICY_PATH_ESCAPE' })
})
