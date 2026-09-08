import { cp, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createLiveWorkerCalls, workerCallDigest } from './live-headless.mjs'

export function createRecoverySpec(task, deadline, sessionId, childSessionId) {
  const call = createLiveWorkerCalls(task)[0]
  const first = { ...call, runId: 'timeout-first', outputDir: `work/stages/${call.stageId}/runs/timeout-first`,
    limits: { ...call.limits, timeoutSeconds: 1 } }
  const second = { ...call, runId: 'recovery-second', outputDir: `work/stages/${call.stageId}/runs/recovery-second` }
  const plan = version => ({ schemaVersion: '1.0', taskId: task.taskId, planVersion: version, stages: [{
    id: call.stageId, capability: call.capability, operation: call.operation, dependsOn: [],
    skills: ['data-quality-provenance'], inputs: call.inputs, outputs: [],
    risks: ['external_code', 'read', 'write'], acceptance: [],
  }] })
  const request = (version, retry = false) => ({ taskId: task.taskId, taskRoot: task.taskRoot,
    plan: plan(version), reason: retry ? 'Explicit recovery from first Worker timeout' : 'Controlled recovery test',
    ...(retry ? { retryStageIds: [call.stageId] } : {}) })
  const prefix = 'This is an authorized bounded integration test with public synthetic data. Use only workflow_plan and worker_run. Do not read files, use shell, or create other tasks. '
  return {
    schemaVersion: 1, ...task, childTaskId: `${task.taskId}-fork`, sessionId, childSessionId,
    deadline, maxModelCalls: 12, maxTokens: 2048, provider: 'deepseek-official', model: 'deepseek-v4-flash',
    stageId: call.stageId, plans: [1, 2, 3, 4].map(plan), workers: [first, second],
    initialPrompt: prefix + `Call workflow_plan once with ${JSON.stringify(request(1))}. Wait for the decision. Do not call worker_run.`,
    deniedPrompt: prefix + `The interrupted request has no approval. Propose a fresh plan with ${JSON.stringify(request(2))}. If denied, explain briefly and stop immediately. Do not call worker_run.`,
    retryPrompt: prefix + `A new user request authorizes proposing ${JSON.stringify(request(3))}. Wait for approval, then call worker_run using ${JSON.stringify(first)}. `
      + `If the Worker reports a retryable timeout, explain that a new approval and runId are required, and call workflow_plan using ${JSON.stringify(request(4, true))}. `
      + `After approval, call worker_run using ${JSON.stringify(second)}. After success, stop and report the real result. Do not invent additional tool calls.`,
  }
}

export function expectedWorkerReasons(spec) {
  return spec.workers.map(call => `worker_run (${call.stageId}/${call.runId}): external_code, read, write; argsDigest=${workerCallDigest(call)}`)
}

export async function prepareRecoveryRuntime(projectRoot, runtimeRoot, taskRoot) {
  await cp(path.join(projectRoot, 'skills', 'core'), path.join(runtimeRoot, 'skills', 'core'), { recursive: true, force: false })
  const moduleRoot = path.join(runtimeRoot, 'python', 'da_worker')
  await mkdir(moduleRoot, { recursive: true })
  await writeFile(path.join(moduleRoot, '__init__.py'), '', { flag: 'wx' })
  // Only this isolated synthetic task is eligible for the once-only delay.
  // The second invocation delegates to the unchanged production Python CLI.
  const source = `import json, pathlib, runpy, sys, time
request_file = pathlib.Path(sys.argv[sys.argv.index('--request') + 1])
request = json.loads(request_file.read_text(encoding='utf-8'))
task_root = pathlib.Path(${JSON.stringify(taskRoot)}).resolve()
if pathlib.Path(request['taskRoot']).resolve() != task_root:
    raise RuntimeError('LIVE_RECOVERY_WORKER_TASK_MISMATCH')
marker = task_root / 'work' / 'recovery-first-worker.json'
if not marker.exists():
    marker.write_text(json.dumps({'runId': request['runId'], 'status': 'entered-real-worker-process'}), encoding='utf-8')
    time.sleep(60)
    raise RuntimeError('LIVE_RECOVERY_TIMEOUT_NOT_ENFORCED')
sys.path.insert(0, ${JSON.stringify(path.join(projectRoot, 'python'))})
sys.modules.pop('da_worker', None)
sys.argv = ['da_worker.cli', *sys.argv[1:]]
runpy.run_module('da_worker.cli', run_name='__main__')
`
  await writeFile(path.join(moduleRoot, 'cli.py'), source, { flag: 'wx' })
}
