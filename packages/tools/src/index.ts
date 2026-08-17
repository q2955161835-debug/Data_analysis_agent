import type { ArtifactRecord, WorkerResponse, WorkflowEvent } from '@data-analysis-agent/contracts'
import type { HarnessBridge } from '@data-analysis-agent/harness-adapter'
import type { WorkflowState } from '@data-analysis-agent/workflow-core'

import { createDeliveryTool, type DeliveryPublishRequest } from './delivery-tool.js'
import { createScrapingTool } from './scraping-tool.js'
import { createWorkerTool, type ScopedWorkerRequest, type WorkerExecutor } from './worker-tool.js'


export * from './delivery-tool.js'
export * from './scraping-tool.js'
export * from './worker-tool.js'


export interface DataAnalysisTools {
  worker_run(args: ScopedWorkerRequest): Promise<WorkerResponse>
  scraping_run(args: ScopedWorkerRequest & { capability: 'acquisition' }): Promise<WorkerResponse>
  delivery_publish(args: DeliveryPublishRequest): Promise<{ published: ArtifactRecord[] }>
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
    createWorkerTool(options),
    createScrapingTool(options),
    createDeliveryTool(options),
  ]
  const disposers = definitions.map(definition => bridge.registerTool(definition))
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
