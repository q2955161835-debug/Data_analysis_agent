import { describe, expect, test } from 'vitest'

import { classifyToolRisk } from '../src/harness-plugin.js'
import { operationDefaultRisks, operationInvocationRisks } from '../src/operation-risk.js'


describe('operation-aware risk classification', () => {
  test('shares conservative default risks with the operation catalog', () => {
    expect(operationDefaultRisks('quality.clean')).toEqual(['destructive', 'read', 'write'])
    expect(operationDefaultRisks('quality.profile')).toEqual(['read', 'write'])
  })

  test('marks imputation and deletion worker calls destructive but not trim-only cleaning', () => {
    const worker = (kind: string) => classifyToolRisk('worker_run', {
      operation: 'quality.clean',
      parameters: { actions: [{ kind, fields: ['name'] }] },
      outputDir: 'work/stages/S001-quality/runs/run-001',
    })

    expect(worker('impute')).toEqual(['destructive', 'external_code', 'read', 'write'])
    expect(worker('drop_exact_duplicates')).toEqual(['destructive', 'external_code', 'read', 'write'])
    expect(worker('trim_text')).toEqual(['external_code', 'read', 'write'])
    expect(operationInvocationRisks('quality.clean', {})).toContain('destructive')
  })
})
