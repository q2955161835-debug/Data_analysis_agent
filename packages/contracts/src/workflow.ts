export type StageStatus =
  | 'pending'
  | 'awaiting_approval'
  | 'running'
  | 'completed'
  | 'blocked'
  | 'failed'
  | 'cancelled'

export type RiskClass = 'read' | 'write' | 'network' | 'destructive' | 'external_code'

export interface ArtifactRef {
  path: string
  sha256?: string
  mediaType?: string
}

export interface AcceptanceCheck {
  id: string
  description: string
  command?: string
}

export interface StageSpec {
  id: string
  capability: string
  operation: string
  dependsOn: string[]
  skills: string[]
  inputs: ArtifactRef[]
  outputs: Array<{ path: string; mediaType: string }>
  risks: RiskClass[]
  acceptance: AcceptanceCheck[]
}

export interface WorkflowPlan {
  schemaVersion: '1.0'
  taskId: string
  planVersion: number
  stages: StageSpec[]
}
