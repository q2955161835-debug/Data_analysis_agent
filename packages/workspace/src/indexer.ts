import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { assertExistingDirectoryContained, containedPath, resolveWorkspaceRoot, validateTaskId } from './paths.js'


const INDEX_START = '<!-- task-index:start -->'
const INDEX_END = '<!-- task-index:end -->'


function field(text: string, label: string): string {
  const match = new RegExp(`^[-*]?\\s*${label}[：:]\\s*(.+)$`, 'mu').exec(text)
  return match?.[1]?.trim().replaceAll('|', '\\|') ?? ''
}


async function taskRow(tasksRoot: string, taskId: string): Promise<string> {
  const taskRoot = containedPath(tasksRoot, taskId)
  await assertExistingDirectoryContained(tasksRoot, taskRoot)
  const readme = await readFile(path.join(taskRoot, 'README.md'), 'utf8')
  const title = field(readme, '任务名称') || taskId.slice(9)
  const status = field(readme, '任务状态') || '待解析'
  const date = `${taskId.slice(0, 4)}-${taskId.slice(4, 6)}-${taskId.slice(6, 8)}`
  return `| ${taskId} | ${title} | ${status} | ${date} | \`tasks/${taskId}\` | \`tasks/${taskId}/output/final/\` | 查看 README 与计划清单 |`
}


async function atomicWrite(filename: string, content: string): Promise<void> {
  const temporary = `${filename}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' })
    await rename(temporary, filename)
  } finally {
    await rm(temporary, { force: true })
  }
}


export async function rebuildTaskIndex(workspaceRootValue: string): Promise<void> {
  const workspaceRoot = resolveWorkspaceRoot(workspaceRootValue)
  const tasksRoot = containedPath(workspaceRoot, 'tasks')
  const indexPath = containedPath(workspaceRoot, 'doc', '任务索引.md')
  await assertExistingDirectoryContained(workspaceRoot, tasksRoot)
  const original = await readFile(indexPath, 'utf8')
  const start = original.indexOf(INDEX_START)
  const end = original.indexOf(INDEX_END)
  if (start < 0 || end < start) throw new Error('TASK_INDEX_MARKERS_MISSING')
  const entries = await readdir(tasksRoot, { withFileTypes: true })
  const taskIds = entries
    .filter(entry => entry.isDirectory() && entry.name !== '归档库' && !entry.name.startsWith('.'))
    .map(entry => entry.name)
    .filter((taskId) => {
      try {
        validateTaskId(taskId)
        return true
      } catch {
        return false
      }
    })
    .sort()
    .reverse()
  const rows = await Promise.all(taskIds.map(taskId => taskRow(tasksRoot, taskId)))
  const table = [
    INDEX_START,
    '| 任务 ID | 任务名 | 状态 | 最近会话时间 | 任务目录 | 最终产物 | 下一步 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    INDEX_END,
  ].join('\n')
  const updated = `${original.slice(0, start)}${table}${original.slice(end + INDEX_END.length)}`
  if (updated !== original) await atomicWrite(indexPath, updated)
}
