import type {
  ArtifactRecord,
  StageStatus,
  WorkflowEventType,
  WorkerIssue,
} from '@data-analysis-agent/contracts'


export interface WorkflowStageState {
  status: StageStatus
  attempts: number
  lastError?: WorkerIssue
  activeRunId?: string
  completedRunId?: string
  lastEventType?: WorkflowEventType
}


export interface WorkflowApprovalState {
  decision: 'approved' | 'denied'
  actor: string
  occurredAt: string
  requestDigest?: string
}


export interface WorkflowState {
  taskId: string
  planVersion: number
  stages: Record<string, WorkflowStageState>
  approvals: Record<string, WorkflowApprovalState>
  artifacts: ArtifactRecord[]
  lastEventId?: string
}
