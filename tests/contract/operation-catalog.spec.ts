import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { createOperationCatalog } from '../../packages/profile-data-analysis/src/operation-catalog.js'
import { operationDefaultRisks } from '../../packages/policies/src/operation-risk.js'


function resolvePython(): string {
  const configured = process.env.DA_PYTHON?.trim()
  if (configured) return configured
  const projectPython = process.platform === 'win32'
    ? path.resolve('.venv', 'Scripts', 'python.exe')
    : path.resolve('.venv', 'bin', 'python')
  if (existsSync(projectPython)) return projectPython
  return process.platform === 'win32' ? 'python' : 'python3'
}


function readPythonCatalog(): unknown[] {
  const pythonPath = path.resolve('python')
  const completed = spawnSync(
    resolvePython(),
    ['-c', 'import json; from da_worker.operations import create_default_registry; print(json.dumps(create_default_registry().catalog()))'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PYTHONPATH: process.env.PYTHONPATH
          ? `${pythonPath}${path.delimiter}${process.env.PYTHONPATH}`
          : pythonPath,
      },
    },
  )
  expect(completed.error).toBeUndefined()
  expect(completed.status, completed.stderr).toBe(0)
  return JSON.parse(completed.stdout) as unknown[]
}


describe('operation catalog contract', () => {
  test('keeps the TypeScript worker subset equal to the live Python catalog', () => {
    const typescriptWorkerCatalog = createOperationCatalog()
      .filter(item => item.execution === 'worker')
      .map(({ capability, operation, execution, accepts, produces, requiredSkills, defaultRisks }) => ({
        capability,
        operation,
        execution,
        inputMediaTypes: accepts,
        outputMediaTypes: produces,
        requiredSkills,
        defaultRisks,
      }))

    expect(typescriptWorkerCatalog).toEqual(readPythonCatalog())
  }, 20_000)

  test('does not advertise planned but unavailable operations', () => {
    const keys = createOperationCatalog().map(item => `${item.capability}/${item.operation}`)

    expect(keys).toEqual([
      'acquisition/acquisition.crawl',
      'acquisition/acquisition.http_table',
      'delivery/delivery.package',
      'delivery/delivery.publish',
      'econometrics/econometrics.did',
      'econometrics/econometrics.iv',
      'econometrics/econometrics.panel',
      'econometrics/econometrics.timeseries',
      'enterprise/enterprise.cohort',
      'enterprise/enterprise.kpi',
      'enterprise/enterprise.variance',
      'quality/quality.clean',
      'quality/quality.profile',
      'statistics/statistics.contingency',
      'statistics/statistics.correlation',
      'statistics/statistics.descriptive',
      'statistics/statistics.factor_diagnostics',
      'statistics/statistics.frequency',
      'statistics/statistics.group_compare',
      'statistics/statistics.logistic',
      'statistics/statistics.regression',
      'statistics/statistics.survey.analyze',
      'statistics/survey.analyze',
      'validation/validation.verify',
    ])
    expect(new Set(keys).size).toBe(keys.length)
  })

  test('keeps policy operation risks equal to catalog defaults', () => {
    for (const operation of createOperationCatalog()) {
      expect(operation.defaultRisks).toEqual(operationDefaultRisks(operation.operation))
    }
  })
})
