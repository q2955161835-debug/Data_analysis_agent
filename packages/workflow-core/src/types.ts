import type {
  AcceptanceCheck,
  ArtifactRef,
  RiskClass,
  WorkflowPlan,
} from '@data-analysis-agent/contracts'


export interface RequirementSpec {
  taskId: string
  objective: string
  availableInputs: ArtifactRef[]
  requestedOutputs: Array<{ path: string; mediaType: string }>
  constraints: string[]
  acceptance: AcceptanceCheck[]
}


export interface CapabilityDescriptor {
  id: string
  operations: string[]
  requiredSkills: string[]
  accepts: string[]
  produces: string[]
  defaultRisks: RiskClass[]
}


export interface OperationRouteDescriptor {
  capability: string
  operation: string
  execution: 'worker' | 'harness-tool'
  requiredSkills: string[]
  accepts: string[]
  produces: string[]
  defaultRisks: RiskClass[]
}


export interface ReplanRequest {
  current: WorkflowPlan
  completedStageIds: string[]
  reason: 'new-evidence' | 'failed-assumption' | 'user-change' | 'missing-dependency'
  evidence: ArtifactRef[]
}
