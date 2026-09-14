import type { ArtifactRef } from './workflow.js'

export interface WorkerLimits {
  timeoutSeconds: number
  maxOutputBytes: number
  maxMemoryBytes?: number
}

export interface WorkerRequest {
  schemaVersion: '1.0'
  taskRoot: string
  stageId: string
  runId: string
  capability: string
  operation: string
  inputs: ArtifactRef[]
  parameters: Record<string, unknown>
  outputDir: string
  limits: WorkerLimits
}

export interface WorkerIssue {
  code: string
  message: string
  retryable: boolean
  details?: Record<string, unknown>
}

export interface ArtifactRecord extends ArtifactRef {
  sha256: string
  bytes: number
  createdAt: string
}

export interface WorkerResponse {
  schemaVersion: '1.0'
  status: 'ok' | 'blocked' | 'error'
  artifacts: ArtifactRecord[]
  warnings: WorkerIssue[]
  error?: WorkerIssue
  metrics: { elapsedMs: number; rowsRead?: number; rowsWritten?: number }
}
