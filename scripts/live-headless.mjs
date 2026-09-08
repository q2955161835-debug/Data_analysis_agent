import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { compatibilityChildEnvironment } from './compat-environment.mjs'


const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE_NAME = 'data-analysis-headless'
const PROFILE_IDENTITY = '@data-analysis-agent/live-headless-profile'
const DEFAULT_MAX_MODEL_CALLS = 4
const DEFAULT_MAX_TOKENS = 1024
const DEFAULT_TIMEOUT_MS = 180_000
const PROCESS_TREE_CLEANUP_TIMEOUT_MS = 5_000
const WORKER_TIMEOUT_SECONDS = 90
const WORKER_MAX_OUTPUT_BYTES = 2_000_000
const PROJECT_PACKAGES = [
  ['@data-analysis-agent/contracts', 'packages/contracts'],
  ['@data-analysis-agent/workspace', 'packages/workspace'],
  ['@data-analysis-agent/harness-adapter', 'packages/harness-adapter'],
  ['@data-analysis-agent/workflow-core', 'packages/workflow-core'],
  ['@data-analysis-agent/policies', 'packages/policies'],
  ['@data-analysis-agent/skills-runtime', 'packages/skills-runtime'],
  ['@data-analysis-agent/tools', 'packages/tools'],
  ['@data-analysis-agent/profile', 'packages/profile-data-analysis'],
]
const TEST_LIMITS_PACKAGE = '@data-analysis-agent/live-headless-limits'
const HARNESS_PACKAGES = [
  '@deepseek-ai/dsh', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-invariants', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-user-approval',
]
const DEFAULT_HARNESS_DEPENDENCIES = {
  '@deepseek-ai/cordis': '4.0.1',
  ...Object.fromEntries(HARNESS_PACKAGES.map(name => [name, '0.1.0-rc.6'])),
}
const LOCAL_PACKAGE_DIRECTORIES = {
  workspace: 'packages/workspace',
  'workflow-core': 'packages/workflow-core',
}


function fail(code) { throw new Error(code) }

export function stableLiveFailureCode(error) {
  const message = error instanceof Error ? error.message : ''
  return /^LIVE_HEADLESS_[A-Z0-9_]+$/u.test(message) ? message : 'LIVE_HEADLESS_FAILED'
}

function positiveInteger(value, code, maximum) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value)) fail(code)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) fail(code)
  return parsed
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, canonical(child)]),
  )
}


export function workerCallDigest(args) {
  const serialized = JSON.stringify(canonical(args))
  if (typeof serialized !== 'string') fail('LIVE_HEADLESS_WORKER_DIGEST_INVALID')
  return createHash('sha256').update(serialized).digest('hex')
}


export function createWorkerDigestEnvironment(calls) {
  if (!Array.isArray(calls) || calls.length !== 2) fail('LIVE_HEADLESS_WORKER_DIGEST_INVALID')
  const digests = calls.map(workerCallDigest)
  if (new Set(digests).size !== 2) fail('LIVE_HEADLESS_WORKER_DIGEST_INVALID')
  return {
    DA_LIVE_WORKER_CALL_DIGEST_1: digests[0],
    DA_LIVE_WORKER_CALL_DIGEST_2: digests[1],
  }
}


export function createLiveDeadline(startedAt, timeoutMs) {
  if (!Number.isSafeInteger(startedAt) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    fail('LIVE_HEADLESS_TIMEOUT_INVALID')
  }
  return startedAt + timeoutMs
}


export function remainingLiveBudget(deadline, now = Date.now(), stageMaximum = DEFAULT_TIMEOUT_MS) {
  if (!Number.isSafeInteger(deadline) || !Number.isSafeInteger(now) || !Number.isSafeInteger(stageMaximum) || stageMaximum < 1) {
    fail('LIVE_HEADLESS_TOTAL_TIMEOUT')
  }
  const remaining = deadline - now
  if (remaining <= 0) fail('LIVE_HEADLESS_TOTAL_TIMEOUT')
  return Math.min(remaining, stageMaximum)
}

function contained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function normalizedFileReference(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('workspace:')) fail('LIVE_HEADLESS_TARBALL_INVALID')
  return `file:${value.replaceAll('\\', '/')}`
}

function rootVersions(rootManifest) {
  const declared = rootManifest?.devDependencies
  if (typeof declared !== 'object' || declared === null) return { ...DEFAULT_HARNESS_DEPENDENCIES }
  const dependencies = {}
  for (const packageName of ['@deepseek-ai/cordis', ...HARNESS_PACKAGES]) {
    const version = declared[packageName]
    if (typeof version !== 'string' || version.includes('workspace:')) fail('LIVE_HEADLESS_HARNESS_VERSION_MISSING')
    dependencies[packageName] = version
  }
  return dependencies
}

export function localPackageModuleUrl(name) {
  const directory = LOCAL_PACKAGE_DIRECTORIES[name]
  if (directory === undefined) fail('LIVE_HEADLESS_LOCAL_PACKAGE_UNKNOWN')
  return pathToFileURL(path.join(PROJECT_ROOT, directory, 'dist', 'index.js'))
}

export function createLiveProfileManifest(artifacts, manifest = undefined) {
  if (typeof artifacts !== 'object' || artifacts === null || Array.isArray(artifacts)) fail('LIVE_HEADLESS_ARTIFACTS_INVALID')
  const projectDependencies = Object.fromEntries(Object.entries(artifacts).map(([name, filename]) => [name, normalizedFileReference(filename)]))
  return {
    name: PROFILE_IDENTITY,
    private: true,
    type: 'module',
    packageManager: 'pnpm@10.23.0',
    pnpm: { overrides: projectDependencies },
    dependencies: { ...projectDependencies, ...rootVersions(manifest) },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', '@data-analysis-agent/profile'],
      },
    },
  }
}

export function createLiveProfilePatch() {
  return [
    '# Test-only bounded approval and model-call policy. Do not copy to a production Profile.',
    '- insert:',
    '    - id: live-headless-limits',
    `      name: '${TEST_LIMITS_PACKAGE}'`,
    '',
  ].join('\n')
}

function pnpmCommand() { return process.platform === 'win32' ? 'corepack.cmd' : 'corepack' }
function commandEnvironment(extra = {}) { return { ...compatibilityChildEnvironment(process.env), ...extra } }
export function createPnpmEnvironment(source = process.env) {
  const environment = { ...compatibilityChildEnvironment(source) }
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE']) {
    if (typeof source[key] === 'string' && source[key].length > 0) environment[key] = source[key]
  }
  return environment
}

function processExited(child) {
  return child.exitCode != null || child.signalCode != null
}

function waitForProcessClose(child, timeoutMs) {
  if (processExited(child)) return Promise.resolve(true)
  return new Promise(resolve => {
    let settled = false
    const finish = closed => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('close', onClose)
      resolve(closed)
    }
    const onClose = () => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('close', onClose)
  })
}

function runWindowsTreeKill(pid, timeoutMs) {
  return new Promise(resolve => {
    let settled = false
    const finish = succeeded => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(succeeded)
    }
    let killer
    try {
      killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {
      resolve(false)
      return
    }
    const timer = setTimeout(() => {
      try { killer.kill() } catch {}
      finish(false)
    }, timeoutMs)
    killer.once('error', () => finish(false))
    killer.once('close', code => finish(code === 0))
  })
}

export async function stopOwnedProcessTree(child, timeoutMs = PROCESS_TREE_CLEANUP_TIMEOUT_MS) {
  if (child === undefined || child === null || typeof child.once !== 'function'
    || !Number.isSafeInteger(child.pid) || child.pid < 1
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    fail('LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED')
  }
  if (processExited(child)) return
  const deadline = Date.now() + timeoutMs
  if (process.platform === 'win32') {
    const killed = await runWindowsTreeKill(child.pid, Math.max(1, Math.floor(timeoutMs * 0.8)))
    const closed = await waitForProcessClose(child, Math.max(1, deadline - Date.now()))
    if (!closed || (!killed && !processExited(child))) fail('LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED')
    return
  }
  try { process.kill(-child.pid, 'SIGTERM') } catch (error) {
    if (error?.code !== 'ESRCH') fail('LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED')
  }
  if (await waitForProcessClose(child, Math.max(1, Math.floor((deadline - Date.now()) / 2)))) return
  try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
    if (error?.code !== 'ESRCH') fail('LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED')
  }
  if (!await waitForProcessClose(child, Math.max(1, deadline - Date.now()))) fail('LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED')
}

export async function runCommand(command, args, { cwd, env, timeoutMs, shell = false }) {
  return new Promise((resolve, reject) => {
    let timedOut = false; let settled = false
    const captureStderr = command === process.execPath
    const stderr = []
    let stderrBytes = 0
    const child = spawn(command, args, {
      cwd,
      env,
      shell,
      stdio: captureStderr ? ['ignore', 'ignore', 'pipe'] : 'ignore',
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    child.stderr?.on('data', chunk => {
      if (stderrBytes >= 8192) return
      const bytes = Buffer.from(chunk)
      stderr.push(bytes.subarray(0, 8192 - stderrBytes))
      stderrBytes += bytes.length
    })
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error === undefined) resolve(result)
      else reject(error)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stopOwnedProcessTree(child).catch(() => finish(new Error('LIVE_HEADLESS_OWNED_PROCESS_CLEANUP_FAILED')))
    }, timeoutMs)
    child.once('error', () => finish(new Error('LIVE_HEADLESS_COMMAND_START_FAILED')))
    child.once('close', code => {
      finish(undefined, { code: code ?? 1, timedOut, stderr: Buffer.concat(stderr).toString('utf8') })
    })
  })
}

async function requireCommand(command, args, options, code) {
  const result = await runCommand(command, args, options)
  if (result.timedOut) {
    if (typeof options.deadline === 'number' && Date.now() >= options.deadline) fail('LIVE_HEADLESS_TOTAL_TIMEOUT')
    fail(`${code}_TIMEOUT`)
  }
  if (result.code !== 0) fail(code)
}

function isoDate() { return new Date().toISOString().slice(0, 10).replaceAll('-', '') }
function safeRunId() { return `${isoDate()}-${process.pid}-${randomUUID().slice(0, 8)}` }
function artifactFilename(name, version) { return `${name.slice(1).replaceAll('/', '-')}-${version}.tgz` }

async function artifactMap(artifactsRoot) {
  const result = {}
  for (const [name, directory] of PROJECT_PACKAGES) {
    const packageManifest = JSON.parse(await readFile(path.join(PROJECT_ROOT, directory, 'package.json'), 'utf8'))
    const filename = path.join(artifactsRoot, artifactFilename(name, packageManifest.version))
    if (!existsSync(filename)) fail('LIVE_HEADLESS_TARBALL_MISSING')
    result[name] = filename
  }
  for (const [name, directory] of [[TEST_LIMITS_PACKAGE, 'headless-limits']]) {
    const fixtureManifest = JSON.parse(await readFile(path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', directory, 'package.json'), 'utf8'))
    const fixture = path.join(artifactsRoot, artifactFilename(name, fixtureManifest.version))
    if (!existsSync(fixture)) fail('LIVE_HEADLESS_TARBALL_MISSING')
    result[name] = fixture
  }
  return result
}

export async function buildTarballs(runRoot, deadline) {
  const artifactsRoot = path.join(runRoot, 'artifacts')
  await mkdir(artifactsRoot, { recursive: true })
  const userConfig = path.join(runRoot, 'pnpm-userconfig.cjs')
  await writeFile(userConfig, 'registry=https://registry.npmjs.org/\n', { encoding: 'utf8', flag: 'wx' })
  const commandOptions = () => ({
    cwd: PROJECT_ROOT,
    env: createPnpmEnvironment(),
    timeoutMs: remainingLiveBudget(deadline),
    deadline,
    shell: process.platform === 'win32',
  })
  await requireCommand(pnpmCommand(), ['pnpm', `--config.userconfig=${userConfig}`, 'build'], commandOptions(), 'LIVE_HEADLESS_BUILD_FAILED')
  const filters = PROJECT_PACKAGES.flatMap(([name]) => ['--filter', name])
  await requireCommand(pnpmCommand(), ['pnpm', `--config.userconfig=${userConfig}`, ...filters, 'pack', '--pack-destination', artifactsRoot], commandOptions(), 'LIVE_HEADLESS_PACK_FAILED')
  for (const fixture of ['headless-limits']) {
    const fixtureRoot = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', fixture)
    await requireCommand(pnpmCommand(), ['pnpm', '--dir', fixtureRoot, 'pack', '--pack-destination', artifactsRoot], commandOptions(), 'LIVE_HEADLESS_FIXTURE_PACK_FAILED')
  }
  return artifactMap(artifactsRoot)
}


export function createLiveWorkerCalls({ taskId, taskRoot }) {
  const input = { path: 'input/data.csv', mediaType: 'text/csv' }
  return [
    {
      taskId, schemaVersion: '1.0', taskRoot, stageId: 'S001-quality-profile', runId: 'live-quality-001',
      capability: 'quality', operation: 'quality.profile', inputs: [input],
      parameters: {
        fields: [
          { name: 'record_id', logical_type: 'identifier', nullable: false },
          { name: 'segment', logical_type: 'category', nullable: false },
          { name: 'revenue', logical_type: 'number', nullable: false },
          { name: 'orders', logical_type: 'integer', nullable: false },
        ],
        rules: [{ field: 'record_id', kind: 'unique', args: {} }],
      },
      outputDir: 'work/stages/S001-quality-profile/runs/live-quality-001', limits: { timeoutSeconds: WORKER_TIMEOUT_SECONDS, maxOutputBytes: WORKER_MAX_OUTPUT_BYTES },
    },
    {
      taskId, schemaVersion: '1.0', taskRoot, stageId: 'S002-statistics-descriptive', runId: 'live-statistics-001',
      capability: 'statistics', operation: 'statistics.descriptive', inputs: [input], parameters: { fields: ['revenue', 'orders'] },
      outputDir: 'work/stages/S002-statistics-descriptive/runs/live-statistics-001', limits: { timeoutSeconds: WORKER_TIMEOUT_SECONDS, maxOutputBytes: WORKER_MAX_OUTPUT_BYTES },
    },
  ]
}

function taskPlan(taskId) {
  const input = { path: 'input/data.csv', mediaType: 'text/csv' }
  return {
    schemaVersion: '1.0', taskId, planVersion: 1,
    stages: [
      { id: 'S001-quality-profile', capability: 'quality', operation: 'quality.profile', dependsOn: [], skills: ['data-quality-provenance'], inputs: [input], outputs: [], risks: ['external_code', 'read', 'write'], acceptance: [] },
      { id: 'S002-statistics-descriptive', capability: 'statistics', operation: 'statistics.descriptive', dependsOn: ['S001-quality-profile'], skills: ['statistical-analysis'], inputs: [input], outputs: [], risks: ['external_code', 'read', 'write'], acceptance: [] },
    ],
  }
}

function workflowEvent(taskId, type, payload, runId = 'live-plan-v1') {
  return { schemaVersion: '1.0', eventId: randomUUID(), taskId, runId, type, occurredAt: new Date().toISOString(), payload }
}

async function prepareTask(runRoot) {
  const workspaceRoot = path.join(runRoot, 'workspace')
  const { createTask } = await import(localPackageModuleUrl('workspace').href)
  const { EventStore, PlanStore } = await import(localPackageModuleUrl('workflow-core').href)
  const { taskId, taskRoot } = await createTask({ workspaceRoot, date: isoDate(), slug: 'live-headless', title: 'Live Headless Worker Evidence' })
  await cp(path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', 'small-analysis-task', 'input', 'data.csv'), path.join(taskRoot, 'input', 'data.csv'), { force: false, errorOnExist: true })
  const plan = taskPlan(taskId)
  await new PlanStore(taskRoot).append(plan, 'controlled live Headless fixture')
  const events = new EventStore(taskRoot)
  await events.append(workflowEvent(taskId, 'plan.proposed', { plan }))
  await events.append(workflowEvent(taskId, 'plan.approved', { requestId: 'live-plan-approval-v1', actor: 'live-headless-runner' }))
  return { workspaceRoot, taskId, taskRoot }
}

function isOwnProfile(profileDir) {
  const manifest = path.join(profileDir, 'package.json')
  if (!existsSync(manifest)) return false
  try { return JSON.parse(readFileSync(manifest, 'utf8')).name === PROFILE_IDENTITY } catch { return false }
}

async function writeProfile(profileDir, artifacts) {
  const rootManifest = JSON.parse(await readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8'))
  const externalArtifacts = Object.fromEntries(Object.entries(artifacts).map(([name, filename]) => [name, path.relative(profileDir, filename)]))
  await writeFile(path.join(profileDir, 'package.json'), `${JSON.stringify(createLiveProfileManifest(externalArtifacts, rootManifest), null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  await writeFile(path.join(profileDir, 'cordis.patch.yml'), createLiveProfilePatch(), { encoding: 'utf8', flag: 'wx' })
  await writeFile(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n', { encoding: 'utf8', flag: 'wx' })
}

async function installProfile(dshHome, artifacts, runRoot, deadline) {
  const profilesRoot = path.resolve(dshHome, 'profiles')
  const profileDir = path.resolve(profilesRoot, PROFILE_NAME)
  if (!contained(profilesRoot, profileDir)) fail('LIVE_HEADLESS_PROFILE_PATH_INVALID')
  if (existsSync(profileDir)) fail('LIVE_HEADLESS_PROFILE_EXISTS')
  await mkdir(profilesRoot, { recursive: true })
  try { await mkdir(profileDir) } catch { fail('LIVE_HEADLESS_PROFILE_EXISTS') }
  try {
    await writeProfile(profileDir, artifacts)
    await requireCommand(pnpmCommand(), ['pnpm', `--config.userconfig=${path.join(runRoot, 'pnpm-userconfig.cjs')}`, 'install', '--offline', '--ignore-workspace', '--lockfile=false', '--ignore-scripts', '--config.link-workspace-packages=false'], {
      cwd: profileDir, env: createPnpmEnvironment(), timeoutMs: remainingLiveBudget(deadline), deadline, shell: process.platform === 'win32',
    }, 'LIVE_HEADLESS_PROFILE_INSTALL_FAILED')
    return profileDir
  } catch (error) {
    if (isOwnProfile(profileDir)) await rm(profileDir, { recursive: true, force: true })
    throw error
  }
}

export async function snapshotSessionPaths(sessionsRoot) {
  if (!existsSync(sessionsRoot)) return new Set()
  const paths = new Set()
  const visit = async root => {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const filename = path.join(root, entry.name)
      if (entry.isDirectory()) await visit(filename)
      else if (entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zstd'))) paths.add(filename)
    }
  }
  await visit(sessionsRoot)
  return paths
}

function numberValue(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0 }
function record(value) { return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined }

const SAFE_FAILURE_EVENT_TYPES = new Set([
  'turn/start', 'turn/end', 'assistant/message', 'tool/call', 'tool/result',
  'approval/asked', 'approval/decided',
])

export function failureSessionEvidence(summary) {
  const source = record(summary)
  if (source === undefined) return undefined
  const eventTypes = Array.isArray(source.eventTypes)
    ? source.eventTypes.filter(value => typeof value === 'string' && SAFE_FAILURE_EVENT_TYPES.has(value)).sort()
    : []
  const models = Array.isArray(source.models)
    ? source.models.filter(value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,63}\/[A-Za-z][A-Za-z0-9._-]{0,127}$/u.test(value)).sort()
    : []
  const tokenUsage = record(source.tokenUsage)
  return {
    eventTypes,
    workerCalls: numberValue(source.workerCalls),
    toolResults: numberValue(source.toolResults),
    approvalsAsked: numberValue(source.approvalsAsked),
    approvalsDecided: numberValue(source.approvalsDecided),
    assistantMessages: numberValue(source.assistantMessages),
    turns: numberValue(source.turns),
    models,
    tokenUsage: {
      inputTokens: numberValue(tokenUsage?.inputTokens),
      outputTokens: numberValue(tokenUsage?.outputTokens),
      cacheReadTokens: numberValue(tokenUsage?.cacheReadTokens),
      cacheWriteTokens: numberValue(tokenUsage?.cacheWriteTokens),
      reasoningTokens: numberValue(tokenUsage?.reasoningTokens),
    },
  }
}

function summarizeSession(events, sessionFile) {
  const eventTypes = new Set(); let workerCalls = 0; let toolCalls = 0; let toolResults = 0; let approvalsAsked = 0; let approvalsDecided = 0; let assistantMessages = 0; let turns = 0; let requestHeaders = 0
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
  const models = new Set()
  const workerCallIds = []; const toolCallIds = []; const toolNames = []; const toolResultCallIds = []; const askedById = new Map(); const decidedById = new Map()
  let assistantModelMessages = 0; let requestRoutesExact = true; let duplicateCorrelation = false
  for (const event of events) {
    if (typeof event?.type !== 'string') continue
    eventTypes.add(event.type); const data = record(event.data)
    if (event.type === 'turn/start') turns += 1
    if (event.type === 'tool/call') {
      toolCalls += 1
      if (typeof data?.callId === 'string') toolCallIds.push(data.callId)
      if (typeof data?.name === 'string') toolNames.push(data.name)
      if (data?.name === 'worker_run') {
        workerCalls += 1
        if (typeof data.callId === 'string') workerCallIds.push(data.callId)
      }
    }
    if (event.type === 'tool/result') {
      toolResults += 1
      const message = record(data?.message); const source = record(message?.source)
      if (typeof source?.callId === 'string') toolResultCallIds.push(source.callId)
    }
    if (event.type === 'approval/asked') {
      approvalsAsked += 1
      if (typeof data?.id === 'string') {
        if (askedById.has(data.id)) duplicateCorrelation = true
        askedById.set(data.id, { toolName: data.toolName, callId: data.callId })
      }
    }
    if (event.type === 'approval/decided') {
      approvalsDecided += 1
      if (typeof data?.id === 'string') {
        if (decidedById.has(data.id)) duplicateCorrelation = true
        decidedById.set(data.id, data.outcome)
      }
    }
    if (event.type === 'request/header') {
      requestHeaders += 1
      const header = record(data?.header); const config = record(header?.config)
      if (config?.provider !== 'deepseek-official' || config?.model !== 'deepseek-v4-flash') requestRoutesExact = false
    }
    if (event.type === 'assistant/message') {
      assistantMessages += 1
      const message = record(data?.message); const source = record(message?.source)
      if (typeof source?.provider === 'string' && typeof source?.model === 'string') {
        assistantModelMessages += 1
        models.add(`${source.provider}/${source.model}`)
      }
      const eventUsage = record(data?.usage)
      for (const key of Object.keys(usage)) usage[key] += numberValue(eventUsage?.[key])
    }
  }
  const workerIds = new Set(workerCallIds); const resultIds = new Set(toolResultCallIds)
  const callIds = new Set(toolCallIds)
  const askedIds = new Set(askedById.keys()); const decidedIds = new Set(decidedById.keys())
  const askedCallIds = new Set([...askedById.values()].map(asked => asked.callId).filter(callId => typeof callId === 'string'))
  const sameSet = (left, right) => left.size === right.size && [...left].every(value => right.has(value))
  const exactCallEvidence = !duplicateCorrelation
    && toolCalls === 2 && workerCalls === 2 && workerCallIds.length === 2 && workerIds.size === 2
    && toolResults === 2 && toolResultCallIds.length === 2 && resultIds.size === 2 && sameSet(workerIds, resultIds)
    && approvalsAsked === 2 && askedIds.size === 2
    && [...askedById.values()].every(asked => asked.toolName === 'worker_run' && typeof asked.callId === 'string' && workerIds.has(asked.callId))
    && askedCallIds.size === 2 && sameSet(workerIds, askedCallIds)
    && approvalsDecided === 2 && decidedIds.size === 2 && sameSet(askedIds, decidedIds)
    && [...decidedById.values()].every(outcome => outcome === 'allowed-once')
  const exactModelEvidence = requestHeaders > 0 && requestRoutesExact
    && assistantMessages > 0 && assistantModelMessages === assistantMessages
    && models.size === 1 && models.has('deepseek-official/deepseek-v4-flash')
  const artifactName = path.basename(sessionFile)
  const sessionId = artifactName === 'session.jsonl' || artifactName === 'session.jsonl.zstd'
    ? path.basename(path.dirname(sessionFile))
    : artifactName.replace(/\.jsonl(?:\.zstd)?$/u, '')
  const allToolResultsPaired = toolCallIds.length === toolCalls && callIds.size === toolCalls
    && toolResultCallIds.length === toolResults && resultIds.size === toolResults
    && toolCalls === toolResults && sameSet(callIds, resultIds)
  return { sessionId, eventTypes: [...eventTypes].sort(), workerCalls, toolCalls, toolNames: toolNames.sort(), toolResults, approvalsAsked, approvalsDecided, assistantMessages, turns, requestHeaders, exactCallEvidence, allToolResultsPaired, exactModelEvidence, models: [...models].sort(), tokenUsage: usage }
}

function sessionIdFromArtifact(sessionFile) {
  const artifactName = path.basename(sessionFile)
  return artifactName === 'session.jsonl' || artifactName === 'session.jsonl.zstd'
    ? path.basename(path.dirname(sessionFile))
    : artifactName.replace(/\.jsonl(?:\.zstd)?$/u, '')
}

function sameFilesystemPath(left, right) {
  const normalized = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
  return normalized(left) === normalized(right)
}

async function sessionArtifact(sessionFile, sessionsRoot) {
  const compression = sessionFile.endsWith('.jsonl.zstd') ? 'zstd' : sessionFile.endsWith('.jsonl') ? 'none' : undefined
  if (compression === undefined) fail('LIVE_HEADLESS_SESSION_DECODE_FAILED')
  const require = createRequire(import.meta.url)
  const baseRequire = createRequire(require.resolve('@deepseek-ai/dsh-base/package.json'))
  const [{ Context }, { SessionId, SessionStore }, persistence] = await Promise.all([
    import('@deepseek-ai/cordis'),
    import('@deepseek-ai/dsh-session'),
    import(pathToFileURL(baseRequire.resolve('@deepseek-ai/dsh-session-persistence-jsonl')).href),
  ])
  const context = new Context()
  new SessionStore(context)
  const backend = new persistence.JsonlSessionPersistence(context, { root: sessionsRoot, compression })
  const id = sessionIdFromArtifact(sessionFile)
  const artifact = await backend.readRaw(SessionId(id))
  if (artifact === undefined) fail('LIVE_HEADLESS_SESSION_DECODE_FAILED')
  const located = backend.locate(artifact.meta)
  if (artifact.meta.id !== id || !sameFilesystemPath(located.path, sessionFile)) fail('LIVE_HEADLESS_SESSION_DECODE_FAILED')
  return artifact
}

export async function readOwnedSessions(before, sessionsRoot, expectedTaskRoot, startedAt, endedAt = Date.now(), { includeEvents = false } = {}) {
  if (!(before instanceof Set) || typeof expectedTaskRoot !== 'string' || !path.isAbsolute(expectedTaskRoot)
    || !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(endedAt) || endedAt < startedAt) {
    fail('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
  }
  const after = await snapshotSessionPaths(sessionsRoot)
  const created = [...after].filter(filename => !before.has(filename))
  const candidates = []
  for (const sessionFile of created) {
    try {
      const artifact = await sessionArtifact(sessionFile, sessionsRoot)
      if (artifact.meta.cwd !== undefined && sameFilesystemPath(artifact.meta.cwd, expectedTaskRoot)
        && artifact.meta.createdAt >= startedAt && artifact.meta.createdAt <= endedAt) {
        candidates.push({ artifact, sessionFile })
      }
    } catch {}
  }
  const { decodeStorageRecord } = await import('@deepseek-ai/dsh-session')
  const decoded = []
  for (const { artifact, sessionFile } of candidates) {
    const lines = artifact.content.split('\n').filter(Boolean); const events = []
    try { for (const line of lines) events.push(...decodeStorageRecord(JSON.parse(line))) } catch { fail('LIVE_HEADLESS_SESSION_DECODE_FAILED') }
    decoded.push({ summary: summarizeSession(events, sessionFile), sessionFile, ...(includeEvents ? { events } : {}) })
  }
  return decoded
}

export async function classifyNewSessionOwnership(before, sessionsRoot, expectedTaskRoot, expectedWorkspaceRoot, startedAt, endedAt = Date.now()) {
  if (!(before instanceof Set) || typeof expectedTaskRoot !== 'string' || !path.isAbsolute(expectedTaskRoot)
    || typeof expectedWorkspaceRoot !== 'string' || !path.isAbsolute(expectedWorkspaceRoot)
    || !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(endedAt) || endedAt < startedAt) {
    fail('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
  }
  const after = await snapshotSessionPaths(sessionsRoot)
  const created = [...after].filter(filename => !before.has(filename))
  const counts = { newArtifacts: created.length, decodedInWindow: 0, exactTaskRoot: 0, insideWorkspace: 0, outsideWorkspace: 0 }
  for (const sessionFile of created) {
    try {
      const artifact = await sessionArtifact(sessionFile, sessionsRoot)
      if (artifact.meta.createdAt < startedAt || artifact.meta.createdAt > endedAt || typeof artifact.meta.cwd !== 'string') continue
      counts.decodedInWindow += 1
      if (sameFilesystemPath(artifact.meta.cwd, expectedTaskRoot)) counts.exactTaskRoot += 1
      else if (contained(path.resolve(expectedWorkspaceRoot), path.resolve(artifact.meta.cwd))) counts.insideWorkspace += 1
      else counts.outsideWorkspace += 1
    } catch {}
  }
  return counts
}

export async function readNewSession(before, sessionsRoot, expectedTaskRoot, startedAt, endedAt = Date.now()) {
  const candidates = await readOwnedSessions(before, sessionsRoot, expectedTaskRoot, startedAt, endedAt)
  if (candidates.length !== 1) fail('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
  return candidates[0]
}

export async function cleanupOwnedSessions(before, sessionsRoot, expectedTaskRoot, startedAt, endedAt = Date.now()) {
  const root = path.resolve(sessionsRoot)
  const candidates = await readOwnedSessions(before, root, expectedTaskRoot, startedAt, endedAt)
  for (const { sessionFile } of candidates) {
    const filename = path.resolve(sessionFile)
    if (!contained(root, filename) || (!filename.endsWith('.jsonl') && !filename.endsWith('.jsonl.zstd'))) {
      fail('LIVE_HEADLESS_SESSION_CLEANUP_BLOCKED')
    }
    const artifact = await sessionArtifact(filename, root)
    if (artifact.meta.cwd === undefined || !sameFilesystemPath(artifact.meta.cwd, expectedTaskRoot)
      || artifact.meta.createdAt < startedAt || artifact.meta.createdAt > endedAt) {
      fail('LIVE_HEADLESS_SESSION_CLEANUP_BLOCKED')
    }
    await rm(filename)
    let current = path.dirname(filename)
    while (contained(root, current) && !sameFilesystemPath(current, root)) {
      if ((await readdir(current)).length !== 0) break
      await rmdir(current)
      current = path.dirname(current)
    }
  }
  return { outcome: 'removed', artifacts: candidates.length }
}

async function workflowEvidence(taskId, taskRoot) {
  const { EventStore, project } = await import(localPackageModuleUrl('workflow-core').href); const events = []
  for await (const event of new EventStore(taskRoot).read(taskId)) events.push(event)
  const state = project(events); const requiredStages = ['S001-quality-profile', 'S002-statistics-descriptive']
  if (requiredStages.some(stageId => state.stages[stageId]?.status !== 'completed')) fail('LIVE_HEADLESS_WORKFLOW_INCOMPLETE')
  if (state.artifacts.length === 0) fail('LIVE_HEADLESS_ARTIFACT_EVIDENCE_MISSING')
  const artifactHashes = []
  for (const artifact of state.artifacts) {
    const filename = path.resolve(taskRoot, artifact.path)
    if (!contained(taskRoot, filename) || !existsSync(filename)) fail('LIVE_HEADLESS_ARTIFACT_UNREADABLE')
    const digest = createHash('sha256').update(await readFile(filename)).digest('hex')
    if (digest !== artifact.sha256) fail('LIVE_HEADLESS_ARTIFACT_HASH_MISMATCH')
    artifactHashes.push(artifact.sha256)
  }
  return { eventTypes: [...new Set(events.map(event => event.type))].sort(), completedStages: requiredStages, artifactSha256: artifactHashes.sort() }
}

export function assertSessionEvidence(summary) {
  const required = ['turn/start', 'turn/end', 'assistant/message', 'tool/call', 'tool/result', 'approval/asked', 'approval/decided', 'request/header']
  if (required.some(type => !summary.eventTypes.includes(type))) fail('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
  if (summary.workerCalls !== 2 || summary.toolCalls !== 2 || summary.toolResults !== 2 || summary.approvalsAsked !== 2 || summary.approvalsDecided !== 2
    || summary.exactCallEvidence !== true) {
    fail('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
  }
  if (summary.exactModelEvidence !== true || summary.models.length !== 1 || summary.models[0] !== 'deepseek-official/deepseek-v4-flash') fail('LIVE_HEADLESS_MODEL_EVIDENCE_MISSING')
}

export function classifyDshFailure(stderr) {
  if (/MISSING_CREDENTIAL|CREDENTIAL.*(?:MISSING|UNAVAILABLE)|NO_CREDENTIAL/iu.test(stderr)) {
    return 'LIVE_HEADLESS_CREDENTIAL_UNAVAILABLE'
  }
  if (/UNSUPPORTED_SCHEMA|unsupported (?:JSON )?schema|not a supported keyword|subset: type\/oneOf\/properties/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_UNSUPPORTED_SCHEMA'
  }
  if (/Required Harness capabilities are missing|HARNESS_CAPABILITY_MISSING/iu.test(stderr)) {
    return 'LIVE_HEADLESS_HARNESS_CAPABILITY_MISSING'
  }
  if (/waiting for (?:service|services)|unresolved services/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_UNRESOLVED_SERVICES'
  }
  if (/no agent factory|NO_FACTORY/iu.test(stderr)) return 'LIVE_HEADLESS_DSH_NO_AGENT_FACTORY'
  if (/agentDefaultModel|default model|model selection/iu.test(stderr)) return 'LIVE_HEADLESS_DSH_DEFAULT_MODEL_INVALID'
  if (/session (?:persistence|prepare|storage)|session persistence is not configured/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_SESSION_PREPARE_FAILED'
  }
  if (/system[- ]prompt|systemPrompt|prompt assembly/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_SYSTEM_PROMPT_ASSEMBLY_FAILED'
  }
  if (/tool parameters|parameters.*lossless|lossless JSON/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_TOOL_PARAMETERS_INVALID'
  }
  if (/Cannot find (?:package|module)|ERR_MODULE_NOT_FOUND/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_PROFILE_RESOLUTION_FAILED'
  }
  if (/plugin\(s\) failed to load/iu.test(stderr)) return 'LIVE_HEADLESS_DSH_PLUGIN_LOAD_FAILED'
  if (/did not activate/iu.test(stderr)) return 'LIVE_HEADLESS_DSH_PLUGIN_ACTIVATION_FAILED'
  if (/PROFILE_(?:WORKSPACE_ROOT|PROJECT_ROOT|TASK)_/u.test(stderr)) return 'LIVE_HEADLESS_PROFILE_RUNTIME_CONFIG_INVALID'
  if (/failed to (?:read|parse) (?:patch|profile manifest)|profile bundle/iu.test(stderr)) {
    return 'LIVE_HEADLESS_DSH_PROFILE_PATCH_INVALID'
  }
  if (/cordis|bundle|profile|patch/iu.test(stderr)) return 'LIVE_HEADLESS_DSH_PROFILE_BOOT_FAILED'
  return 'LIVE_HEADLESS_DSH_FAILED'
}

export function profileCompositionPreflightArgs() {
  return ['--profile', PROFILE_NAME, '--dump-config']
}

function dshChildEnvironment(extra) {
  const environment = createPnpmEnvironment(process.env)
  Object.assign(environment, extra)
  delete environment.DEEPSEEK_API_KEY
  delete environment.DEEPSEEK_BASE_URL
  return environment
}

async function runProfileCompositionPreflight(profileDir, dshHome, deadline) {
  const executable = path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(executable)) fail('LIVE_HEADLESS_DSH_BINARY_MISSING')
  const result = await runCommand(process.execPath, [executable, ...profileCompositionPreflightArgs()], {
    cwd: profileDir,
    env: dshChildEnvironment({ DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1' }),
    timeoutMs: remainingLiveBudget(deadline, Date.now(), 30_000),
  })
  if (result.timedOut) {
    if (Date.now() >= deadline) fail('LIVE_HEADLESS_TOTAL_TIMEOUT')
    fail('LIVE_HEADLESS_PROFILE_COMPOSITION_TIMEOUT')
  }
  if (result.code !== 0) fail('LIVE_HEADLESS_PROFILE_COMPOSITION_FAILED')
}


function livePrompt(calls) {
  if (!Array.isArray(calls) || calls.length !== 2) fail('LIVE_HEADLESS_WORKER_DIGEST_INVALID')
  return [
    'Execute only this controlled data-analysis test. Do not use shell, filesystem, web, planning, delivery, or any tool other than worker_run.',
    'Call worker_run exactly twice, sequentially, using the exact approved payloads below. Do not invent a third call.',
    `First JSON arguments: ${JSON.stringify(calls[0])}`,
    `Second JSON arguments: ${JSON.stringify(calls[1])}`,
    'After the two successful tool results, reply with a one-sentence completion note.',
  ].join('\n')
}

async function runHeadless(profileDir, dshHome, task, limits, deadline) {
  const executable = path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(executable)) fail('LIVE_HEADLESS_DSH_BINARY_MISSING')
  const calls = createLiveWorkerCalls(task)
  const environment = dshChildEnvironment({
    DSH_HOME: dshHome,
    DA_WORKSPACE_ROOT: task.workspaceRoot,
    DA_PROJECT_ROOT: PROJECT_ROOT,
    DA_PYTHON: path.join(PROJECT_ROOT, '.venv', 'Scripts', 'python.exe'),
    DA_LIVE_MAX_MODEL_CALLS: String(limits.maxModelCalls),
    DA_LIVE_MAX_TOKENS: String(limits.maxTokens),
    ...createWorkerDigestEnvironment(calls),
    DSH_TELEMETRY_DISABLED: '1',
  })
  const result = await runCommand(process.execPath, [executable, '--profile', PROFILE_NAME, livePrompt(calls)], {
    cwd: task.taskRoot,
    env: environment,
    timeoutMs: remainingLiveBudget(deadline),
  })
  if (result.timedOut) {
    if (Date.now() >= deadline) fail('LIVE_HEADLESS_TOTAL_TIMEOUT')
    fail('LIVE_HEADLESS_DSH_TIMEOUT')
  }
  if (result.code !== 0) fail(classifyDshFailure(result.stderr))
}

async function writeReport(runRoot, report) { await writeFile(path.join(runRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' }) }

export function parseLiveHeadlessOptions(argv) {
  const options = { maxModelCalls: DEFAULT_MAX_MODEL_CALLS, maxTokens: DEFAULT_MAX_TOKENS, timeoutMs: DEFAULT_TIMEOUT_MS }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]; const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) fail('LIVE_HEADLESS_ARGUMENT_VALUE_REQUIRED')
    if (flag === '--max-model-calls') options.maxModelCalls = positiveInteger(value, 'LIVE_HEADLESS_MODEL_CALL_LIMIT_INVALID', DEFAULT_MAX_MODEL_CALLS)
    else if (flag === '--max-tokens') options.maxTokens = positiveInteger(value, 'LIVE_HEADLESS_TOKEN_LIMIT_INVALID', DEFAULT_MAX_TOKENS)
    else if (flag === '--timeout-ms') options.timeoutMs = positiveInteger(value, 'LIVE_HEADLESS_TIMEOUT_INVALID', DEFAULT_TIMEOUT_MS)
    else fail('LIVE_HEADLESS_ARGUMENT_INVALID')
    index += 1
  }
  return options
}

export function assertLiveHeadlessGate(options, environment = process.env) {
  if (environment.DA_RUN_LIVE_HEADLESS !== '1') fail('LIVE_HEADLESS_OPT_IN_REQUIRED')
  if (typeof environment.DSH_HOME !== 'string' || !path.isAbsolute(environment.DSH_HOME)) fail('LIVE_HEADLESS_DSH_HOME_REQUIRED')
  return { maxModelCalls: options.maxModelCalls, maxTokens: options.maxTokens, timeoutMs: options.timeoutMs }
}

async function main() {
  const options = assertLiveHeadlessGate(parseLiveHeadlessOptions(process.argv.slice(2)))
  const startedAt = Date.now()
  const deadline = createLiveDeadline(startedAt, options.timeoutMs)
  const configuredDshHome = path.resolve(process.env.DSH_HOME); const runRoot = path.join(PROJECT_ROOT, 'try', 'live-headless', safeRunId())
  const dshHome = configuredDshHome; let before = new Set(); let task
  await mkdir(path.dirname(runRoot), { recursive: true }); await mkdir(runRoot, { recursive: false }); let profileDir; let phase = 'tarball-build'
  try {
    const artifacts = await buildTarballs(runRoot, deadline); phase = 'task-prepare'; task = await prepareTask(runRoot)
    before = await snapshotSessionPaths(path.join(dshHome, 'sessions'))
    phase = 'profile-install'; profileDir = await installProfile(dshHome, artifacts, runRoot, deadline)
    phase = 'profile-composition-preflight'
    await runProfileCompositionPreflight(profileDir, dshHome, deadline)
    phase = 'headless-task'
    await runHeadless(profileDir, dshHome, task, options, deadline)
    phase = 'evidence-readback'
    const session = await readNewSession(before, path.join(dshHome, 'sessions'), task.taskRoot, startedAt); const workflow = await workflowEvidence(task.taskId, task.taskRoot)
    assertSessionEvidence(session.summary)
    const report = { schemaVersion: '1.0', outcome: 'passed', profile: PROFILE_NAME, model: 'deepseek-official/deepseek-v4-flash', limits: options, durationMs: Date.now() - startedAt, session: session.summary, workflow, deferred: ['LIVE_HEADLESS_REJECT_THEN_NEW_REQUEST_ID_RECOVERY_DEFERRED_TO_TASK5'] }
    await writeReport(runRoot, report); process.stdout.write(`${JSON.stringify(report)}\n`)
  } catch (error) {
    const failureSession = task === undefined ? undefined : await readNewSession(before, path.join(dshHome, 'sessions'), task.taskRoot, startedAt)
      .then(result => failureSessionEvidence(result.summary))
      .catch(() => undefined)
    await writeReport(runRoot, {
      schemaVersion: '1.0',
      outcome: 'failed',
      profile: PROFILE_NAME,
      limits: options,
      durationMs: Date.now() - startedAt,
      failureCode: stableLiveFailureCode(error),
      phase,
      ...(failureSession === undefined ? {} : { session: failureSession }),
    }).catch(() => {})
    throw error
  } finally {
    if (profileDir !== undefined && isOwnProfile(profileDir)) await rm(profileDir, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(error => { process.stderr.write(`${stableLiveFailureCode(error)}\n`); process.exitCode = 2 })
}
