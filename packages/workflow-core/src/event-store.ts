import { appendFile, open, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

import { parseWorkflowEvent, type WorkflowEvent } from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import { pathIsContained, resolveWorkflowStorage } from './storage-paths.js'


function filesystemCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}


export class EventStore {
  readonly #taskRoot: string

  constructor(taskRoot: string) {
    if (taskRoot.trim().length === 0) workflowError('EVENT_STORE_TASK_ROOT_REQUIRED', 'task root is required')
    this.#taskRoot = path.resolve(taskRoot)
  }

  async #paths(): Promise<{ realTaskRoot: string; logPath: string; lockPath: string }> {
    const storage = await resolveWorkflowStorage(this.#taskRoot)
    const logPath = path.join(storage.workflowRoot, 'events.jsonl')
    const existingLog = await realpath(logPath).catch((error: unknown) => {
      if (filesystemCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (existingLog !== undefined && !pathIsContained(storage.taskRoot, existingLog)) {
      workflowError('WORKFLOW_STORAGE_REPARSE_ESCAPE', 'event log resolves outside task root', { logPath })
    }
    return {
      realTaskRoot: storage.taskRoot,
      logPath,
      lockPath: path.join(storage.workflowRoot, '.events.append.lock'),
    }
  }

  async #readAll(taskId: string): Promise<WorkflowEvent[]> {
    const { logPath } = await this.#paths()
    const content = await readFile(logPath, 'utf8').catch((error: unknown) => {
      if (filesystemCode(error) === 'ENOENT') return ''
      throw error
    })
    if (content.length === 0) return []
    if (!content.endsWith('\n')) {
      workflowError('EVENT_LOG_CORRUPT', 'event log has an unterminated tail; evidence was preserved', {
        logPath,
      })
    }
    const lines = content.slice(0, -1).split('\n')
    const events: WorkflowEvent[] = []
    const ids = new Set<string>()
    for (const [index, line] of lines.entries()) {
      if (line.length === 0) {
        workflowError('EVENT_LOG_CORRUPT', 'event log contains an empty record', { lineNumber: index + 1 })
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch (error) {
        workflowError('EVENT_LOG_CORRUPT', 'event log contains invalid JSON; evidence was preserved', {
          lineNumber: index + 1,
          cause: error instanceof Error ? error.message : String(error),
        })
      }
      let event: WorkflowEvent
      try {
        event = parseWorkflowEvent(parsed)
      } catch (error) {
        workflowError('EVENT_LOG_CORRUPT', 'event log contains an invalid workflow event; evidence was preserved', {
          lineNumber: index + 1,
          cause: error instanceof Error ? error.message : String(error),
        })
      }
      if (event.taskId !== taskId) {
        workflowError('EVENT_TASK_ID_MISMATCH', 'event task id does not match the requested task', {
          expected: taskId,
          actual: event.taskId,
        })
      }
      if (ids.has(event.eventId)) {
        workflowError('EVENT_LOG_CORRUPT', 'event log contains duplicate event ids', {
          eventId: event.eventId,
        })
      }
      ids.add(event.eventId)
      events.push(event)
    }
    return events
  }

  async append(eventValue: WorkflowEvent): Promise<void> {
    const event = parseWorkflowEvent(eventValue)
    const { logPath, lockPath } = await this.#paths()
    let lockHandle
    try {
      lockHandle = await open(lockPath, 'wx')
    } catch (error) {
      if (filesystemCode(error) === 'EEXIST') {
        workflowError('EVENT_APPEND_CONFLICT', 'another event append is already in progress')
      }
      throw error
    }
    try {
      const existing = await this.#readAll(event.taskId)
      if (existing.some(item => item.eventId === event.eventId)) {
        workflowError('EVENT_ID_DUPLICATE', 'event ids are immutable and unique', { eventId: event.eventId })
      }
      await appendFile(logPath, `${JSON.stringify(event)}\n`, { encoding: 'utf8', flag: 'a' })
    } finally {
      await lockHandle.close()
      await rm(lockPath, { force: true })
    }
  }

  async *read(taskId: string): AsyncIterable<WorkflowEvent> {
    for (const event of await this.#readAll(taskId)) yield event
  }
}
