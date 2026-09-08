import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { evaluateMonotonicBoundary, equivalentTaskPath } from '../../packages/policies/src/path-policy.js'
import { assertWorkerTaskBoundary, type ScopedWorkerRequest } from '../../packages/tools/src/worker-tool.js'

describe('native task path identity', () => {
  const taskRoot = path.resolve('try/CaseSensitiveTask')
  const request: ScopedWorkerRequest = {
    taskId: 'task', taskRoot, schemaVersion: '1.0', stageId: 'stage', runId: 'run',
    capability: 'quality', operation: 'quality.profile', inputs: [], parameters: {},
    outputDir: 'work/stages/stage/runs/run', limits: { timeoutSeconds: 10, maxOutputBytes: 1024 },
  }
  const call = (root: string) => ({ toolName: 'worker_run', taskId: 'task', stageId: 'stage', runId: 'run', args: { ...request, taskRoot: root } })
  it('accepts a lexically equivalent native path in policy and execution', () => {
    const equivalent = path.join(taskRoot, '..', 'CaseSensitiveTask')
    expect(equivalentTaskPath(taskRoot, equivalent)).toBe(true)
    expect(evaluateMonotonicBoundary(call(equivalent), { taskId: 'task', taskRoot })).toEqual({ kind: 'allow' })
    expect(() => assertWorkerTaskBoundary({ ...request, taskRoot: equivalent }, () => taskRoot)).not.toThrow()
  })
  it('folds task root case only on Windows', () => {
    const differentCase = path.resolve('try/casesensitivetask')
    const matches = process.platform === 'win32'
    expect(equivalentTaskPath(taskRoot, differentCase)).toBe(matches)
    expect(evaluateMonotonicBoundary(call(differentCase), { taskId: 'task', taskRoot }).kind).toBe(matches ? 'allow' : 'deny')
    const check = () => assertWorkerTaskBoundary({ ...request, taskRoot: differentCase }, () => taskRoot)
    if (matches) expect(check).not.toThrow()
    else expect(check).toThrow('Worker taskRoot differs from the trusted boundary')
  })
  it('does not convert a POSIX backslash into a directory separator', () => {
    const left = path.resolve('try/a/b')
    const right = path.resolve('try/a\\b')
    expect(equivalentTaskPath(left, right)).toBe(process.platform === 'win32')
  })
})
