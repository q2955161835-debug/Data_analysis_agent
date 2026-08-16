import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import { createTask } from '../src/scaffold.js'
import { rebuildTaskIndex } from '../src/indexer.js'


const roots: string[] = []


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})


describe('task index', () => {
  test('is deterministic, idempotent, and excludes the archive container', async () => {
    const workspaceRoot = mkdtempSync(path.resolve('try', 'workspace-index-'))
    roots.push(workspaceRoot)
    await createTask({ workspaceRoot, date: '20260815', slug: 'first', title: 'First' })
    await createTask({ workspaceRoot, date: '20260816', slug: 'second', title: 'Second' })
    await rebuildTaskIndex(workspaceRoot)
    const indexPath = path.join(workspaceRoot, 'doc', '任务索引.md')
    const first = readFileSync(indexPath, 'utf8')
    await rebuildTaskIndex(workspaceRoot)
    expect(readFileSync(indexPath, 'utf8')).toBe(first)
    expect(first.indexOf('20260816-second')).toBeLessThan(first.indexOf('20260815-first'))
    expect(first).not.toContain('| 归档库 |')
  })
})
