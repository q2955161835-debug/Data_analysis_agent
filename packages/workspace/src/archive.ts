import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { rebuildTaskIndex } from './indexer.js'
import {
  assertExistingDirectoryContained,
  containedPath,
  formatDate,
  resolveWorkspaceRoot,
  validateTaskId,
} from './paths.js'


export async function archiveTask(workspaceRootValue: string, taskId: string, date: string): Promise<void> {
  const workspaceRoot = resolveWorkspaceRoot(workspaceRootValue)
  validateTaskId(taskId)
  const archivedOn = formatDate(date)
  const tasksRoot = containedPath(workspaceRoot, 'tasks')
  const source = containedPath(tasksRoot, taskId)
  const archiveRoot = containedPath(tasksRoot, '归档库')
  const target = containedPath(archiveRoot, taskId)
  const archiveRecord = path.join(target, 'doc', '归档记录.md')
  if (!existsSync(source)) throw new Error(`TASK_NOT_FOUND: ${taskId}`)
  if (existsSync(target)) throw new Error(`ARCHIVE_TARGET_EXISTS: ${taskId}`)
  await mkdir(archiveRoot, { recursive: true })
  await assertExistingDirectoryContained(workspaceRoot, tasksRoot)
  await assertExistingDirectoryContained(workspaceRoot, archiveRoot)
  await assertExistingDirectoryContained(workspaceRoot, source)
  await rename(source, target)
  let recordCreated = false
  try {
    if (existsSync(archiveRecord)) throw new Error('ARCHIVE_RECORD_ALREADY_EXISTS')
    await writeFile(archiveRecord, `# 归档记录\n\n- 任务：${taskId}\n- 归档日期：${archivedOn}\n- 原则：归档原件只读；返工时新建任务并引用。\n`, { encoding: 'utf8', flag: 'wx' })
    recordCreated = true
    await rebuildTaskIndex(workspaceRoot)
  } catch (error) {
    try {
      if (recordCreated) await rm(archiveRecord, { force: true })
      await rename(target, source)
    } catch (rollbackError) {
      throw new Error(`ARCHIVE_ROLLBACK_FAILED: ${String(rollbackError)}`, { cause: error })
    }
    throw error
  }
}
