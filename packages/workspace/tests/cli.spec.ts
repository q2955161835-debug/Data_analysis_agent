import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { afterEach, describe, expect, test } from 'vitest'


const roots: string[] = []


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})


describe('new-data-task CLI', () => {
  test('requires explicit workspace and creates a task when all arguments are present', () => {
    const script = path.resolve('scripts/new-data-task.mjs')
    const missing = spawnSync(process.execPath, ['--import', 'tsx', script, '--date', '20260816', '--slug', 'nope', '--title', 'Nope'], {
      encoding: 'utf8',
    })
    expect(missing.status).toBe(2)
    expect(missing.stderr).toContain('WORKSPACE_ROOT_REQUIRED')

    const workspaceRoot = mkdtempSync(path.resolve('try', 'workspace-cli-test-'))
    roots.push(workspaceRoot)
    const created = spawnSync(process.execPath, [
      '--import', 'tsx', script, '--workspace', workspaceRoot,
      '--date', '20260816', '--slug', 'smoke', '--title', 'Smoke',
    ], { encoding: 'utf8' })
    expect(created.status, created.stderr).toBe(0)
    expect(JSON.parse(created.stdout)).toMatchObject({ taskId: '20260816-smoke' })
  })
})
