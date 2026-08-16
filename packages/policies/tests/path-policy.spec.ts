import { describe, expect, test } from 'vitest'

import type { ProjectToolCall } from '@data-analysis-agent/harness-adapter'
import { evaluateMonotonicBoundary } from '../src/path-policy.js'


function call(args: Record<string, unknown>): ProjectToolCall {
  return {
    toolName: 'worker_run',
    taskId: 'task-1',
    stageId: 'stage-1',
    runId: 'run-1',
    args: { taskId: 'task-1', stageId: 'stage-1', runId: 'run-1', ...args },
  }
}


describe('monotonic task boundary', () => {
  test('allows task-relative inputs and output directories', () => {
    expect(evaluateMonotonicBoundary(call({
      taskRoot: 'D:\\workspace\\tasks\\task-1',
      inputs: [{ path: 'input/data.csv' }],
      outputDir: 'work/stages/stage-1/runs/run-1',
    }), { taskId: 'task-1', taskRoot: 'D:\\workspace\\tasks\\task-1' })).toEqual({ kind: 'allow' })
  })

  test.each([
    [{ taskRoot: 'D:\\other' }, 'POLICY_TASK_ROOT_CHANGED'],
    [{ outputDir: '..\\outside' }, 'POLICY_PATH_ESCAPE'],
    [{ outputDir: 'C:\\outside' }, 'POLICY_PATH_ESCAPE'],
    [{ parameters: { apiKey: 'synthetic-secret' } }, 'POLICY_CREDENTIAL_IN_ARGUMENTS'],
    [{ permanentDelete: true, path: 'output/candidate/report.docx' }, 'POLICY_IRREVERSIBLE_DELETE_DENIED'],
  ])('denies immutable boundary bypass %#', (args, reason) => {
    expect(evaluateMonotonicBoundary(call(args), {
      taskId: 'task-1', taskRoot: 'D:\\workspace\\tasks\\task-1',
    })).toEqual({ kind: 'deny', reason })
  })
})
