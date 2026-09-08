import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseWorkerRequest } from '../../packages/contracts/src/index.js'
import { createPolicyEngine } from '../../packages/policies/src/harness-plugin.js'
import { evaluateMonotonicBoundary } from '../../packages/policies/src/path-policy.js'

const taskRoot = path.resolve('try/security-owned-task')
const args = { taskId: 'task', taskRoot, stageId: 'stage', runId: 'run', outputDir: 'work/stages/stage/runs/run' }
const call = { toolName: 'worker_run', taskId: 'task', stageId: 'stage', runId: 'run', args }

describe('execution security boundaries', () => {
  it.each(['bash', 'python', 'code_runtime', 'exec', 'shell', 'future_custom_tool'])(
    'denies arbitrary execution tool %s before any approval or workflow lookup', toolName => {
      const engine = createPolicyEngine({ taskId: 'task', taskRoot, getState() { throw new Error('must not consult state') } })
      expect(engine.monotonic({ ...call, toolName })).toEqual({ kind: 'deny', reason: 'POLICY_UNTRUSTED_TOOL_DENIED' })
      expect(engine.evaluate({ ...call, toolName })).toEqual({ kind: 'deny', reason: 'POLICY_UNTRUSTED_TOOL_DENIED' })
    },
  )
  it.each(['C:outside.csv', '\\\\server\\share\\data.csv', 'input/data.csv:stream', 'input/NUL.csv',
    'input/name.csv.', 'input/name.csv ', 'input/AUX/deep.csv', 'input/' + 'x'.repeat(201)])(
    'denies ambiguous Windows path %s before an approval', input => {
      expect(evaluateMonotonicBoundary({ ...call, args: { ...args, inputs: [{ path: input }] } }, { taskId: 'task', taskRoot }))
        .toEqual({ kind: 'deny', reason: 'POLICY_PATH_ESCAPE' })
    },
  )
  it('keeps memory limits optional and rejects null or out-of-range values', () => {
    const request = { ...args, schemaVersion: '1.0', capability: 'quality', operation: 'quality.profile',
      inputs: [], parameters: { inferFields: true }, limits: { timeoutSeconds: 30, maxOutputBytes: 1024 } }
    const { taskId: _taskId, ...worker } = request
    expect(parseWorkerRequest(worker).limits.maxMemoryBytes).toBeUndefined()
    expect(parseWorkerRequest({ ...worker, limits: { ...worker.limits, maxMemoryBytes: 67108864 } }).limits.maxMemoryBytes).toBe(67108864)
    for (const value of [null, 0, 67108863, 8589934593]) {
      expect(() => parseWorkerRequest({ ...worker, limits: { ...worker.limits, maxMemoryBytes: value } })).toThrow()
    }
  })
})
