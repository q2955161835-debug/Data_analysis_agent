import type { RiskClass } from './approval.js'


const DEFAULT_OPERATION_RISKS: Readonly<Record<string, readonly RiskClass[]>> = {
  'acquisition.crawl': ['external_code', 'network', 'read', 'write'],
  'acquisition.http_table': ['external_code', 'network', 'read', 'write'],
  'delivery.package': ['external_code', 'read', 'write'],
  'delivery.publish': ['write'],
  'econometrics.did': ['external_code', 'read', 'write'],
  'econometrics.iv': ['external_code', 'read', 'write'],
  'econometrics.panel': ['external_code', 'read', 'write'],
  'econometrics.timeseries': ['external_code', 'read', 'write'],
  'enterprise.cohort': ['read', 'write'],
  'enterprise.kpi': ['read', 'write'],
  'enterprise.variance': ['read', 'write'],
  'quality.clean': ['destructive', 'read', 'write'],
  'quality.profile': ['read', 'write'],
  'statistics.correlation': ['external_code', 'read', 'write'],
  'statistics.contingency': ['external_code', 'read', 'write'],
  'statistics.frequency': ['external_code', 'read', 'write'],
  'statistics.logistic': ['external_code', 'read', 'write'],
  'statistics.descriptive': ['external_code', 'read', 'write'],
  'statistics.factor_diagnostics': ['external_code', 'read', 'write'],
  'statistics.group_compare': ['external_code', 'read', 'write'],
  'statistics.regression': ['external_code', 'read', 'write'],
  'statistics.survey.analyze': ['external_code', 'read', 'write'],
  'survey.analyze': ['external_code', 'read', 'write'],
  'validation.verify': ['external_code', 'read', 'write'],
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


export function operationDefaultRisks(operation: string): RiskClass[] {
  return [...(DEFAULT_OPERATION_RISKS[operation] ?? [])].sort()
}


export function operationInvocationRisks(operation: string, parameters: unknown): RiskClass[] {
  const defaults = operationDefaultRisks(operation)
  if (operation !== 'quality.clean') return defaults
  const actions = record(parameters)?.actions
  if (!Array.isArray(actions)) return defaults
  const highImpact = actions.some(action => {
    const kind = record(action)?.kind
    return kind === 'impute' || kind === 'drop_exact_duplicates'
  })
  return highImpact ? defaults : defaults.filter(risk => risk !== 'destructive')
}
