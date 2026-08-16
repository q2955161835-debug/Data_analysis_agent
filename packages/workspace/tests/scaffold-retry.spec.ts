import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'


const transient = vi.hoisted(() => ({ remainingDirectoryPublishFailures: 1 }))


vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async rename(source: Parameters<typeof actual.rename>[0], target: Parameters<typeof actual.rename>[1]) {
      const sourceValue = String(source).replaceAll('\\', '/')
      const targetValue = String(target).replaceAll('\\', '/')
      const publishesTaskDirectory = sourceValue.includes('/tasks/.20260816-retry.')
        && sourceValue.endsWith('.tmp')
        && targetValue.endsWith('/tasks/20260816-retry')
      if (publishesTaskDirectory && transient.remainingDirectoryPublishFailures > 0) {
        transient.remainingDirectoryPublishFailures -= 1
        throw Object.assign(new Error('synthetic Windows directory publication lock'), { code: 'EPERM' })
      }
      return actual.rename(source, target)
    },
  }
})


import { createTask } from '../src/scaffold.js'


const roots: string[] = []


afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  transient.remainingDirectoryPublishFailures = 1
})


describe('task scaffold publication', () => {
  test('retries a transient Windows EPERM while atomically publishing the staged task directory', async () => {
    const workspaceRoot = mkdtempSync(path.resolve('try', 'workspace-scaffold-retry-'))
    roots.push(workspaceRoot)

    const created = await createTask({
      workspaceRoot,
      date: '20260816',
      slug: 'retry',
      title: 'Retry',
    })

    expect(created.taskId).toBe('20260816-retry')
    expect(existsSync(created.taskRoot)).toBe(true)
    expect(transient.remainingDirectoryPublishFailures).toBe(0)
  })
})
