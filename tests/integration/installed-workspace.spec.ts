import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, test } from 'vitest'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

test('the built workspace package creates tasks without repository templates', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'da-installed-workspace-'))
  roots.push(root)
  const isolatedPackage = path.join(root, 'installed', '@data-analysis-agent', 'workspace')
  await cp(path.resolve('packages/workspace/dist'), path.join(isolatedPackage, 'dist'), { recursive: true })
  await cp(path.resolve('packages/workspace/package.json'), path.join(isolatedPackage, 'package.json'))
  const { createTask } = await import(pathToFileURL(path.join(isolatedPackage, 'dist/index.js')).href)
  const task = await createTask({ workspaceRoot: path.join(root, 'workspace'), date: '20260908', slug: 'installed', title: '独立安装任务' })
  expect(await readFile(path.join(task.taskRoot, 'AGENTS.md'), 'utf8')).toContain('input/context')
  const readme = await readFile(path.join(task.taskRoot, 'README.md'), 'utf8')
  expect(readme).toContain('20260908-installed')
  expect(readme).toContain('独立安装任务')
  expect(readme).not.toContain('{{TASK_')
  expect((await readFile(path.join(task.taskRoot, 'doc/需求清单.md'), 'utf8')).length).toBeGreaterThan(0)
  expect(await readFile(path.join(root, 'workspace', 'README.md'), 'utf8')).toContain('任务')
})
