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
  ...['acquisition.crawl', 'acquisition.http_table'].map(operation => ({
    capability: 'acquisition',
    operation,
    execution: 'worker' as const,
    requiredSkills: ['web-scraping'],
    accepts: [],
    produces: [
      'application/vnd.da.acquisition-records+json',
      'application/vnd.da.acquisition-sources+json',
      'text/html',
    ],
    defaultRisks: ['external_code', 'network', 'read', 'write'] as RiskClass[],
  })),
  {
    capability: 'delivery',
    operation: 'delivery.package',
    execution: 'worker',
    requiredSkills: ['deliverable-production'],
    accepts: [
      'application/json',
      'application/vnd.da.econometrics+json',
      'application/vnd.da.enterprise-analysis+json',
      'application/vnd.da.metric-contract+json',
      'application/vnd.da.quality-report+json',
      'application/vnd.da.statistics+json',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: [
      'application/pdf',
      'application/vnd.da.candidate-manifest+json',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/png',
    ],
    defaultRisks: ['external_code', 'read', 'write'],
  },
  {
    capability: 'delivery',
    operation: 'delivery.publish',
    execution: 'harness-tool',
    requiredSkills: ['delivery-validation'],
    accepts: ['application/vnd.da.validation+json'],
    produces: ['application/vnd.da.final-artifact'],
    defaultRisks: ['write'],
  },
  ...[
    'econometrics.did',
    'econometrics.iv',
    'econometrics.panel',
    'econometrics.timeseries',
  ].map(operation => ({
    capability: 'econometrics',
    operation,
    execution: 'worker' as const,
    requiredSkills: ['econometrics-analysis'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: ['application/vnd.da.econometrics+json'],
    defaultRisks: ['external_code', 'read', 'write'] as RiskClass[],
  })),
  ...[
    'enterprise.cohort',
    'enterprise.kpi',
    'enterprise.variance',
  ].map(operation => ({
    capability: 'enterprise',
    operation,
    execution: 'worker' as const,
    requiredSkills: ['enterprise-analysis'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: [
      'application/vnd.da.enterprise-analysis+json',
      'application/vnd.da.metric-contract+json',
      'text/csv',
    ],
    defaultRisks: ['read', 'write'] as RiskClass[],
  })),
  {
    capability: 'quality',
    operation: 'quality.clean',
    execution: 'worker',
    requiredSkills: ['data-quality-provenance'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: ['application/x-ndjson', 'text/csv'],
    defaultRisks: ['destructive', 'read', 'write'],
  },
  {
    capability: 'quality',
    operation: 'quality.profile',
    execution: 'worker',
    requiredSkills: ['data-quality-provenance'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: ['application/vnd.da.quality-report+json'],
    defaultRisks: ['read', 'write'],
  },
  {
    capability: 'statistics',
    operation: 'statistics.correlation',
    execution: 'worker',
    requiredSkills: ['statistical-analysis'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: ['application/vnd.da.statistics+json'],
    defaultRisks: ['external_code', 'read', 'write'],
  },
  ...[
    'statistics.descriptive',
    'statistics.factor_diagnostics',
    'statistics.group_compare',
    'statistics.regression',
  ].map(operation => ({
    capability: 'statistics',
    operation,
    execution: 'worker' as const,
    requiredSkills: ['statistical-analysis'],
    accepts: [
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
    ],
    produces: ['application/vnd.da.statistics+json'],
    defaultRisks: ['external_code', 'read', 'write'] as RiskClass[],
  })),
  {
    capability: 'statistics',
    operation: 'statistics.survey.analyze',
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
  {
    capability: 'validation',
    operation: 'validation.verify',
    execution: 'worker',
    requiredSkills: ['delivery-validation'],
    accepts: ['application/vnd.da.candidate-manifest+json'],
    produces: ['application/vnd.da.validation+json'],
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
