import type { RiskClass } from '@data-analysis-agent/policies'


export interface ProfileOperationDescriptor {
  capability: string
  operation: string
  execution: 'worker' | 'harness-tool'
  requiredSkills: string[]
  accepts: string[]
  produces: string[]
  defaultRisks: RiskClass[]
}


const OPERATIONS: readonly ProfileOperationDescriptor[] = [
  {
    capability: 'statistics',
    operation: 'survey.analyze',
    execution: 'worker',
    requiredSkills: ['statistical-analysis'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: [
      'application/json',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    defaultRisks: ['external_code', 'read', 'write'],
  },
]


export function createOperationCatalog(): ProfileOperationDescriptor[] {
  return OPERATIONS.map(operation => ({
    ...operation,
    requiredSkills: [...operation.requiredSkills],
    accepts: [...operation.accepts],
    produces: [...operation.produces],
    defaultRisks: [...operation.defaultRisks],
  }))
}
