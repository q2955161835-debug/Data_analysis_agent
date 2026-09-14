import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { rebuildTaskIndex } from './indexer.js'
import {
  assertExistingDirectoryContained,
  containedPath,
  resolveWorkspaceRoot,
  validateTaskDate,
  validateTaskSlug,
} from './paths.js'


export interface CreateTaskOptions {
  workspaceRoot: string
  date: string
  slug: string
  title: string
}


const moduleRoot = path.dirname(fileURLToPath(import.meta.url))
const templateRoot = path.resolve(moduleRoot, path.basename(moduleRoot) === 'src' ? '../../../templates/workspace' : 'templates')
const DIRECTORY_RENAME_RETRY_DELAYS_MS = [10, 25, 50, 100] as const
// Archive/package managers may omit empty directories and their placeholders.
// These boundaries belong to the task contract, not to template file presence.
const TASK_DIRECTORIES = [
  'input', 'work/shared', 'work/stages', 'work/workflow',
  'output/candidate', 'output/acceptance', 'output/final', 'output/internal',
  'try', 'doc/进展记录',
] as const


function filesystemCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}


async function publishStagedTask(staging: string, taskRoot: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(staging, taskRoot)
      return
    } catch (error) {
      const retryDelay = DIRECTORY_RENAME_RETRY_DELAYS_MS[attempt]
      if (filesystemCode(error) !== 'EPERM' || retryDelay === undefined || existsSync(taskRoot)) throw error
      await delay(retryDelay)
    }
  }
}


async function copyNew(source: string, destination: string): Promise<void> {
  if (existsSync(destination)) return
  await mkdir(path.dirname(destination), { recursive: true })
  await cp(source, destination, { recursive: true, errorOnExist: true, force: false })
}


async function ensureWorkspaceScaffold(workspaceRoot: string): Promise<void> {
  await mkdir(workspaceRoot, { recursive: true })
  const mappings = [
    ['README.md', 'README.md'],
    ['AGENTS.md', 'AGENTS.md'],
    ['doc/任务索引.md', 'doc/任务索引.md'],
    ['tasks/README.md', 'tasks/README.md'],
    ['tasks/归档库/README.md', 'tasks/归档库/README.md'],
    ['tasks/归档库/AGENTS.md', 'tasks/归档库/AGENTS.md'],
  ] as const
  for (const [source, destination] of mappings) {
    await copyNew(path.join(templateRoot, source), containedPath(workspaceRoot, destination))
  }
  await assertExistingDirectoryContained(workspaceRoot, containedPath(workspaceRoot, 'tasks'))
}


async function renderTree(root: string, replacements: Record<string, string>): Promise<void> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const filename = path.join(root, entry.name)
    if (entry.isDirectory()) {
      await renderTree(filename, replacements)
      continue
    }
    if (!entry.isFile() || entry.name === '.gitkeep') continue
    let content = await readFile(filename, 'utf8')
    for (const [token, value] of Object.entries(replacements)) content = content.replaceAll(token, value)
    await writeFile(filename, content, 'utf8')
  }
}


export async function createTask(options: CreateTaskOptions): Promise<{ taskId: string; taskRoot: string }> {
  const workspaceRoot = resolveWorkspaceRoot(options.workspaceRoot)
  validateTaskDate(options.date)
  validateTaskSlug(options.slug)
  if (options.title.trim().length === 0) throw new Error('TASK_TITLE_REQUIRED')
  const taskId = `${options.date}-${options.slug}`
  await ensureWorkspaceScaffold(workspaceRoot)
  const tasksRoot = containedPath(workspaceRoot, 'tasks')
  const taskRoot = containedPath(tasksRoot, taskId)
  if (existsSync(taskRoot)) throw new Error(`TASK_ALREADY_EXISTS: ${taskId}`)
  const staging = containedPath(tasksRoot, `.${taskId}.${randomUUID()}.tmp`)
  try {
    await cp(path.join(templateRoot, 'task'), staging, { recursive: true, errorOnExist: true, force: false })
    for (const directory of TASK_DIRECTORIES) {
      await mkdir(containedPath(staging, directory), { recursive: true })
    }
    await renderTree(staging, {
      '{{TASK_ID}}': taskId,
      '{{TASK_TITLE}}': options.title.trim(),
      '{{TASK_DATE}}': `${options.date.slice(0, 4)}-${options.date.slice(4, 6)}-${options.date.slice(6, 8)}`,
    })
    await publishStagedTask(staging, taskRoot)
    try {
      await rebuildTaskIndex(workspaceRoot)
    } catch (error) {
      await rm(taskRoot, { recursive: true, force: true })
      throw error
    }
  } catch (error) {
    if (existsSync(staging) && (await stat(staging)).isDirectory()) await rm(staging, { recursive: true, force: true })
    throw error
  }
  return { taskId, taskRoot }
}
