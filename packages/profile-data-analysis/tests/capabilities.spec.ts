import { describe, expect, test } from 'vitest'

import { createDataAnalysisCapabilities } from '../src/capabilities.js'


describe('Data Analysis capability catalog', () => {
  test('registers the nine initial cross-business capabilities exactly once', () => {
    const capabilities = createDataAnalysisCapabilities()

    expect(capabilities.map(item => item.id)).toEqual([
      'workspace',
      'planning',
      'acquisition',
      'quality',
      'statistics',
      'econometrics',
      'enterprise',
      'validation',
      'delivery',
    ])
    expect(new Set(capabilities.map(item => item.id)).size).toBe(9)
    expect(capabilities.every(item => item.operations.length > 0 && item.produces.length > 0)).toBe(true)
    expect(capabilities.find(item => item.id === 'quality')?.operations).toEqual([
      'quality.profile',
      'quality.clean',
    ])
    expect(capabilities.find(item => item.id === 'econometrics')?.operations).toEqual([
      'econometrics.panel',
      'econometrics.did',
      'econometrics.iv',
      'econometrics.timeseries',
    ])
    expect(capabilities.find(item => item.id === 'enterprise')?.operations).toEqual([
      'enterprise.kpi',
      'enterprise.cohort',
      'enterprise.variance',
    ])
  })
})
