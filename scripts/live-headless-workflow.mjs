import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildTarballs, createLiveProfileManifest, createLiveWorkerCalls, createPnpmEnvironment,
  runCommand, snapshotSessionPaths, readOwnedSessions, cleanupOwnedSessions } from './live-headless.mjs'
import { lockedHarnessOverrides, workflowEvidence } from './live-web.mjs'
import { createWorkflowSpec, workflowPrompt, TOOL_ORDER } from '../tests/fixtures/live/headless-workflow/spec.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = '@data-analysis-agent/live-headless-workflow'
const IDENTITY = '@data-analysis-agent/live-headless-workflow-profile'
const fail = code => { throw new Error(code) }
const readJson = async filename => JSON.parse(await readFile(filename, 'utf8'))
const writeJson = (filename, value) => writeFile(filename, JSON.stringify(value, null, 2) + '\n', 'utf8')
const local = name => import(pathToFileURL(path.join(ROOT, 'packages', name, 'dist/index.js')).href)
const hash = async filename => createHash('sha256').update(await readFile(filename)).digest('hex')

export function assertFullHeadlessGate(environment) {
  if (environment.DA_RUN_LIVE_HEADLESS !== '1') fail('LIVE_HEADLESS_WORKFLOW_OPT_IN_REQUIRED')
  if (!path.isAbsolute(environment.DSH_HOME ?? '') || !existsSync(environment.DSH_HOME)) fail('LIVE_HEADLESS_WORKFLOW_DSH_HOME_REQUIRED')
}

export function fullHeadlessPatch() {
  return `# Test-only bounded approvals; official one-shot driver remains active.\n- insert:\n    - id: live-headless-workflow\n      name: '${FIXTURE}'\n`
}

export function assertFullSession(session, policy) {
  const { summary, events } = session
  if (!summary.exactModelEvidence || !summary.allToolResultsPaired || summary.toolCalls !== 7
    || summary.workerCalls !== 5 || summary.approvalsAsked !== 7 || summary.approvalsDecided !== 7
    || summary.assistantMessages !== policy.modelCalls || !summary.eventTypes.includes('assistant/message')
    || !summary.eventTypes.includes('assistant/chunk')) fail('LIVE_HEADLESS_WORKFLOW_SESSION_INCOMPLETE')
  const calls = events.filter(event => event.type === 'tool/call')
  const asked = events.filter(event => event.type === 'approval/asked')
  const decisions = events.filter(event => event.type === 'approval/decided')
  if (calls.some((event, index) => event.data.name !== TOOL_ORDER[index]) || asked.length !== 7 || decisions.length !== 7
    || new Set(asked.map(event => event.data.id)).size !== 7 || new Set(decisions.map(event => event.data.id)).size !== 7
    || new Set(asked.map(event => event.data.callId)).size !== 7) fail('LIVE_HEADLESS_WORKFLOW_CORRELATION_INVALID')
  for (let index = 0; index < calls.length; index++) {
    const request = asked.find(event => event.data.callId === calls[index].data.callId)
    const decided = decisions.find(event => event.data.id === request?.data.id)
    if (!request || !decided || decided.data.outcome !== (index === 1 ? 'rejected' : 'allowed-once')
      || policy.approvals[index]?.callId !== calls[index].data.callId) fail('LIVE_HEADLESS_WORKFLOW_CORRELATION_INVALID')
  }
  if (policy.unexpected !== 0 || policy.approvals.length !== 7 || policy.modelCalls > 12) fail('LIVE_HEADLESS_WORKFLOW_POLICY_FAILED')
  return { freshRequestIds: 7, rejectedWorkerCalls: 1, approvedWorkerCalls: 4, allCorrelated: true }
}

async function command(executable, args, cwd, deadline, extra = {}, shell = false) {
  const env = { ...createPnpmEnvironment(), TEMP: path.join(ROOT, 'try/tmp'), TMP: path.join(ROOT, 'try/tmp'), ...extra }
  const result = await runCommand(executable, args, { cwd, env, shell, timeoutMs: Math.max(1, deadline - Date.now()) })
  if (result.code !== 0 || result.timedOut) fail(result.timedOut ? 'LIVE_HEADLESS_WORKFLOW_TIMEOUT' : 'LIVE_HEADLESS_WORKFLOW_COMMAND_FAILED')
}
const pnpm = (args, cwd, deadline) => command(process.platform === 'win32' ? 'corepack.cmd' : 'corepack', ['pnpm', ...args], cwd, deadline, {}, process.platform === 'win32')

export async function runFullHeadless(environment = process.env) {
  assertFullHeadlessGate(environment)
  const startedAt = Date.now(), deadline = startedAt + 720_000
  const runRoot = path.join(ROOT, 'try/live-artifacts', `headless-workflow-${randomUUID()}`)
  const profileName = `data-analysis-${path.basename(runRoot)}`
  const profileDir = path.join(environment.DSH_HOME, 'profiles', profileName)
  const sessionsRoot = path.join(environment.DSH_HOME, 'sessions')
  const workspaceRoot = path.join(runRoot, 'workspace')
  const python = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  let before, task, report, passed = false, phase = 'build'
  const cleanup = { profile: 'not-created', sessions: 'not-created', data: 'retained', process: 'not-started' }
  await mkdir(runRoot, { recursive: true })
  try {
    const artifacts = await buildTarballs(runRoot, deadline)
    await pnpm(['--dir', path.join(ROOT, 'tests/fixtures/live/headless-workflow'), 'pack', '--pack-destination', path.join(runRoot, 'artifacts')], ROOT, deadline)
    artifacts[FIXTURE] = path.join(runRoot, 'artifacts/data-analysis-agent-live-headless-workflow-0.0.0.tgz')
    const { createTask } = await local('workspace')
    task = await createTask({ workspaceRoot, date: new Date().toISOString().slice(0, 10).replaceAll('-', ''), slug: 'headless-workflow', title: '完整 Headless 交付' })
    await cp(path.join(ROOT, 'tests/fixtures/live/small-analysis-task/input/data.csv'), path.join(task.taskRoot, 'input/data.csv'))
    const inputHash = await hash(path.join(task.taskRoot, 'input/data.csv'))
    const spec = createWorkflowSpec({ ...task, workspaceRoot }, createLiveWorkerCalls(task), deadline)
    await writeJson(path.join(runRoot, 'spec.json'), spec)
    phase = 'profile-install'
    await mkdir(profileDir, { recursive: false })
    const manifest = createLiveProfileManifest(Object.fromEntries(Object.entries(artifacts).map(([name, file]) => [name, path.relative(profileDir, file)])), await readJson(path.join(ROOT, 'package.json')))
    manifest.name = IDENTITY
    manifest.pnpm.overrides = { ...lockedHarnessOverrides(await readFile(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8')), ...manifest.pnpm.overrides }
    await writeJson(path.join(profileDir, 'package.json'), manifest)
    cleanup.profile = 'created'
    await writeFile(path.join(profileDir, 'cordis.patch.yml'), fullHeadlessPatch(), { flag: 'wx' })
    await writeFile(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n', { flag: 'wx' })
    await pnpm(['install', '--prefer-offline', '--ignore-scripts', '--ignore-workspace', '--lockfile=false', '--config.link-workspace-packages=false'], profileDir, deadline)
    before = await snapshotSessionPaths(sessionsRoot)
    phase = 'official-headless'
    cleanup.process = 'running'
    await command(process.execPath, [path.join(profileDir, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '--profile', profileName, workflowPrompt(spec)], workspaceRoot, deadline, {
      DSH_HOME: environment.DSH_HOME, DSH_TELEMETRY_DISABLED: '1', DA_PROJECT_ROOT: ROOT,
      DA_WORKSPACE_ROOT: workspaceRoot, DA_PYTHON: python, DA_HEADLESS_WORKFLOW_SPEC: path.join(runRoot, 'spec.json'),
    })
    cleanup.process = 'stopped'
    phase = 'evidence'
    const sessions = await readOwnedSessions(before, sessionsRoot, workspaceRoot, startedAt, Date.now(), { includeEvents: true })
    if (sessions.length !== 1) fail('LIVE_HEADLESS_WORKFLOW_SESSION_MISSING')
    const policy = await readJson(path.join(runRoot, 'policy-evidence.json'))
    const correlation = assertFullSession(sessions[0], policy)
    const workflow = await workflowEvidence(task.taskId, task.taskRoot)
    if (!workflow.planApproved || !workflow.validationPassed || !workflow.finalPublished || !workflow.artifactHashesVerified
      || workflow.completedOperations.length !== 5) fail('LIVE_HEADLESS_WORKFLOW_FINAL_MISSING')
    const { EventStore } = await local('workflow-core')
    const events = []
    for await (const event of new EventStore(task.taskRoot).read(task.taskId)) events.push(event)
    if (events.filter(event => event.type === 'stage.started').length !== 5 || events.some(event => event.runId === 'denied-quality')
      || existsSync(path.join(task.taskRoot, 'work/workflow/tool-runs/S001-quality-profile/denied-quality'))) fail('LIVE_HEADLESS_WORKFLOW_REJECTED_EXECUTION')
    if (await hash(path.join(task.taskRoot, 'input/data.csv')) !== inputHash) fail('LIVE_HEADLESS_WORKFLOW_INPUT_CHANGED')
    await command(python, [path.join(ROOT, 'scripts/verify-live-statistics.py'), task.taskRoot, path.join(runRoot, 'artifact-readback.json')], ROOT, deadline)
    const readback = await readJson(path.join(runRoot, 'artifact-readback.json'))
    report = { schemaVersion: 1, passed: true, model: 'deepseek-official/deepseek-v4-flash',
      limits: { maxModelCalls: 12, maxTokens: 2048, timeoutMs: 720000 }, modelCalls: policy.modelCalls,
      session: sessions[0].summary, correlation, workflow, readback, inputHashUnchanged: true }
    passed = true
  } catch (error) {
    if (error?.message === 'LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED') cleanup.process = 'failed'
    const policy = await readJson(path.join(runRoot, 'policy-evidence.json')).catch(() => undefined)
    report = { schemaVersion: 1, passed: false, phase,
      code: /^LIVE_HEADLESS_WORKFLOW_[A-Z0-9_]+$/u.test(error?.message ?? '') ? error.message : 'LIVE_HEADLESS_WORKFLOW_FAILED',
      ...(policy ? { modelCalls: policy.modelCalls, approvals: policy.approvals.length, unexpected: policy.unexpected, policyFailureCode: policy.failureCode } : {}) }
  } finally {
    try {
      if (cleanup.process === 'failed') fail('LIVE_HEADLESS_WORKFLOW_CLEANUP_FAILED')
      // runCommand resolves only after normal exit or verified owned-process cleanup.
      if (cleanup.process === 'running') cleanup.process = 'stopped'
      if (before && task) cleanup.sessions = await cleanupOwnedSessions(before, sessionsRoot, workspaceRoot, startedAt)
      if (cleanup.profile === 'created' && (await readJson(path.join(profileDir, 'package.json'))).name === IDENTITY) {
        await rm(profileDir, { recursive: true, force: true }); cleanup.profile = 'removed'
      }
      if (passed) {
        for (const item of ['workspace', 'artifacts', 'spec.json', 'policy-evidence.json']) await rm(path.join(runRoot, item), { recursive: true, force: true })
        cleanup.data = 'removed'
      }
    } catch { passed = false; report.code = 'LIVE_HEADLESS_WORKFLOW_CLEANUP_FAILED' }
    await writeJson(path.join(runRoot, 'report.json'), { ...report, passed, cleanup, durationMs: Date.now() - startedAt })
  }
  if (!passed) fail(report.code)
  return report
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runFullHeadless().then(report => process.stdout.write(`LIVE_HEADLESS_WORKFLOW_PASSED calls=${report.modelCalls}\n`))
    .catch(error => { process.stderr.write(`${/^LIVE_HEADLESS_WORKFLOW_[A-Z0-9_]+$/u.test(error?.message ?? '') ? error.message : 'LIVE_HEADLESS_WORKFLOW_FAILED'}\n`); process.exitCode = 2 })
}
