import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import { archiveTask } from '../src/archive.js'
import { createTask } from '../src/scaffold.js'


const roots: string[] = []


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})


describe('task archive transaction', () => {
  test('moves the whole task, records the date, and removes it from the active index', async () => {
    const workspaceRoot = mkdtempSync(path.resolve('try', 'workspace-archive-'))
    roots.push(workspaceRoot)
    const { taskId, taskRoot } = await createTask({ workspaceRoot, date: '20260816', slug: 'done', title: 'Done' })
    await archiveTask(workspaceRoot, taskId, '20260817')
    const archived = path.join(workspaceRoot, 'tasks', '归档库', taskId)
    expect(existsSync(taskRoot)).toBe(false)
    expect(existsSync(archived)).toBe(true)
    expect(readFileSync(path.join(archived, 'doc', '归档记录.md'), 'utf8')).toContain('2026-08-17')
    expect(readFileSync(path.join(workspaceRoot, 'doc', '任务索引.md'), 'utf8')).not.toContain(taskId)
  })

  test('never overwrites an archive and rolls back when index rebuilding fails', async () => {
    const workspaceRoot = mkdtempSync(path.resolve('try', 'workspace-rollback-'))
    roots.push(workspaceRoot)
    const collision = await createTask({ workspaceRoot, date: '20260816', slug: 'collision', title: 'Collision' })
    const collisionTarget = path.join(workspaceRoot, 'tasks', '归档库', collision.taskId)
    mkdirSync(collisionTarget, { recursive: true })
    await expect(archiveTask(workspaceRoot, collision.taskId, '20260817')).rejects.toThrow(/ARCHIVE_TARGET_EXISTS/u)
    expect(existsSync(collision.taskRoot)).toBe(true)

    const rollback = await createTask({ workspaceRoot, date: '20260817', slug: 'rollback', title: 'Rollback' })
    writeFileSync(path.join(workspaceRoot, 'doc', '任务索引.md'), '# broken index\n', 'utf8')
    await expect(archiveTask(workspaceRoot, rollback.taskId, '20260818')).rejects.toThrow(/TASK_INDEX_MARKERS_MISSING/u)
    expect(existsSync(rollback.taskRoot)).toBe(true)
    expect(existsSync(path.join(workspaceRoot, 'tasks', '归档库', rollback.taskId))).toBe(false)
    expect(existsSync(path.join(rollback.taskRoot, 'doc', '归档记录.md'))).toBe(false)
  })
})
