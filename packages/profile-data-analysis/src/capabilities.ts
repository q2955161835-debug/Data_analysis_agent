import type { CapabilityDescriptor } from '@data-analysis-agent/workflow-core'


export function createDataAnalysisCapabilities(): CapabilityDescriptor[] {
  return [
    {
      id: 'workspace',
      operations: ['workspace.prepare'],
      requiredSkills: ['task-workspace'],
      accepts: [],
      produces: ['application/vnd.da.workspace+json'],
      defaultRisks: ['write'],
    },
    {
      id: 'planning',
      operations: ['planning.compile'],
      requiredSkills: ['requirement-plan', 'adaptive-analysis-workflow'],
      accepts: ['application/vnd.da.workspace+json'],
      produces: ['application/vnd.da.workflow-plan+json'],
      defaultRisks: ['read'],
    },
    {
      id: 'acquisition',
      operations: ['acquisition.collect'],
      requiredSkills: ['workspace-scraping', 'web-scraping'],
      accepts: [
        'application/vnd.da.workflow-plan+json',
        'application/vnd.da.acquisition-request+json',
      ],
      produces: ['application/vnd.da.dataset+json'],
      defaultRisks: ['network', 'write'],
    },
    {
      id: 'quality',
      operations: ['quality.profile', 'quality.clean'],
      requiredSkills: ['data-quality-provenance'],
      accepts: ['application/vnd.da.dataset+json'],
      produces: ['application/vnd.da.clean-dataset+json', 'application/vnd.da.quality-report+json'],
      defaultRisks: ['read', 'write'],
    },
    {
      id: 'statistics',
      operations: [
        'statistics.survey.analyze',
        'statistics.descriptive',
        'statistics.group_compare',
        'statistics.correlation',
        'statistics.regression',
        'statistics.frequency',
        'statistics.contingency',
        'statistics.logistic',
        'statistics.factor_diagnostics',
      ],
      requiredSkills: ['statistical-analysis'],
      accepts: ['application/vnd.da.clean-dataset+json'],
      produces: ['application/vnd.da.statistics+json'],
      defaultRisks: ['read', 'external_code'],
    },
    {
      id: 'econometrics',
      operations: [
        'econometrics.panel',
        'econometrics.did',
        'econometrics.iv',
        'econometrics.timeseries',
      ],
      requiredSkills: ['econometrics-analysis'],
      accepts: [
        'application/vnd.da.clean-dataset+json',
        'application/vnd.da.econometrics-diagnostic-request+json',
      ],
      produces: ['application/vnd.da.econometrics+json'],
      defaultRisks: ['read', 'external_code'],
    },
    {
      id: 'enterprise',
      operations: ['enterprise.kpi', 'enterprise.cohort', 'enterprise.variance'],
      requiredSkills: ['enterprise-analysis'],
      accepts: ['application/vnd.da.statistics+json', 'application/vnd.da.econometrics+json'],
      produces: ['application/vnd.da.enterprise-analysis+json'],
      defaultRisks: ['read'],
    },
    {
      id: 'validation',
      operations: ['validation.verify'],
      requiredSkills: ['delivery-validation'],
      accepts: [
        'application/vnd.da.statistics+json',
        'application/vnd.da.econometrics+json',
        'application/vnd.da.enterprise-analysis+json',
        'application/vnd.da.candidate-artifact',
      ],
      produces: ['application/vnd.da.validation+json'],
      defaultRisks: ['read', 'external_code'],
    },
    {
      id: 'delivery',
      operations: ['delivery.produce', 'delivery.publish'],
      requiredSkills: ['deliverable-production', 'anti-defensive-writing'],
      accepts: ['application/vnd.da.validation+json'],
      produces: ['application/vnd.da.final-artifact'],
      defaultRisks: ['write'],
    },
  ]
}
