import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import { createTask } from '../src/scaffold.js'


const roots: string[] = []


function temporaryWorkspace(): string {
  const root = mkdtempSync(path.resolve('try', 'workspace-scaffold-'))
  roots.push(root)
  return root
}


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})


describe('multi-task workspace scaffold', () => {
  test('creates the root and isolated task layout with all output partitions', async () => {
    const workspaceRoot = temporaryWorkspace()
    const created = await createTask({
      workspaceRoot,
      date: '20260816',
      slug: '综合分析',
      title: '综合分析任务',
    })
    expect(created.taskId).toBe('20260816-综合分析')
    const required = [
      'AGENTS.md', 'README.md', 'doc/需求清单.md', 'doc/需求解析.md', 'doc/计划清单.md',
      'doc/项目地图.md', 'doc/验收标准.md', 'doc/决策记录.md', 'doc/进展记录/.gitkeep',
      'input/.gitkeep', 'work/.gitkeep', 'work/workflow/.gitkeep', 'work/stages/.gitkeep',
      'work/shared/.gitkeep', 'output/internal/.gitkeep', 'output/candidate/.gitkeep',
      'output/final/.gitkeep', 'output/acceptance/.gitkeep', 'try/.gitkeep',
    ]
    for (const relative of required) expect(existsSync(path.join(created.taskRoot, relative)), relative).toBe(true)
    expect(readFileSync(path.join(created.taskRoot, 'README.md'), 'utf8')).toContain('综合分析任务')
    expect(existsSync(path.join(workspaceRoot, 'doc', '任务索引.md'))).toBe(true)
    expect(existsSync(path.join(workspaceRoot, 'tasks', '归档库', 'README.md'))).toBe(true)
  })

  test('rejects duplicates, traversal, unsafe Windows names, and invalid dates', async () => {
    const workspaceRoot = temporaryWorkspace()
    const options = { workspaceRoot, date: '20260816', slug: 'safe-task', title: 'Safe' }
    await createTask(options)
    await expect(createTask(options)).rejects.toThrow(/TASK_ALREADY_EXISTS/u)
    await expect(createTask({ ...options, slug: '../escape' })).rejects.toThrow(/TASK_SLUG_INVALID/u)
    await expect(createTask({ ...options, slug: 'CON' })).rejects.toThrow(/TASK_SLUG_INVALID/u)
    await expect(createTask({ ...options, date: '20260230', slug: 'date' })).rejects.toThrow(/TASK_DATE_INVALID/u)
  })
})
