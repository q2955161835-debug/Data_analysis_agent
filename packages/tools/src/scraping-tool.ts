import { workerResponseSchema, parseWorkerResponse, type WorkerResponse } from '@data-analysis-agent/contracts'
import type { ProjectToolDefinition } from '@data-analysis-agent/harness-adapter'

import {
  assertWorkerTaskBoundary,
  parseScopedWorkerRequest,
  scopedWorkerRequestSchema,
  type WorkerExecutor,
} from './worker-tool.js'


export interface ScrapingToolOptions {
  executeWorker: WorkerExecutor
  taskRootFor(taskId: string): string
}


function blocked(): WorkerResponse {
  return {
    schemaVersion: '1.0',
    status: 'blocked',
    artifacts: [],
    warnings: [],
    error: {
      code: 'SCRAPING_CAPABILITY_REQUIRED',
      message: 'scraping_run only accepts acquisition.* Worker operations',
      retryable: false,
    },
    metrics: { elapsedMs: 0 },
  }
}


export function createScrapingTool(options: ScrapingToolOptions): ProjectToolDefinition {
  return {
    name: 'scraping_run',
    description: 'Acquire public data through the governed acquisition Worker capability.',
    inputSchema: scopedWorkerRequestSchema,
    outputSchema: workerResponseSchema,
    async execute(args, signal) {
      const request = parseScopedWorkerRequest(args)
      assertWorkerTaskBoundary(request, options.taskRootFor)
      if (request.capability !== 'acquisition' || !request.operation.startsWith('acquisition.')) {
        return blocked()
      }
      return parseWorkerResponse(await options.executeWorker(request, signal))
    },
  }
}
