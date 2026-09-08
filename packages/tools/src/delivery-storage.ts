import { lstat, open, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

import { resolveWorkflowStorage } from '@data-analysis-agent/workflow-core'

import { DataAnalysisToolError } from './worker-tool.js'


export async function acquireDeliveryPublication(taskRoot: string) {
  const storage = await resolveWorkflowStorage(taskRoot)
  const workflowRoot = storage.workflowRoot
  const lockPath = path.join(workflowRoot, '.delivery.publish.lock')
  let handle
  try { handle = await open(lockPath, 'wx') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new DataAnalysisToolError('DELIVERY_PUBLICATION_BUSY', 'Another publication is in progress; retry after it finishes')
    }
    throw error
  }

  return {
    workflowRoot,
    async assertIndexBoundary(): Promise<void> {
      const resolved = await realpath(workflowRoot)
      const relative = path.relative(storage.taskRoot, resolved)
      if (path.relative(workflowRoot, resolved) !== '' || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new DataAnalysisToolError('DELIVERY_PATH_ESCAPE', 'Workflow storage moved outside its validated boundary')
      }
      const index = await lstat(path.join(workflowRoot, 'artifact-index.jsonl')).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      })
      if (index !== undefined && (!index.isFile() || index.isSymbolicLink())) {
        throw new DataAnalysisToolError('DELIVERY_PATH_ESCAPE', 'The publication index must be a regular file')
      }
    },
    async release(): Promise<void> {
      await handle.close()
      await rm(lockPath, { force: true })
    },
  }
}
