import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  parseWorkerRequest,
  parseWorkerResponse,
  workerRequestSchema,
  workerResponseSchema,
  type WorkerRequest,
  type WorkerResponse,
  type WorkflowEvent,
} from '@data-analysis-agent/contracts'
import type { ProjectToolDefinition } from '@data-analysis-agent/harness-adapter'
import { equivalentTaskPath } from '@data-analysis-agent/policies'
import { terminateWorkerTree } from './worker-process.js'


export interface ScopedWorkerRequest extends WorkerRequest {
  taskId: string
}


export type WorkerExecutor = (
  request: ScopedWorkerRequest,
  signal: AbortSignal,
) => Promise<WorkerResponse>


export class DataAnalysisToolError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'DataAnalysisToolError'
  }
}


export const scopedWorkerRequestSchema: object = {
  ...workerRequestSchema,
  required: ['taskId', ...workerRequestSchema.required],
  properties: {
    taskId: { type: 'string', minLength: 1, pattern: '^[A-Za-z0-9._:-]+$' },
    ...workerRequestSchema.properties,
  },
} as const


const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/u


function pathIsContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}


function assertIdentifier(value: string, field: string): void {
  if (!IDENTIFIER.test(value)) {
    throw new DataAnalysisToolError('WORKER_SCOPE_INVALID', `${field} is not a safe execution identifier`)
  }
}


export function parseScopedWorkerRequest(value: unknown): ScopedWorkerRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return parseWorkerRequest(value) as never
  }
  const source = value as Record<string, unknown>
  if (typeof source.taskId !== 'string') {
    throw new DataAnalysisToolError('WORKER_SCOPE_INVALID', 'taskId is required')
  }
  const { taskId, ...workerValue } = source
  const worker = parseWorkerRequest(workerValue)
  assertIdentifier(taskId, 'taskId')
  assertIdentifier(worker.stageId, 'stageId')
  assertIdentifier(worker.runId, 'runId')
  return { taskId, ...worker }
}


export function assertWorkerTaskBoundary(
  request: ScopedWorkerRequest,
  taskRootFor: (taskId: string) => string,
): void {
  const trustedRoot = taskRootFor(request.taskId)
  if (!equivalentTaskPath(request.taskRoot, trustedRoot)) {
    throw new DataAnalysisToolError(
      'WORKER_TASK_ROOT_MISMATCH',
      `Worker taskRoot differs from the trusted boundary for ${request.taskId}`,
    )
  }
}


function failure(
  code: string,
  message: string,
  startedAt: number,
  retryable = false,
): WorkerResponse {
  return {
    schemaVersion: '1.0',
    status: 'error',
    artifacts: [],
    warnings: [],
    error: { code, message, retryable },
    metrics: { elapsedMs: Math.max(0, Date.now() - startedAt) },
  }
}


function childEnvironment(pythonModuleRoot: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    PYTHONPATH: pythonModuleRoot, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1',
  }
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
    const value = process.env[key]
    if (value !== undefined) environment[key] = value
  }
  return environment
}


export interface SubprocessWorkerExecutorOptions {
  command: string
  commandPrefix?: string[]
  pythonModuleRoot: string
  taskRootFor(taskId: string): string
  maxStdoutBytes?: number
}


export function createSubprocessWorkerExecutor(
  options: SubprocessWorkerExecutorOptions,
): WorkerExecutor {
  const commandPrefix = options.commandPrefix ?? ['-m', 'da_worker.cli', 'run']
  const maxStdoutBytes = options.maxStdoutBytes ?? 1024 * 1024
  if (!Number.isSafeInteger(maxStdoutBytes) || maxStdoutBytes < 1) {
    throw new TypeError('maxStdoutBytes must be a positive integer')
  }

  return async (request, signal) => {
    const startedAt = Date.now()
    assertWorkerTaskBoundary(request, options.taskRootFor)
    if (signal.aborted) return failure('WORKER_CANCELLED', 'Worker execution was cancelled', startedAt)

    const auditDir = path.join(
      request.taskRoot,
      'work',
      'workflow',
      'tool-runs',
      request.stageId,
      request.runId,
    )
    await mkdir(auditDir, { recursive: true })
    const [realTaskRoot, realAuditDir] = await Promise.all([
      realpath(request.taskRoot),
      realpath(auditDir),
    ])
    if (!pathIsContained(realTaskRoot, realAuditDir)) {
      throw new DataAnalysisToolError('WORKER_PATH_ESCAPE', 'Worker audit directory resolves outside taskRoot')
    }
    const invocationId = randomUUID()
    const requestPath = path.join(auditDir, `${invocationId}.request.json`)
    const responsePath = path.join(auditDir, `${invocationId}.response.json`)
    const { taskId: _taskId, ...workerRequest } = request
    await writeFile(requestPath, `${JSON.stringify(workerRequest)}\n`, { encoding: 'utf8', flag: 'wx' })

    return new Promise<WorkerResponse>((resolve) => {
      let settled = false
      let terminalResponse: WorkerResponse | undefined
      let termination: Promise<void> | undefined
      let outputBytes = 0
      const child = spawn(
        options.command,
        [...commandPrefix, '--request', requestPath, '--response', responsePath],
        {
          cwd: request.taskRoot,
          env: childEnvironment(options.pythonModuleRoot),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32',
        },
      )

      let timer: NodeJS.Timeout
      let terminationTimer: NodeJS.Timeout | undefined
      const cleanup = (): void => {
        clearTimeout(timer)
        clearTimeout(terminationTimer)
        signal.removeEventListener('abort', onAbort)
      }
      const settle = (response: WorkerResponse): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve(response)
      }
      const terminate = (response: WorkerResponse): void => {
        if (settled || terminalResponse !== undefined) return
        terminalResponse = response
        cleanup()
        terminationTimer = setTimeout(() => settle(failure(
          'WORKER_TERMINATION_FAILED', 'Worker process tree did not terminate within the cleanup limit', startedAt,
        )), 6000)
        termination = terminateWorkerTree(child)
        void termination.catch(() => settle(failure(
          'WORKER_TERMINATION_FAILED', 'Worker process tree could not be terminated', startedAt,
        )))
      }
      const onAbort = (): void => terminate(
        failure('WORKER_CANCELLED', 'Worker execution was cancelled', startedAt),
      )
      const onOutput = (chunk: Buffer | string): void => {
        if (terminalResponse !== undefined) return
        outputBytes += Buffer.byteLength(chunk)
        if (outputBytes > maxStdoutBytes) {
          terminate(failure('WORKER_STDOUT_LIMIT', 'Worker stdout/stderr limit exceeded', startedAt))
        }
      }
      child.stdout?.on('data', onOutput)
      child.stderr?.on('data', onOutput)
      timer = setTimeout(() => {
        terminate(failure('WORKER_TIMEOUT', 'Worker execution timed out', startedAt, true))
      }, request.limits.timeoutSeconds * 1000)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()

      child.once('error', error => settle(
        failure('WORKER_START_FAILED', `Worker process could not start: ${error.message}`, startedAt, true),
      ))
      child.once('close', code => {
        if (settled) return
        if (terminalResponse !== undefined) {
          const response = terminalResponse
          void (async () => {
            try { await termination; settle(response) }
            catch { settle(failure('WORKER_TERMINATION_FAILED', 'Worker process tree could not be terminated', startedAt)) }
          })()
          return
        }
        void (async () => {
          try {
            if (process.platform !== 'win32') await terminateWorkerTree(child)
          } catch {
            settle(failure('WORKER_TERMINATION_FAILED', 'Worker process tree could not be terminated', startedAt))
            return
          }
          if (code !== 0) {
            settle(failure('WORKER_PROCESS_FAILED', `Worker process exited with code ${String(code)}`, startedAt, true))
            return
          }
          try {
            const responseStats = await stat(responsePath)
            if (responseStats.size > request.limits.maxOutputBytes) {
              settle(failure('WORKER_RESPONSE_LIMIT', 'Worker response file limit exceeded', startedAt))
              return
            }
            const raw = await readFile(responsePath, 'utf8')
            const response = parseWorkerResponse(JSON.parse(raw) as unknown)
            settle(response)
          } catch {
            settle(failure('WORKER_RESPONSE_INVALID', 'Worker response did not match the shared contract', startedAt))
          }
        })()
      })
    })
  }
}


export interface WorkerToolOptions {
  executeWorker: WorkerExecutor
  taskRootFor(taskId: string): string
  appendWorkflowEvent?(event: WorkflowEvent): Promise<void>
  now?(): string
}


function lifecycleEvent(
  request: ScopedWorkerRequest,
  type: Extract<WorkflowEvent['type'], 'stage.started' | 'artifact.published' | 'stage.completed' | 'stage.blocked' | 'stage.failed'>,
  payload: Record<string, unknown>,
  now: () => string,
): WorkflowEvent {
  return {
    schemaVersion: '1.0',
    eventId: randomUUID(),
    taskId: request.taskId,
    runId: request.runId,
    stageId: request.stageId,
    type,
    occurredAt: now(),
    payload,
  }
}


function responseIssue(response: WorkerResponse): NonNullable<WorkerResponse['error']> {
  return response.error ?? {
    code: 'WORKER_RESPONSE_ERROR',
    message: 'Worker returned a non-success response without an error payload',
    retryable: false,
  }
}


export function createWorkerTool(options: WorkerToolOptions): ProjectToolDefinition {
  const appendWorkflowEvent = options.appendWorkflowEvent
  const now = options.now ?? (() => new Date().toISOString())
  return {
    name: 'worker_run',
    description: 'Run an approved data-analysis Worker operation inside one trusted task workspace.',
    inputSchema: scopedWorkerRequestSchema,
    outputSchema: workerResponseSchema,
    async execute(args, signal) {
      const request = parseScopedWorkerRequest(args)
      assertWorkerTaskBoundary(request, options.taskRootFor)
      if (appendWorkflowEvent !== undefined) {
        await appendWorkflowEvent(lifecycleEvent(request, 'stage.started', {}, now))
      }

      let response: WorkerResponse
      try {
        response = parseWorkerResponse(await options.executeWorker(request, signal))
      } catch (error) {
        if (appendWorkflowEvent !== undefined) {
          await appendWorkflowEvent(lifecycleEvent(request, 'stage.failed', {
            error: {
              code: 'WORKER_EXECUTION_THROWN',
              message: 'Worker execution threw before a typed response was returned',
              retryable: true,
            },
          }, now))
        }
        throw error
      }

      if (appendWorkflowEvent === undefined) return response
      if (response.status === 'ok') {
        for (const artifact of response.artifacts) {
          await appendWorkflowEvent(lifecycleEvent(request, 'artifact.published', { artifact }, now))
        }
        await appendWorkflowEvent(lifecycleEvent(request, 'stage.completed', {}, now))
      } else if (response.status === 'blocked') {
        await appendWorkflowEvent(lifecycleEvent(request, 'stage.blocked', {
          ...(response.error === undefined ? {} : { error: response.error }),
        }, now))
      } else {
        await appendWorkflowEvent(lifecycleEvent(request, 'stage.failed', { error: responseIssue(response) }, now))
      }
      return response
    },
  }
}
