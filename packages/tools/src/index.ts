import type { ArtifactRecord, WorkerResponse, WorkflowEvent } from '@data-analysis-agent/contracts'
import type { HarnessBridge } from '@data-analysis-agent/harness-adapter'
import { EventStore, type WorkflowState } from '@data-analysis-agent/workflow-core'

import { createDeliveryTool, type DeliveryPublishRequest } from './delivery-tool.js'
import { createScrapingTool } from './scraping-tool.js'
import { createWorkerTool, type ScopedWorkerRequest, type WorkerExecutor } from './worker-tool.js'
import { createWorkflowPlanTool, type WorkflowPlanRequest } from './workflow-plan-tool.js'


export * from './delivery-tool.js'
export * from './scraping-tool.js'
export * from './worker-tool.js'
export * from './workflow-plan-tool.js'


export interface DataAnalysisTools {
  worker_run(args: ScopedWorkerRequest): Promise<WorkerResponse>
  scraping_run(args: ScopedWorkerRequest & { capability: 'acquisition' }): Promise<WorkerResponse>
  delivery_publish(args: DeliveryPublishRequest): Promise<{ published: ArtifactRecord[] }>
  workflow_plan(args: WorkflowPlanRequest): Promise<{ planVersion: number; decision: 'approved' | 'denied' | 'cancelled' }>
}


export interface DataAnalysisToolsOptions {
  executeWorker: WorkerExecutor
  taskRootFor(taskId: string): string
  getState(taskId: string): Promise<WorkflowState>
  appendWorkflowEvent?(event: WorkflowEvent): Promise<void>
  now?(): string
}


export function installDataAnalysisTools(
  bridge: HarnessBridge,
  options: DataAnalysisToolsOptions,
): () => void {
  const definitions = [
    createWorkflowPlanTool({
      taskRootFor: options.taskRootFor,
      requestApproval: request => bridge.requestApproval(request),
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    createWorkerTool(options),
    createScrapingTool(options),
    createDeliveryTool({
      ...options,
      requestApproval: request => bridge.requestApproval(request),
      appendWorkflowEvents: events => new EventStore(options.taskRootFor(events[0]!.taskId))
        .appendBatch(events, { validateProjection: true }),
    }),
  ]
  const disposers = definitions.map(definition => bridge.registerTool(definition))
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
