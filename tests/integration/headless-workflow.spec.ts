import { createHash } from 'node:crypto'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createTask } from '../../packages/workspace/src/index.js'
import { EventStore, project } from '../../packages/workflow-core/src/index.js'
import { apply } from '../../packages/profile-data-analysis/src/index.js'
import { createFakeProfileContext } from '../../packages/profile-data-analysis/tests/offline-fixture.js'
import { createLiveWorkerCalls, runCommand } from '../../scripts/live-headless.mjs'
import { assertFullHeadlessGate, fullHeadlessPatch, assertFullSession } from '../../scripts/live-headless-workflow.mjs'
import { createWorkflowSpec, digest, expectedArguments, TOOL_ORDER } from '../fixtures/live/headless-workflow/spec.js'
import { validateApproval } from '../fixtures/live/headless-workflow/index.js'

const roots: string[] = []
// Four serial 90-second Worker budgets, plus setup and independent read-back.
// This checks correctness across supported filesystems, not end-to-end latency.
const fullWorkflowTimeoutMs = 4 * 90_000 + 60_000
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const fakeTask = { taskId: '20260908-test', taskRoot: path.resolve('try/test-task'), workspaceRoot: path.resolve('try') }
const spec = () => createWorkflowSpec(fakeTask, createLiveWorkerCalls(fakeTask), Date.now() + 60000)

test('the full entry requires explicit opt-in and preserves the official driver', () => {
  expect(() => assertFullHeadlessGate({})).toThrow('OPT_IN_REQUIRED')
  expect(() => assertFullHeadlessGate({ DA_RUN_LIVE_HEADLESS: '1', DSH_HOME: 'relative' })).toThrow('DSH_HOME_REQUIRED')
  expect(fullHeadlessPatch()).not.toContain('disabled')
})

test('a rejected request cannot be replayed or altered under the permitted digest', () => {
  const value = spec(), args = value.workers[0], seen = new Set()
  const call = { type: 'tool/call', data: { callId: 'denied', name: 'worker_run', arguments: JSON.stringify(args) } }
  const request = { callId: 'denied', toolName: 'worker_run', agent: { session: { events: [call] } },
    reason: `worker_run (${args.stageId}/${args.runId}): external_code, read, write; argsDigest=${digest(args)}` }
  expect(validateApproval(request, value, 1, [], seen)).toBe('rejected')
  expect(() => validateApproval(request, value, 1, [], seen)).toThrow('SCOPE_INVALID')
  call.data.arguments = JSON.stringify({ ...args, outputDir: 'input' })
  expect(() => validateApproval(request, value, 1, [], new Set())).toThrow('ARGS_CHANGED')
})

test('publication approval changes when an artifact hash is substituted', () => {
  const value = spec()
  const artifacts = [{ path: 'output/candidate/live-report/report.docx', sha256: 'a'.repeat(64), mediaType: 'application/docx' }]
  const args = expectedArguments(value, 6, artifacts)
  args.artifacts[0].sha256 = 'b'.repeat(64)
  const request = { callId: 'publish', toolName: 'delivery_publish', agent: { session: { events: [
    { type: 'tool/call', data: { callId: 'publish', name: 'delivery_publish', arguments: JSON.stringify(args) } },
  ] } }, reason: 'untrusted approval' }
  expect(() => validateApproval(request, value, 6, artifacts, new Set())).toThrow('ARGS_CHANGED')
})

test('plan approval permits equivalent absolute paths and an empty retry list but rejects changed scope', () => {
  const value = spec()
  const args = { ...value.planRequest, taskRoot: process.platform === 'win32'
    ? value.planRequest.taskRoot.toUpperCase().replaceAll('\\', '/') : value.planRequest.taskRoot,
    retryStageIds: [] as string[] }
  const event = { type: 'tool/call', data: { callId: 'plan', name: 'workflow_plan', arguments: JSON.stringify(args) } }
  const request = { callId: 'plan', toolName: 'workflow_plan', agent: { session: { events: [event] } },
    reason: `Approve workflow plan version 1; task=${value.taskId}; planDigest=${createHash('sha256').update(JSON.stringify(args.plan)).digest('hex')}\n` }
  expect(validateApproval(request, value, 0, [], new Set())).toBe('allowed-once')
  for (const changed of [{ ...args, retryStageIds: ['S001-quality-profile'] },
    { ...args, taskRoot: path.resolve('try/other-task') }, { ...args, taskRoot: path.relative(process.cwd(), value.taskRoot) }]) {
    event.data.arguments = JSON.stringify(changed)
    expect(() => validateApproval(request, value, 0, [], new Set())).toThrow('ARGS_CHANGED')
  }
})

test('the full session gate rejects duplicate approval IDs despite success counts', () => {
  const events = TOOL_ORDER.flatMap((name, index) => [
    { type: 'tool/call', data: { name, callId: `call-${index}` } },
    { type: 'approval/asked', data: { id: index === 2 ? 'id-1' : `id-${index}`, callId: `call-${index}` } },
    { type: 'approval/decided', data: { id: `id-${index}`, outcome: index === 1 ? 'rejected' : 'allowed-once' } },
  ])
  const summary = { exactModelEvidence: true, allToolResultsPaired: true, toolCalls: 7, workerCalls: 5,
    approvalsAsked: 7, approvalsDecided: 7, assistantMessages: 8, eventTypes: ['assistant/chunk', 'assistant/message'] }
  const policy = { modelCalls: 8, unexpected: 0, approvals: TOOL_ORDER.map((_, index) => ({ callId: `call-${index}` })) }
  expect(() => assertFullSession({ summary, events }, policy)).toThrow('CORRELATION_INVALID')
  events.find(event => event.type === 'approval/asked' && event.data.callId === 'call-2')!.data.id = 'id-2'
  expect(assertFullSession({ summary, events }, policy).freshRequestIds).toBe(7)
})

test('the exact five-stage fixture uses the real Python Worker and publishes a readable independently recomputed report', async () => {
  const root = await mkdtemp(path.resolve('try/headless-full-test-')); roots.push(root)
  const workspaceRoot = path.join(root, 'workspace')
  const task = await createTask({ workspaceRoot, date: '20260908', slug: 'headless-test', title: '完整验收' })
  await cp(path.resolve('tests/fixtures/live/small-analysis-task/input/data.csv'), path.join(task.taskRoot, 'input/data.csv'))
  const original = await readFile(path.join(task.taskRoot, 'input/data.csv'))
  const value = createWorkflowSpec({ ...task, workspaceRoot }, createLiveWorkerCalls(task), Date.now() + fullWorkflowTimeoutMs)
  const context = createFakeProfileContext()
  context.dataAnalysis.workspaceRoot = workspaceRoot
  context.dataAnalysis.pythonCommand = path.resolve('.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  let index = 0
  vi.spyOn(context.approval, 'request').mockImplementation(async () => index === 1 ? 'rejected' : 'allowed-once')
  const fetch = vi.fn(() => { throw new Error('offline test accessed network') }); vi.stubGlobal('fetch', fetch)
  const dispose = await apply(context, context.dataAnalysis)
  const store = new EventStore(task.taskRoot)
  const state = async () => { const events = []; for await (const event of store.read(task.taskId)) events.push(event); return project(events) }
  try {
    for (index = 0; index < TOOL_ORDER.length; index++) {
      const name = TOOL_ORDER[index]!, args = expectedArguments(value, index, index === 0 ? [] : (await state()).artifacts)
      const tool = context.tools.catalog.find(tool => tool.name === name)!
      const execute = tool.execute as (args: unknown, execution: unknown) => Promise<unknown>
      const invoke = async () => {
        const execution = { name, arguments: args, agent: context.agent, callId: `call-${index}`, signal: new AbortController().signal }
        const decision = await context.handlers.get('tools/pre-execute')![0]!(execution, () => ({ kind: 'allow' })) as { kind: string; reason: string }
        if (decision.kind === 'ask') {
          // This offline seam resolves the policy decision; real approval IDs are
          // separately read from the official live SessionStore by the runner.
          const approval = { ...execution, toolName: name, reason: decision.reason, agent: { session: { events: [
            { type: 'tool/call', data: { callId: execution.callId, name, arguments: JSON.stringify(args) } },
          ] } } }
          const outcome = validateApproval(approval, value, index, (await state()).artifacts, new Set())
          if (outcome === 'rejected') return { status: 'denied' }
        } else expect(decision.kind).toBe('allow')
        return execute(args, execution)
      }
      if (index === 1) {
        await expect(invoke()).resolves.toEqual({ status: 'denied' })
        expect((await state()).stages[value.workers[0].stageId]?.status).toBe('pending')
      } else {
        const result = await invoke() as { status?: string }
        expect(result.status).not.toBe('error')
      }
    }
    expect(Object.values((await state()).stages).every(stage => stage.status === 'completed')).toBe(true)
    const reportFile = path.join(root, 'readback.json')
    const verification = await runCommand(context.dataAnalysis.pythonCommand,
      [path.resolve('scripts/verify-live-statistics.py'), task.taskRoot, reportFile], { cwd: root, env: process.env, timeoutMs: 30000 })
    expect(verification.code, verification.stderr).toBe(0)
    expect(JSON.parse(await readFile(reportFile, 'utf8'))).toMatchObject({ passed: true, rows: 12, docxReadable: true })
    expect(await readFile(path.join(task.taskRoot, 'input/data.csv'))).toEqual(original)
    const candidate = await readFile(path.join(task.taskRoot, 'output/candidate/live-report/report.docx'))
    const final = await readFile(path.join(task.taskRoot, 'output/final/v001/report.docx'))
    expect(createHash('sha256').update(candidate).digest('hex')).toBe(createHash('sha256').update(final).digest('hex'))
    expect(fetch).not.toHaveBeenCalled()
  } finally { dispose() }
}, fullWorkflowTimeoutMs)
