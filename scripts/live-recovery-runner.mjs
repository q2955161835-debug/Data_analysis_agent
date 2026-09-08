import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import { buildTarballs, createLiveProfileManifest, createPnpmEnvironment, runCommand,
  snapshotSessionPaths, readOwnedSessions, cleanupOwnedSessions } from './live-headless.mjs'
import { lockedHarnessOverrides, stopOwnedProcess } from './live-web.mjs'
import { compatibilityChildEnvironment } from './compat-environment.mjs'
import { createRecoverySpec, expectedWorkerReasons, prepareRecoveryRuntime } from './live-recovery-fixture.mjs'
import { readJson, writeJson, reasonDigest } from '../tests/fixtures/live/recovery-driver/protocol.js'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const IDENTITY = '@data-analysis-agent/live-recovery-profile'
const FIXTURE = '@data-analysis-agent/live-recovery-driver'
const fail = code => { throw new Error(code) }
const local = name => import(pathToFileURL(path.join(PROJECT_ROOT, 'packages', name, 'dist', 'index.js')).href)
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

export function recoveryProfilePatch() {
  return '- id: headless-runner\n  disabled: true\n- insert:\n    - id: live-recovery-driver\n'
    + `      name: '${FIXTURE}'\n`
}

async function runPnpm(args, cwd, deadline) {
  const result = await runCommand(process.platform === 'win32' ? 'corepack.cmd' : 'corepack', ['pnpm', ...args], {
    cwd, env: createPnpmEnvironment(), shell: process.platform === 'win32', timeoutMs: Math.max(1, deadline - Date.now()),
  })
  if (result.code !== 0 || result.timedOut) fail('LIVE_RECOVERY_DEPENDENCY_COMMAND_FAILED')
}

function startPhase(profileDir, profileName, dshHome, spec, controlRoot, runtimeRoot, phase) {
  const child = spawn(process.execPath, [path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    '--profile', profileName, 'Controlled recovery test'], {
    cwd: spec.workspaceRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...compatibilityChildEnvironment(process.env), DSH_HOME: dshHome,
      DA_WORKSPACE_ROOT: spec.workspaceRoot, DA_PROJECT_ROOT: runtimeRoot,
      DA_PYTHON: path.join(PROJECT_ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
      DA_RECOVERY_CONTROL_ROOT: controlRoot, DA_RECOVERY_PHASE: phase,
      TEMP: path.join(PROJECT_ROOT, 'try', 'tmp'), TMP: path.join(PROJECT_ROOT, 'try', 'tmp'),
      DSH_TELEMETRY_DISABLED: '1' },
  })
  const state = { child, closed: false, code: undefined, outputBytes: 0 }
  const count = chunk => {
    state.outputBytes += Buffer.byteLength(chunk)
    if (state.outputBytes > 4_000_000) void stopOwnedProcess(child).catch(() => {})
  }
  child.stdout.on('data', count)
  child.stderr.on('data', count)
  child.on('error', () => { state.closed = true; state.code = 'spawn-error' })
  child.on('close', code => { state.closed = true; state.code = code })
  return state
}

async function waitFile(filename, state, deadline, failureFile) {
  while (Date.now() < deadline) {
    if (failureFile && existsSync(failureFile)) fail((await readJson(failureFile)).code)
    if (existsSync(filename)) return readJson(filename)
    if (state.closed) fail('LIVE_RECOVERY_PROCESS_EXITED_EARLY')
    await setTimeout(100)
  }
  fail('LIVE_RECOVERY_TOTAL_TIMEOUT')
}

export async function validateRecoveryApproval(request, spec, phase, seen, taskRoot) {
  if (request.sessionId !== spec.sessionId || request.digest !== reasonDigest(request.reason)) fail('LIVE_RECOVERY_APPROVAL_INVALID')
  if (seen.has(request.digest)) fail('LIVE_RECOVERY_APPROVAL_REPLAY')
  let decision
  if (request.tool === 'workflow_plan') {
    const { PlanStore, EventStore } = await local('workflow-core')
    const current = await new PlanStore(taskRoot).latest(spec.taskId)
    const expectedVersion = phase === 'start' ? 1 : seen.size === 0 ? 2 : seen.size === 1 ? 3 : 4
    if (!equal(current, spec.plans[expectedVersion - 1]) || !request.reason.startsWith(`Approve workflow plan version ${expectedVersion};`)) {
      fail('LIVE_RECOVERY_PLAN_SCOPE_CHANGED')
    }
    const events = []
    for await (const event of new EventStore(taskRoot).read(spec.taskId)) events.push(event)
    const proposal = events.filter(event => ['plan.proposed', 'plan.revised'].includes(event.type)).at(-1)
    if (!equal(proposal.payload.retryStageIds ?? [], expectedVersion === 4 ? [spec.stageId] : [])) fail('LIVE_RECOVERY_RETRY_SCOPE_CHANGED')
    decision = expectedVersion === 2 ? 'denied' : 'approved'
  } else if (request.tool === 'worker_run') {
    if (!expectedWorkerReasons(spec).includes(request.reason)) fail('LIVE_RECOVERY_WORKER_SCOPE_CHANGED')
    decision = 'approved'
  } else fail('LIVE_RECOVERY_UNEXPECTED_APPROVAL')
  seen.add(request.digest)
  return { sessionId: spec.sessionId, digest: request.digest, decision }
}

async function workflowEvents(spec) {
  const { EventStore } = await local('workflow-core')
  const events = []
  for await (const event of new EventStore(spec.taskRoot).read(spec.taskId)) events.push(event)
  return events
}

export async function verifyRecoveryResult(spec, result, sessions) {
  const { EventStore, project } = await local('workflow-core')
  const events = await workflowEvents(spec)
  const failures = events.filter(event => event.type === 'stage.failed')
  const starts = events.filter(event => event.type === 'stage.started')
  const state = project(events)
  if (failures.length !== 1 || failures[0].payload.error?.code !== 'WORKER_TIMEOUT'
    || !failures[0].payload.error.retryable || starts.length !== 2
    || !equal(starts.map(event => event.runId), spec.workers.map(call => call.runId))
    || state.stages[spec.stageId]?.status !== 'completed' || state.approvals['plan:2'] !== undefined
    || state.planVersion !== 4) fail('LIVE_RECOVERY_WORKFLOW_EVIDENCE_INVALID')
  const childRoot = path.join(spec.workspaceRoot, 'tasks', spec.childTaskId)
  const childEvents = []
  for await (const event of new EventStore(childRoot).read(spec.childTaskId)) childEvents.push(event)
  if (Object.keys(project(childEvents).approvals).length !== 0
    || result.childParentSession !== spec.sessionId) fail('LIVE_RECOVERY_FORK_EVIDENCE_INVALID')
  for (const evidence of result.inheritedEvidence) {
    if (!/^input\/evidence\/\d+\.[a-z0-9]+$/u.test(evidence.path)) fail('LIVE_RECOVERY_FORK_EVIDENCE_INVALID')
    const digest = createHash('sha256').update(await readFile(path.join(childRoot, evidence.path))).digest('hex')
    if (digest !== evidence.sha256) fail('LIVE_RECOVERY_FORK_EVIDENCE_INVALID')
  }
  const marker = await readJson(path.join(spec.taskRoot, 'work', 'recovery-first-worker.json'))
  if (marker.runId !== spec.workers[0].runId) fail('LIVE_RECOVERY_TIMEOUT_NOT_REAL')
  const source = sessions.find(session => session.summary?.sessionId === spec.sessionId || session.sessionId === spec.sessionId)
  if (!source || source.summary.exactModelEvidence !== true || source.summary.workerCalls !== 2
    || source.summary.toolCalls !== 6 || source.summary.toolResults !== 6
    || source.summary.allToolResultsPaired !== true || source.summary.approvalsAsked !== 6
    || source.summary.approvalsDecided !== 5 || !sessions.some(session => session.summary.sessionId === spec.childSessionId)) {
    fail('LIVE_RECOVERY_SESSION_EVIDENCE_MISSING')
  }
  return { attempts: starts.length, timeoutCode: failures[0].payload.error.code,
    planVersion: state.planVersion, childApprovals: 0, evidenceCount: result.inheritedEvidence.length,
    session: source.summary }
}

export async function runLiveRecovery(environment = process.env) {
  const dshHome = environment.DSH_HOME
  if (!path.isAbsolute(dshHome ?? '') || !existsSync(dshHome)) fail('LIVE_RECOVERY_DSH_HOME_UNAVAILABLE')
  const startedAt = Date.now()
  const deadline = startedAt + 720_000
  const runId = `recovery-${randomUUID()}`
  const runRoot = path.join(PROJECT_ROOT, 'try', 'live-artifacts', runId)
  const profileName = `data-analysis-${runId}`
  const profileDir = path.join(dshHome, 'profiles', profileName)
  const controlRoot = path.join(runRoot, 'control')
  const runtimeRoot = path.join(runRoot, 'runtime')
  let active
  let before
  let spec
  let passed = false
  let report
  const cleanup = { process: 'not-started', sessions: 'not-created', profile: 'not-created', data: 'retained' }
  await mkdir(controlRoot, { recursive: true })
  try {
    const artifacts = await buildTarballs(runRoot, deadline)
    await runPnpm(['--dir', path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', 'recovery-driver'), 'pack', '--pack-destination', path.join(runRoot, 'artifacts')], PROJECT_ROOT, deadline)
    artifacts[FIXTURE] = path.join(runRoot, 'artifacts', 'data-analysis-agent-live-recovery-driver-0.0.0.tgz')
    const { createTask } = await local('workspace')
    const workspaceRoot = path.join(runRoot, 'workspace')
    const task = await createTask({ workspaceRoot, date: new Date().toISOString().slice(0, 10).replaceAll('-', ''), slug: 'recovery', title: 'Recovery test' })
    await cp(path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', 'small-analysis-task', 'input', 'data.csv'), path.join(task.taskRoot, 'input', 'data.csv'))
    spec = createRecoverySpec({ ...task, workspaceRoot }, deadline, `session-${randomUUID()}`, `session-${randomUUID()}`)
    await prepareRecoveryRuntime(PROJECT_ROOT, runtimeRoot, spec.taskRoot)
    await writeJson(path.join(controlRoot, 'spec.json'), spec)
    await mkdir(profileDir, { recursive: false })
    const manifest = createLiveProfileManifest(Object.fromEntries(Object.entries(artifacts).map(([name, file]) => [name, path.relative(profileDir, file)])), await readJson(path.join(PROJECT_ROOT, 'package.json')))
    manifest.name = IDENTITY
    manifest.pnpm.overrides = { ...lockedHarnessOverrides(await readFile(path.join(PROJECT_ROOT, 'pnpm-lock.yaml'), 'utf8')), ...manifest.pnpm.overrides }
    await writeJson(path.join(profileDir, 'package.json'), manifest)
    await writeFile(path.join(profileDir, 'cordis.patch.yml'), recoveryProfilePatch(), { flag: 'wx' })
    await writeFile(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n', { flag: 'wx' })
    cleanup.profile = 'created'
    await runPnpm(['install', '--prefer-offline', '--ignore-scripts', '--ignore-workspace', '--lockfile=false', '--config.link-workspace-packages=false'], profileDir, deadline)
    before = await snapshotSessionPaths(path.join(dshHome, 'sessions'))
    active = startPhase(profileDir, profileName, dshHome, spec, controlRoot, runtimeRoot, 'start')
    cleanup.process = 'running'
    const pending = await waitFile(path.join(controlRoot, 'start-approval-1.json'), active, deadline, path.join(controlRoot, 'start-failure.json'))
    await validateRecoveryApproval(pending, spec, 'start', new Set(), spec.taskRoot)
    await stopOwnedProcess(active.child)
    cleanup.process = 'stopped'
    active = startPhase(profileDir, profileName, dshHome, spec, controlRoot, runtimeRoot, 'resume')
    cleanup.process = 'running'
    const restored = await waitFile(path.join(controlRoot, 'resumed.json'), active, deadline, path.join(controlRoot, 'resume-failure.json'))
    if (restored.sessionId !== spec.sessionId || restored.firstLiveSeq < 1 || restored.approvals !== 0 || restored.attempts !== 0) fail('LIVE_RECOVERY_RESTART_INVALID')
    await setTimeout(1000)
    if (existsSync(path.join(controlRoot, 'resume-approval-1.json'))) fail('LIVE_RECOVERY_RESTART_DID_NOT_WAIT')
    await writeJson(path.join(controlRoot, 'continue.json'), { sessionId: spec.sessionId, continue: true })
    const seen = new Set()
    let index = 1
    while (!active.closed && Date.now() < deadline) {
      const requestFile = path.join(controlRoot, `resume-approval-${index}.json`)
      if (existsSync(requestFile)) {
        const decision = await validateRecoveryApproval(await readJson(requestFile), spec, 'resume', seen, spec.taskRoot)
        await writeJson(path.join(controlRoot, `resume-decision-${index}.json`), decision)
        index += 1
      }
      if (existsSync(path.join(controlRoot, 'resume-failure.json'))) fail((await readJson(path.join(controlRoot, 'resume-failure.json'))).code)
      await setTimeout(100)
    }
    if (existsSync(path.join(controlRoot, 'resume-failure.json'))) fail((await readJson(path.join(controlRoot, 'resume-failure.json'))).code)
    if (!active.closed || active.code !== 0) fail('LIVE_RECOVERY_DRIVER_EXIT_FAILED')
    cleanup.process = 'stopped'
    const result = await readJson(path.join(controlRoot, 'driver-result.json'))
    const sessions = await readOwnedSessions(before, path.join(dshHome, 'sessions'), workspaceRoot, startedAt)
    const workflow = await verifyRecoveryResult(spec, result, sessions)
    report = { schemaVersion: 1, passed: true, model: result.model, provider: result.provider,
      maxModelCalls: spec.maxModelCalls, maxTokens: spec.maxTokens, modelCalls: result.modelCalls,
      restartedSession: true, restoredHistoryEvents: restored.historyEvents, workflow }
    passed = true
  } catch (error) {
    report = { schemaVersion: 1, passed: false, code: /^LIVE_RECOVERY_[A-Z0-9_]+$/u.test(error?.message ?? '') ? error.message : 'LIVE_RECOVERY_FAILED' }
  } finally {
    try {
      if (active && !active.closed) await stopOwnedProcess(active.child)
      cleanup.process = active ? 'stopped' : 'not-started'
      if (before && spec) {
        cleanup.sessions = await cleanupOwnedSessions(before, path.join(dshHome, 'sessions'), spec.workspaceRoot, startedAt)
      }
      if (cleanup.profile === 'created' && (await readJson(path.join(profileDir, 'package.json'))).name === IDENTITY) {
        await rm(profileDir, { recursive: true, force: true })
        cleanup.profile = 'removed'
      }
      if (passed) {
        for (const name of ['workspace', 'runtime', 'artifacts', 'control']) await rm(path.join(runRoot, name), { recursive: true, force: true })
        cleanup.data = 'removed'
      }
    } catch {
      passed = false
      report.passed = false
      report.code = 'LIVE_RECOVERY_CLEANUP_FAILED'
    }
    await writeJson(path.join(runRoot, 'report.json'), { ...report, passed, cleanup, durationMs: Date.now() - startedAt })
  }
  if (!passed) fail(report.code)
  return report
}
