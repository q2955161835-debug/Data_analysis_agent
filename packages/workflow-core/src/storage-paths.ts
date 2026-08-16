import { mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'

import { workflowError } from './errors.js'


export function pathIsContained(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(`${realRoot}${path.sep}`)
}


export async function resolveWorkflowStorage(taskRootValue: string): Promise<{
  taskRoot: string
  workflowRoot: string
}> {
  if (taskRootValue.trim().length === 0) {
    workflowError('WORKFLOW_STORAGE_TASK_ROOT_REQUIRED', 'task root is required')
  }
  const taskRoot = path.resolve(taskRootValue)
  const realTaskRoot = await realpath(taskRoot).catch(() => {
    workflowError('WORKFLOW_STORAGE_TASK_ROOT_MISSING', 'task root must already exist', { taskRoot })
  })
  const workRoot = path.join(taskRoot, 'work')
  const realWorkRoot = await realpath(workRoot).catch(() => {
    workflowError('WORKFLOW_STORAGE_WORK_ROOT_MISSING', 'task work directory must already exist', { workRoot })
  })
  if (!pathIsContained(realTaskRoot, realWorkRoot)) {
    workflowError('WORKFLOW_STORAGE_REPARSE_ESCAPE', 'task work directory resolves outside the task root', {
      workRoot,
    })
  }
  const workflowRoot = path.join(workRoot, 'workflow')
  await mkdir(workflowRoot, { recursive: true })
  const realWorkflowRoot = await realpath(workflowRoot)
  if (!pathIsContained(realTaskRoot, realWorkflowRoot)) {
    workflowError('WORKFLOW_STORAGE_REPARSE_ESCAPE', 'workflow directory resolves outside the task root', {
      workflowRoot,
    })
  }
  return { taskRoot: realTaskRoot, workflowRoot: realWorkflowRoot }
}


export async function ensureContainedDirectory(
  realTaskRoot: string,
  directory: string,
): Promise<string> {
  await mkdir(directory, { recursive: true })
  const resolved = await realpath(directory)
  if (!pathIsContained(realTaskRoot, resolved)) {
    workflowError('WORKFLOW_STORAGE_REPARSE_ESCAPE', 'workflow storage directory resolves outside task root', {
      directory,
    })
  }
  return resolved
}
