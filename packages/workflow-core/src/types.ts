import type {
  AcceptanceCheck,
  ArtifactRef,
  RiskClass,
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
