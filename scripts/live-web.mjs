import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'

import { compatibilityChildEnvironment } from './compat-environment.mjs'
import { assertWebRunCleanup, createWebRunFinalizer, safeWebRunLimits } from './live-web-cleanup.mjs'
import { classifyNewSessionOwnership, cleanupOwnedSessions, readOwnedSessions, snapshotSessionPaths } from './live-headless.mjs'


const PROFILE_IDENTITY = '@data-analysis-agent/live-web-profile'
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE_NAME = 'data-analysis-web'
const DEFAULT_MAX_MODEL_CALLS = 16
const DEFAULT_MAX_TOKENS = 2048
const DEFAULT_TIMEOUT_MS = 600_000
const MAX_OFFICE_XML_BYTES = 8 * 1024 * 1024
const HARNESS_PACKAGES = [
  '@deepseek-ai/dsh', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-invariants', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-user-approval',
]
const TEST_LIMITS_PACKAGE = '@data-analysis-agent/live-web-limits'
const WEB_BROWSE_PACKAGES = [
  '@deepseek-ai/dsh-host-directory-picker-browse',
  '@deepseek-ai/dsh-client-ui-directory-picker-browse',
]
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
const LOCAL_PACKAGE_DIRECTORIES = { workspace: 'packages/workspace', 'workflow-core': 'packages/workflow-core' }


function fail(code) { throw new Error(code) }


export function parseOfficialWebUrl(line) {
  if (typeof line !== 'string') return undefined
  const match = /^dsh web: (http:\/\/(?:127\.0\.0\.1|localhost):(\d+))(?:\s|$)/u.exec(line)
  if (match === null) return undefined
  const port = Number(match[2])
  return Number.isSafeInteger(port) && port >= 1 && port <= 65_535 ? match[1] : undefined
}


function boundedPositiveInteger(value, code, maximum) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value)) fail(code)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) fail(code)
  return parsed
}


export function createLiveWebDeadline(startedAt, timeoutMs) {
  if (!Number.isSafeInteger(startedAt) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) fail('LIVE_WEB_TIMEOUT_INVALID')
  return startedAt + timeoutMs
}


export function remainingLiveWebBudget(deadline, now = Date.now(), stageMaximum = DEFAULT_TIMEOUT_MS) {
  if (!Number.isSafeInteger(deadline) || !Number.isSafeInteger(now) || !Number.isSafeInteger(stageMaximum) || stageMaximum < 1) {
    fail('LIVE_WEB_TOTAL_TIMEOUT')
  }
  const remaining = deadline - now
  if (remaining <= 0) fail('LIVE_WEB_TOTAL_TIMEOUT')
  return Math.min(remaining, stageMaximum)
}


function fileReference(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('workspace:')) fail('LIVE_WEB_TARBALL_INVALID')
  return `file:${value.replaceAll('\\', '/')}`
}


function rootVersions(manifest) {
  const declared = manifest?.devDependencies
  if (typeof declared !== 'object' || declared === null) fail('LIVE_WEB_HARNESS_VERSION_MISSING')
  const dependencies = {}
  for (const packageName of ['@deepseek-ai/cordis', ...HARNESS_PACKAGES]) {
    const version = declared[packageName]
    if (typeof version !== 'string' || version.includes('workspace:')) fail('LIVE_WEB_HARNESS_VERSION_MISSING')
    dependencies[packageName] = version
  }
  return dependencies
}


function contained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}


function relativePath(root, filename) {
  const relative = path.relative(root, filename)
  if (relative === '' || !contained(root, filename)) fail('LIVE_WEB_SOURCE_PATH_INVALID')
  return relative.split(path.sep).join('/')
}


function assertSourceBudget(deadline) {
  if (deadline !== undefined) remainingLiveWebBudget(deadline)
}


async function readSourceFile(filename, deadline, encoding) {
  const timeoutMs = deadline === undefined ? undefined : remainingLiveWebBudget(deadline)
  try {
    const result = timeoutMs === undefined
      ? encoding === undefined ? await readFile(filename) : await readFile(filename, encoding)
      : encoding === undefined
        ? await readFile(filename, { signal: AbortSignal.timeout(timeoutMs) })
        : await readFile(filename, { encoding, signal: AbortSignal.timeout(timeoutMs) })
    assertSourceBudget(deadline)
    return result
  } catch (error) {
    if (deadline !== undefined && Date.now() >= deadline) fail('LIVE_WEB_TOTAL_TIMEOUT')
    throw error
  }
}


async function sourceFiles(root, deadline) {
  assertSourceBudget(deadline)
  const sourceRoot = path.resolve(root)
  const rootStatus = await lstat(sourceRoot).catch(() => undefined)
  if (rootStatus === undefined || !rootStatus.isDirectory() || rootStatus.isSymbolicLink()) fail('LIVE_WEB_SOURCE_ROOT_INVALID')
  const files = []
  async function walk(current) {
    assertSourceBudget(deadline)
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      assertSourceBudget(deadline)
      const filename = path.resolve(current, entry.name)
      if (!contained(sourceRoot, filename)) fail('LIVE_WEB_SOURCE_PATH_INVALID')
      const status = await lstat(filename)
      if (status.isSymbolicLink()) fail('LIVE_WEB_SOURCE_REPARSE_POINT')
      if (status.isDirectory()) await walk(filename)
      else if (status.isFile()) files.push({ filename, relative: relativePath(sourceRoot, filename), size: status.size })
      else fail('LIVE_WEB_SOURCE_ENTRY_INVALID')
    }
  }
  await walk(sourceRoot)
  return { sourceRoot, files }
}


function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}


export async function sourceManifest(root, deadline) {
  const { files } = await sourceFiles(root, deadline)
  const entries = []
  for (const file of files) {
    assertSourceBudget(deadline)
    const bytes = await readSourceFile(file.filename, deadline)
    entries.push({ path: file.relative, size: file.size, sha256: sha256(bytes) })
  }
  return { schemaVersion: '1.0', entries }
}


function sourceCredentialOrPiiCode(text) {
  if (/-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----/iu.test(text)
    || /(?:DEEPSEEK|OPENAI|API)[_ -]?KEY\s*[:=]/iu.test(text)
    || /authorization\s*:\s*bearer\s+\S+/iu.test(text)
    || /\b(?:sk|ds)-[A-Za-z0-9_-]{12,}\b/u.test(text)
    || /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9]+[_-])?(?:password|token|secret)\s*[:=]\s*["']?(?!(?:example|placeholder|sentinel|test)\b|[$<])[^\s"'`,;#]{8,}/iu.test(text)) {
    return 'LIVE_WEB_SOURCE_CREDENTIALS_DETECTED'
  }
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu.test(text)
    || /(?<!\d)1[3-9]\d{9}(?!\d)/u.test(text)
    || /(?<!\d)\d{17}[\dXx](?!\d)/u.test(text)) return 'LIVE_WEB_SOURCE_PII_SUSPECTED'
  return undefined
}


function officeXmlContents(archive, deadline) {
  assertSourceBudget(deadline)
  let end = -1
  for (let index = archive.length - 22; index >= Math.max(0, archive.length - 65_557); index -= 1) {
    if (archive.readUInt32LE(index) === 0x06054b50) { end = index; break }
  }
  if (end < 0 || end + 22 > archive.length) fail('LIVE_WEB_OFFICE_ARCHIVE_INVALID')
  const entries = archive.readUInt16LE(end + 10)
  const centralSize = archive.readUInt32LE(end + 12)
  const centralOffset = archive.readUInt32LE(end + 16)
  if (centralOffset + centralSize > archive.length) fail('LIVE_WEB_OFFICE_ARCHIVE_INVALID')
  const xml = []
  let offset = centralOffset
  for (let index = 0; index < entries; index += 1) {
    assertSourceBudget(deadline)
    if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) fail('LIVE_WEB_OFFICE_ARCHIVE_INVALID')
    const method = archive.readUInt16LE(offset + 10)
    const compressedSize = archive.readUInt32LE(offset + 20)
    const uncompressedSize = archive.readUInt32LE(offset + 24)
    const nameLength = archive.readUInt16LE(offset + 28)
    const extraLength = archive.readUInt16LE(offset + 30)
    const commentLength = archive.readUInt16LE(offset + 32)
    const localOffset = archive.readUInt32LE(offset + 42)
    const next = offset + 46 + nameLength + extraLength + commentLength
    if (next > archive.length || localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) fail('LIVE_WEB_OFFICE_ARCHIVE_INVALID')
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    const localNameLength = archive.readUInt16LE(localOffset + 26)
    const localExtraLength = archive.readUInt16LE(localOffset + 28)
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    if (dataOffset + compressedSize > archive.length || uncompressedSize > MAX_OFFICE_XML_BYTES) fail('LIVE_WEB_OFFICE_ARCHIVE_INVALID')
    if (/\.(?:xml|rels)$/iu.test(name)) {
      const compressed = archive.subarray(dataOffset, dataOffset + compressedSize)
      const content = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed, { maxOutputLength: MAX_OFFICE_XML_BYTES }) : undefined
      if (content === undefined || content.length > MAX_OFFICE_XML_BYTES) fail('LIVE_WEB_OFFICE_ARCHIVE_INVALID')
      xml.push(content)
    }
    offset = next
  }
  return xml
}


function isOfficeDocument(relative) {
  return /\.(?:docx|xlsx|pptx)$/iu.test(relative)
}


function isChatRecordName(name) {
  return /(?:^|[._ -])(?:chat|conversation)(?:[._ -]|$)|聊天记录/iu.test(name)
}


async function blindScopeEntries(root, deadline) {
  assertSourceBudget(deadline)
  const sourceRoot = path.resolve(root)
  const entries = await readdir(sourceRoot, { withFileTypes: true })
  assertSourceBudget(deadline)
  const scope = entries
    .filter(entry => entry.name === 'input'
      || isChatRecordName(entry.name)
      || ['request.md', 'request.txt'].includes(entry.name.toLowerCase()))
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right))
  const inputChatRecord = (await sourceFiles(sourceRoot, deadline)).files.some(file => {
    const segments = file.relative.split('/')
    return segments[0] === 'input' && isChatRecordName(segments.at(-1) ?? '')
  })
  if (!scope.includes('input') || (!scope.some(isChatRecordName) && !inputChatRecord)) {
    fail('LIVE_WEB_SOURCE_SCOPE_MISSING')
  }
  return scope
}


export async function inspectArchivedProject(root, deadline) {
  const { sourceRoot, files } = await sourceFiles(root, deadline)
  for (const file of files) {
    assertSourceBudget(deadline)
    if (file.relative === 'task.json' || file.relative === 'metadata.json') {
      fail('LIVE_WEB_SOURCE_METADATA_DENIED')
    }
    const pathCode = sourceCredentialOrPiiCode(file.relative)
    if (pathCode !== undefined) fail(pathCode)
    const bytes = await readSourceFile(file.filename, deadline)
    const code = sourceCredentialOrPiiCode(bytes.toString('utf8'))
    if (code !== undefined) fail(code)
    if (isOfficeDocument(file.relative)) {
      for (const xml of officeXmlContents(bytes, deadline)) {
        const officeCode = sourceCredentialOrPiiCode(xml.toString('utf8'))
        if (officeCode !== undefined) fail(officeCode)
      }
    }
  }
  const manifest = {
    schemaVersion: '1.0',
    entries: [],
  }
  for (const file of files) {
    assertSourceBudget(deadline)
    manifest.entries.push({ path: file.relative, size: file.size, sha256: sha256(await readSourceFile(file.filename, deadline)) })
  }
  return { manifest, scope: await blindScopeEntries(sourceRoot, deadline) }
}


async function copyBlindEntry(sourceRoot, origin, destination, deadline) {
  assertSourceBudget(deadline)
  if (!contained(sourceRoot, origin)) fail('LIVE_WEB_SOURCE_PATH_INVALID')
  const status = await lstat(origin)
  if (status.isSymbolicLink()) fail('LIVE_WEB_SOURCE_REPARSE_POINT')
  if (status.isDirectory()) {
    await mkdir(destination)
    for (const entry of (await readdir(origin, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
      await copyBlindEntry(sourceRoot, path.join(origin, entry.name), path.join(destination, entry.name), deadline)
    }
    return
  }
  if (!status.isFile()) fail('LIVE_WEB_SOURCE_ENTRY_INVALID')
  const contents = await readSourceFile(origin, deadline)
  assertSourceBudget(deadline)
  await writeFile(destination, contents, { flag: 'wx' })
  assertSourceBudget(deadline)
}


async function copyBlindContents(sourceRoot, origin, destination, deadline) {
  assertSourceBudget(deadline)
  for (const entry of (await readdir(origin, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
    assertSourceBudget(deadline)
    const sourceEntry = path.join(origin, entry.name)
    const destinationEntry = path.join(destination, entry.name)
    if (!contained(sourceRoot, sourceEntry) || !contained(destination, destinationEntry)) fail('LIVE_WEB_SOURCE_PATH_INVALID')
    await copyBlindEntry(sourceRoot, sourceEntry, destinationEntry, deadline)
  }
}


export async function copyBlindScope(source, target, scope, deadline) {
  const { sourceRoot } = await sourceFiles(source, deadline)
  assertSourceBudget(deadline)
  const targetRoot = path.resolve(target)
  if (!path.isAbsolute(target) || contained(sourceRoot, targetRoot)) fail('LIVE_WEB_COPY_TARGET_INVALID')
  const expectedScope = await blindScopeEntries(sourceRoot, deadline)
  if (!Array.isArray(scope) || scope.length !== expectedScope.length || scope.some((entry, index) => entry !== expectedScope[index])) {
    fail('LIVE_WEB_SOURCE_SCOPE_INVALID')
  }
  try { await mkdir(targetRoot, { recursive: false }) } catch { fail('LIVE_WEB_COPY_TARGET_EXISTS') }
  try {
    for (const relative of expectedScope) {
      assertSourceBudget(deadline)
      const origin = path.resolve(sourceRoot, relative)
      const destination = path.resolve(targetRoot, relative)
      if (!contained(sourceRoot, origin) || !contained(targetRoot, destination)) fail('LIVE_WEB_SOURCE_PATH_INVALID')
      await copyBlindEntry(sourceRoot, origin, destination, deadline)
    }
    return targetRoot
  } catch (error) {
    await rm(targetRoot, { recursive: true, force: true })
    throw error
  }
}


export function parseLiveWebOptions(argv) {
  const values = new Map()
  let surfaceSmoke = false
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--surface-smoke') {
      if (surfaceSmoke) fail('LIVE_WEB_ARGUMENT_INVALID')
      surfaceSmoke = true
      continue
    }
    if (!['--archived-project', '--model', '--max-model-calls', '--max-tokens', '--timeout-ms', '--browser'].includes(token)) fail('LIVE_WEB_ARGUMENT_INVALID')
    if (values.has(token)) fail('LIVE_WEB_ARGUMENT_INVALID')
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) fail('LIVE_WEB_ARGUMENT_INVALID')
    values.set(token, value)
    index += 1
  }
  const archivedProject = values.get('--archived-project')
  if (surfaceSmoke && archivedProject !== undefined) fail('LIVE_WEB_ARGUMENT_INVALID')
  if (!surfaceSmoke && archivedProject === undefined) fail('LIVE_WEB_ARCHIVED_PROJECT_REQUIRED')
  if (archivedProject !== undefined && !path.isAbsolute(archivedProject)) fail('LIVE_WEB_ARCHIVED_PROJECT_INVALID')
  const model = values.get('--model')
  if (model !== 'deepseek-v4-flash') fail('LIVE_WEB_MODEL_INVALID')
  const browser = values.get('--browser') ?? 'playwright'
  if (!['playwright', 'codex'].includes(browser)) fail('LIVE_WEB_ARGUMENT_INVALID')
  const timeoutLimit = browser === 'codex' ? 1_800_000 : DEFAULT_TIMEOUT_MS
  return {
    browser,
    surfaceSmoke,
    archivedProject: archivedProject === undefined ? undefined : path.resolve(archivedProject),
    model,
    maxModelCalls: values.has('--max-model-calls')
      ? boundedPositiveInteger(values.get('--max-model-calls'), 'LIVE_WEB_LIMIT_INVALID', DEFAULT_MAX_MODEL_CALLS)
      : DEFAULT_MAX_MODEL_CALLS,
    maxTokens: values.has('--max-tokens')
      ? boundedPositiveInteger(values.get('--max-tokens'), 'LIVE_WEB_LIMIT_INVALID', DEFAULT_MAX_TOKENS)
      : DEFAULT_MAX_TOKENS,
    timeoutMs: values.has('--timeout-ms')
      ? boundedPositiveInteger(values.get('--timeout-ms'), 'LIVE_WEB_LIMIT_INVALID', timeoutLimit)
      : timeoutLimit,
  }
}


export function assertLiveWebGate(options, environment = process.env) {
  if (environment.DA_RUN_LIVE_WEB !== '1') fail('LIVE_WEB_OPT_IN_REQUIRED')
  if (typeof environment.DSH_HOME !== 'string' || !path.isAbsolute(environment.DSH_HOME)) fail('LIVE_WEB_DSH_HOME_REQUIRED')
  return options
}


export function lockedHarnessOverrides(lockfile) {
  const versions = {}
  for (const [, name, version] of lockfile.matchAll(/^ {2}'(@deepseek-ai\/[^'@]+)@([^'(]+)':$/gmu)) {
    if (versions[name] !== undefined && versions[name] !== version) fail('LIVE_WEB_HARNESS_LOCK_AMBIGUOUS')
    versions[name] = version
  }
  if (Object.keys(versions).length === 0) fail('LIVE_WEB_HARNESS_LOCK_MISSING')
  return versions
}


export function createLiveWebProfileManifest(artifacts, manifest, harnessOverrides = {}) {
  if (typeof artifacts !== 'object' || artifacts === null || Array.isArray(artifacts)) fail('LIVE_WEB_ARTIFACTS_INVALID')
  const dependencies = Object.fromEntries(Object.entries(artifacts).map(([name, filename]) => [name, fileReference(filename)]))
  const harnessDependencies = rootVersions(manifest)
  const webVersion = harnessDependencies['@deepseek-ai/dsh-web-app']
  return {
    name: PROFILE_IDENTITY,
    private: true,
    type: 'module',
    packageManager: 'pnpm@10.23.0',
    pnpm: { overrides: { ...harnessOverrides, ...dependencies } },
    dependencies: {
      ...dependencies,
      ...harnessDependencies,
      ...Object.fromEntries(WEB_BROWSE_PACKAGES.map(name => [name, webVersion])),
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@data-analysis-agent/profile'],
      },
    },
  }
}


export function createLiveWebProfilePatch() {
  return [
    '# Test-only live-Web budget guard. It is never part of the production Profile.',
    '- insert:',
    '    - id: live-web-limits',
    `      name: '${TEST_LIMITS_PACKAGE}'`,
    '',
  ].join('\n')
}


export function liveWebRuntimeOverrides() {
  // Exercise the official adaptive picker through its documented unattended
  // branch so the browser receives the matching browse host/client pair.
  return { SSH_TTY: 'data-analysis-live-web-browse' }
}


export function stableLiveWebFailureCode(error) {
  const message = error instanceof Error ? error.message : ''
  return /^LIVE_WEB_[A-Z0-9_]+$/u.test(message) ? message : 'LIVE_WEB_FAILED'
}


const REQUIRED_WEB_OPERATIONS = [
  'quality.profile',
  'statistics.descriptive',
  'delivery.package',
  'validation.verify',
  'delivery.publish',
]
const REQUIRED_WEB_SKILLS = [
  'requirement-plan',
  'adaptive-analysis-workflow',
  'data-quality-provenance',
  'statistical-analysis',
  'deliverable-production',
  'delivery-validation',
]


export function liveWorkflowCorrection(taskId, taskRoot) {
  if (typeof taskId !== 'string' || taskId === '' || typeof taskRoot !== 'string' || !path.isAbsolute(taskRoot)) {
    fail('LIVE_WEB_UI_CONFIGURATION_INVALID')
  }
  return `继续当前任务 ${taskId}。你已经完成输入检查；不要再调用 glob/read/pwsh/skill/todo_write，也不要只回复说明。`+
    `下一次工具调用必须是 workflow_plan，taskRoot 为 ${taskRoot}，计划按顺序包含 quality.profile、statistics.descriptive、`+
    'delivery.package、validation.verify、delivery.publish。计划获批后立即用 worker_run 执行各阶段，并在验证通过后调用 delivery_publish，直到 output/final 有真实交付。'
}


function objectValue(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
}


function containsAll(values, required) {
  return Array.isArray(values) && required.every(value => values.includes(value))
}


export function assertRealWorkflowEvidence(evidence, expectedModel) {
  const root = objectValue(evidence)
  const ui = objectValue(root?.ui)
  const session = objectValue(root?.session)
  const workflow = objectValue(root?.workflow)
  const expectedRoute = `deepseek-official/${expectedModel}`
  const models = Array.isArray(session?.models) ? session.models : []
  const workerRuns = Array.isArray(session?.toolNames)
    ? session.toolNames.filter(name => name === 'worker_run').length
    : 0
  if (
    ui?.workspaceSelected !== true
    || ui.submitted !== true
    || ui.planApprovalObserved !== true
    || ui.finalApprovalObserved !== true
    || ui.finalAbsentBeforeApproval !== true
    || ui.refreshed !== true
    || !containsAll(ui.skillsInjected, REQUIRED_WEB_SKILLS)
    || session?.exactModelEvidence !== true
    || session.allToolResultsPaired !== true
    || models.length !== 1
    || models[0] !== expectedRoute
    || !containsAll(session.toolNames, ['workflow_plan', 'delivery_publish'])
    || workerRuns < 4
    || workflow?.planApproved !== true
    || !containsAll(workflow.completedOperations, REQUIRED_WEB_OPERATIONS)
    || workflow.validationPassed !== true
    || workflow.finalPublished !== true
    || workflow.artifactHashesVerified !== true
    || root?.sourceUnchanged !== true
  ) fail('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
  return evidence
}


export function resolveLiveDoctorModel(report, requestedModel) {
  const live = typeof report === 'object' && report !== null ? report.liveDeepSeek : undefined
  const model = typeof live === 'object' && live !== null ? live.model : undefined
  if (typeof model !== 'string' || model.length === 0) fail('LIVE_WEB_DOCTOR_FAILED')
  if (model !== requestedModel) fail('LIVE_WEB_DOCTOR_MODEL_MISMATCH')
  return model
}


function pnpmCommand() { return process.platform === 'win32' ? 'corepack.cmd' : 'corepack' }


function createPnpmEnvironment(source = process.env) {
  const environment = { ...compatibilityChildEnvironment(source) }
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE']) {
    if (typeof source[key] === 'string' && source[key].length > 0) environment[key] = source[key]
  }
  return environment
}


function dshChildEnvironment(extra) {
  const environment = createPnpmEnvironment(process.env)
  Object.assign(environment, extra)
  delete environment.DEEPSEEK_API_KEY
  delete environment.DEEPSEEK_BASE_URL
  return environment
}


async function runCommand(command, args, { cwd, env, timeoutMs, deadline, captureStderr = false, captureStdout = false }) {
  return new Promise((resolve, reject) => {
    let timedOut = false
    const stderr = []
    let stderrBytes = 0
    const stdout = []
    let stdoutBytes = 0
    const child = spawn(command, args, {
      cwd,
      env,
      shell: process.platform === 'win32' && command === pnpmCommand(),
      stdio: [
        'ignore',
        captureStdout ? 'pipe' : 'ignore',
        captureStderr ? 'pipe' : 'ignore',
      ],
      windowsHide: true,
    })
    child.stdout?.on('data', chunk => {
      if (stdoutBytes >= 8192) return
      const bytes = Buffer.from(chunk)
      stdout.push(bytes.subarray(0, 8192 - stdoutBytes))
      stdoutBytes += bytes.length
    })
    child.stderr?.on('data', chunk => {
      if (stderrBytes >= 8192) return
      const bytes = Buffer.from(chunk)
      stderr.push(bytes.subarray(0, 8192 - stderrBytes))
      stderrBytes += bytes.length
    })
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    child.once('error', () => { clearTimeout(timer); reject(new Error('LIVE_WEB_COMMAND_START_FAILED')) })
    child.once('close', code => {
      clearTimeout(timer)
      resolve({
        code: code ?? 1,
        timedOut,
        deadlineExpired: typeof deadline === 'number' && Date.now() >= deadline,
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdout: Buffer.concat(stdout).toString('utf8'),
      })
    })
  })
}


async function requireCommand(command, args, options, code) {
  const result = await runCommand(command, args, options)
  if (result.timedOut) {
    if (result.deadlineExpired) fail('LIVE_WEB_TOTAL_TIMEOUT')
    fail(`${code}_TIMEOUT`)
  }
  if (result.code !== 0) {
    if (code === 'LIVE_WEB_PROFILE_INSTALL_FAILED') {
      const reason = /\bERR_PNPM_([A-Z_]+)\b/u.exec(`${result.stdout}\n${result.stderr}`)?.[1]
      if (reason !== undefined) fail(`${code}_${reason}`)
    }
    fail(code)
  }
}


async function verifyDoctorLiveModel(requestedModel, dshHome, deadline) {
  const result = await runCommand(process.execPath, [
    path.join(PROJECT_ROOT, 'scripts', 'doctor.mjs'), '--require-live-deepseek', '--json',
  ], {
    cwd: PROJECT_ROOT,
    env: dshChildEnvironment({ DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1' }),
    timeoutMs: remainingLiveWebBudget(deadline, Date.now(), 30_000),
    deadline,
    captureStderr: true,
    captureStdout: true,
  })
  if (result.timedOut) {
    if (result.deadlineExpired) fail('LIVE_WEB_TOTAL_TIMEOUT')
    fail('LIVE_WEB_DOCTOR_FAILED')
  }
  if (result.code !== 0) fail('LIVE_WEB_DOCTOR_FAILED')
  try {
    return resolveLiveDoctorModel(JSON.parse(result.stdout), requestedModel)
  } catch (error) {
    if (error instanceof Error && /^LIVE_WEB_DOCTOR_/u.test(error.message)) throw error
    fail('LIVE_WEB_DOCTOR_FAILED')
  }
}


function safeRunId() {
  return `${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${process.pid}-${randomUUID().slice(0, 8)}`
}


function artifactFilename(name, version) { return `${name.slice(1).replaceAll('/', '-')}-${version}.tgz` }


async function artifactMap(artifactsRoot) {
  const artifacts = {}
  for (const [name, directory] of PROJECT_PACKAGES) {
    const manifest = JSON.parse(await readFile(path.join(PROJECT_ROOT, directory, 'package.json'), 'utf8'))
    const filename = path.join(artifactsRoot, artifactFilename(name, manifest.version))
    if (!existsSync(filename)) fail('LIVE_WEB_TARBALL_MISSING')
    artifacts[name] = filename
  }
  const fixtureRoot = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', 'web-limits')
  const fixtureManifest = JSON.parse(await readFile(path.join(fixtureRoot, 'package.json'), 'utf8'))
  const fixture = path.join(artifactsRoot, artifactFilename(TEST_LIMITS_PACKAGE, fixtureManifest.version))
  if (!existsSync(fixture)) fail('LIVE_WEB_TARBALL_MISSING')
  artifacts[TEST_LIMITS_PACKAGE] = fixture
  return artifacts
}


async function buildTarballs(runRoot, deadline) {
  const artifactsRoot = path.join(runRoot, 'artifacts')
  await mkdir(artifactsRoot, { recursive: true })
  const userConfig = path.join(runRoot, 'pnpm-userconfig.cjs')
  await writeFile(userConfig, 'registry=https://registry.npmjs.org/\n', { encoding: 'utf8', flag: 'wx' })
  const commandOptions = () => ({
    cwd: PROJECT_ROOT,
    env: createPnpmEnvironment(),
    timeoutMs: remainingLiveWebBudget(deadline),
    deadline,
  })
  await requireCommand(pnpmCommand(), ['pnpm', `--config.userconfig=${userConfig}`, 'build'], commandOptions(), 'LIVE_WEB_BUILD_FAILED')
  const filters = PROJECT_PACKAGES.flatMap(([name]) => ['--filter', name])
  await requireCommand(pnpmCommand(), ['pnpm', `--config.userconfig=${userConfig}`, ...filters, 'pack', '--pack-destination', artifactsRoot], commandOptions(), 'LIVE_WEB_PACK_FAILED')
  const fixtureRoot = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'live', 'web-limits')
  await requireCommand(pnpmCommand(), ['pnpm', '--dir', fixtureRoot, 'pack', '--pack-destination', artifactsRoot], commandOptions(), 'LIVE_WEB_FIXTURE_PACK_FAILED')
  return artifactMap(artifactsRoot)
}


function isOwnProfile(profileDir) {
  const manifest = path.join(profileDir, 'package.json')
  if (!existsSync(manifest)) return false
  try { return JSON.parse(readFileSync(manifest, 'utf8')).name === PROFILE_IDENTITY } catch { return false }
}


async function writeProfile(profileDir, artifacts) {
  const rootManifest = JSON.parse(await readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8'))
  const harnessOverrides = lockedHarnessOverrides(await readFile(path.join(PROJECT_ROOT, 'pnpm-lock.yaml'), 'utf8'))
  const externalArtifacts = Object.fromEntries(Object.entries(artifacts).map(([name, filename]) => [name, path.relative(profileDir, filename)]))
  await writeFile(path.join(profileDir, 'package.json'), `${JSON.stringify(createLiveWebProfileManifest(externalArtifacts, rootManifest, harnessOverrides), null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  await writeFile(path.join(profileDir, 'cordis.patch.yml'), createLiveWebProfilePatch(), { encoding: 'utf8', flag: 'wx' })
  await writeFile(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n', { encoding: 'utf8', flag: 'wx' })
}


async function installProfile(dshHome, artifacts, runRoot, deadline) {
  const profilesRoot = path.resolve(dshHome, 'profiles')
  const profileDir = path.resolve(profilesRoot, PROFILE_NAME)
  if (!contained(profilesRoot, profileDir)) fail('LIVE_WEB_PROFILE_PATH_INVALID')
  if (existsSync(profileDir)) fail('LIVE_WEB_PROFILE_EXISTS')
  await mkdir(profilesRoot, { recursive: true })
  try { await mkdir(profileDir) } catch { fail('LIVE_WEB_PROFILE_EXISTS') }
  try {
    await writeProfile(profileDir, artifacts)
    await requireCommand(pnpmCommand(), [
      'pnpm', `--config.userconfig=${path.join(runRoot, 'pnpm-userconfig.cjs')}`,
      'install', '--prefer-offline', '--ignore-workspace', '--lockfile=false', '--ignore-scripts', '--config.link-workspace-packages=false',
    ], {
      cwd: profileDir,
      env: createPnpmEnvironment(),
      timeoutMs: remainingLiveWebBudget(deadline),
      deadline,
      captureStdout: true,
      captureStderr: true,
    }, 'LIVE_WEB_PROFILE_INSTALL_FAILED')
    return profileDir
  } catch (error) {
    if (isOwnProfile(profileDir)) await rm(profileDir, { recursive: true, force: true })
    throw error
  }
}


export function classifyWebBootFailure(stderr) {
  if (/MISSING_CREDENTIAL|CREDENTIAL.*(?:MISSING|UNAVAILABLE)|NO_CREDENTIAL/iu.test(stderr)) return 'LIVE_WEB_CREDENTIAL_UNAVAILABLE'
  if (/UNSUPPORTED_SCHEMA|unsupported (?:JSON )?schema|not a supported keyword|subset: type\/oneOf\/properties/iu.test(stderr)) return 'LIVE_WEB_DSH_UNSUPPORTED_SCHEMA'
  if (/Required Harness capabilities are missing|HARNESS_CAPABILITY_MISSING/iu.test(stderr)) return 'LIVE_WEB_HARNESS_CAPABILITY_MISSING'
  if (/waiting for (?:service|services)|unresolved services/iu.test(stderr)) return 'LIVE_WEB_DSH_UNRESOLVED_SERVICES'
  if (/no agent factory|NO_FACTORY/iu.test(stderr)) return 'LIVE_WEB_DSH_NO_AGENT_FACTORY'
  if (/agentDefaultModel|default model|model selection/iu.test(stderr)) return 'LIVE_WEB_DSH_DEFAULT_MODEL_INVALID'
  if (/session (?:persistence|prepare|storage)|session persistence is not configured/iu.test(stderr)) return 'LIVE_WEB_DSH_SESSION_PREPARE_FAILED'
  if (/system[- ]prompt|systemPrompt|prompt assembly/iu.test(stderr)) return 'LIVE_WEB_DSH_SYSTEM_PROMPT_ASSEMBLY_FAILED'
  if (/tool parameters|parameters.*lossless|lossless JSON/iu.test(stderr)) return 'LIVE_WEB_DSH_TOOL_PARAMETERS_INVALID'
  if (/Cannot find (?:package|module)|ERR_MODULE_NOT_FOUND/iu.test(stderr)) return 'LIVE_WEB_DSH_PROFILE_RESOLUTION_FAILED'
  if (/plugin\(s\) failed to load/iu.test(stderr)) return 'LIVE_WEB_DSH_PLUGIN_LOAD_FAILED'
  if (/did not activate/iu.test(stderr)) return 'LIVE_WEB_DSH_PLUGIN_ACTIVATION_FAILED'
  if (/PROFILE_(?:WORKSPACE_ROOT|PROJECT_ROOT|TASK)_/u.test(stderr)) return 'LIVE_WEB_PROFILE_RUNTIME_CONFIG_INVALID'
  if (/failed to (?:read|parse) (?:patch|profile manifest)|profile bundle/iu.test(stderr)) return 'LIVE_WEB_DSH_PROFILE_PATCH_INVALID'
  if (/cordis|bundle|profile|patch/iu.test(stderr)) return 'LIVE_WEB_DSH_PROFILE_BOOT_FAILED'
  return 'LIVE_WEB_DSH_BOOT_FAILED'
}


export function profileCompositionPreflightArgs() {
  return ['--profile', PROFILE_NAME, '--dump-config']
}


export function profileCompositionCommandArgs(executable) {
  if (typeof executable !== 'string' || executable.length === 0) fail('LIVE_WEB_DSH_BINARY_MISSING')
  return [executable, ...profileCompositionPreflightArgs()]
}


async function runProfileCompositionPreflight(profileDir, dshHome, deadline) {
  const executable = path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(executable)) fail('LIVE_WEB_DSH_BINARY_MISSING')
  const result = await runCommand(process.execPath, profileCompositionCommandArgs(executable), {
    cwd: profileDir,
    env: dshChildEnvironment({ DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1' }),
    timeoutMs: remainingLiveWebBudget(deadline, Date.now(), 30_000),
    deadline,
    captureStderr: true,
  })
  if (result.timedOut) {
    if (result.deadlineExpired) fail('LIVE_WEB_TOTAL_TIMEOUT')
    fail('LIVE_WEB_PROFILE_COMPOSITION_TIMEOUT')
  }
  if (result.code !== 0) fail('LIVE_WEB_PROFILE_COMPOSITION_FAILED')
}


export async function stopOwnedProcess(child, timeoutMs = 5_000) {
  if (child === undefined || child === null || typeof child.once !== 'function' || typeof child.kill !== 'function'
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    fail('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED')
  }
  if (child.exitCode !== null) return
  await new Promise((resolve, reject) => {
    let settled = false
    const finish = error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener?.('close', onClose)
      if (error === undefined) resolve()
      else reject(error)
    }
    const onClose = () => finish(undefined)
    const timer = setTimeout(() => finish(new Error('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED')), timeoutMs)
    child.once('close', onClose)
    try {
      if (child.kill() === false) finish(new Error('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED'))
    } catch {
      finish(new Error('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED'))
    }
  })
}


export async function cleanupOwnedLiveWebResources(web, profileDir, timeoutMs = 5_000) {
  let cleanupFailure
  if (web !== undefined) {
    try {
      await stopOwnedProcess(web.child, timeoutMs)
    } catch (error) {
      cleanupFailure = error
    }
  }
  if (profileDir !== undefined && isOwnProfile(profileDir)) {
    try {
      await rm(profileDir, { recursive: true, force: true })
    } catch (error) {
      if (cleanupFailure === undefined) cleanupFailure = error
    }
  }
  if (cleanupFailure !== undefined) throw cleanupFailure
}


async function startOfficialWeb(profileDir, environment, deadline) {
  const executable = path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  if (!existsSync(executable)) fail('LIVE_WEB_DSH_BINARY_MISSING')
  const timeoutMs = remainingLiveWebBudget(deadline, Date.now(), 30_000)
  return new Promise((resolve, reject) => {
    let settled = false
    let stderrBytes = 0
    const stderr = []
    let stdoutTail = ''
    const child = spawn(process.execPath, [executable, '--profile', PROFILE_NAME, '--port', '0'], {
      cwd: profileDir,
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const rejectOnce = code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void stopOwnedProcess(child).then(
        () => reject(new Error(code)),
        () => reject(new Error('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED')),
      )
    }
    const timer = setTimeout(() => rejectOnce(Date.now() >= deadline ? 'LIVE_WEB_TOTAL_TIMEOUT' : 'LIVE_WEB_PROCESS_READINESS_TIMEOUT'), timeoutMs)
    child.once('error', () => rejectOnce('LIVE_WEB_PROCESS_START_FAILED'))
    child.stderr.on('data', chunk => {
      if (stderrBytes >= 8192) return
      const bytes = Buffer.from(chunk)
      stderr.push(bytes.subarray(0, 8192 - stderrBytes))
      stderrBytes += bytes.length
    })
    child.stdout.on('data', chunk => {
      stdoutTail = `${stdoutTail}${Buffer.from(chunk).toString('utf8')}`.slice(-4096)
      for (const line of stdoutTail.split(/\r?\n/u)) {
        const url = parseOfficialWebUrl(line)
        if (url === undefined || settled) continue
        settled = true
        clearTimeout(timer)
        resolve({ child, url })
      }
    })
    child.once('close', () => rejectOnce(classifyWebBootFailure(Buffer.concat(stderr).toString('utf8'))))
  })
}


async function requireWebHealth(url, deadline) {
  const timeoutMs = remainingLiveWebBudget(deadline, Date.now(), 15_000)
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) fail('LIVE_WEB_HEALTH_FAILED')
  } catch (error) {
    if (error instanceof Error && error.message === 'LIVE_WEB_HEALTH_FAILED') throw error
    if (Date.now() >= deadline) fail('LIVE_WEB_TOTAL_TIMEOUT')
    fail('LIVE_WEB_HEALTH_FAILED')
  }
}


function browserChannel() {
  const candidates = [
    ['msedge', [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(root => path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))],
    ['chrome', [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(root => path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))],
  ]
  for (const [channel, executables] of candidates) {
    if (executables.some(executable => existsSync(executable))) return channel
  }
  fail('LIVE_WEB_BROWSER_CHANNEL_UNAVAILABLE')
}


function localPackageModuleUrl(name) {
  const directory = LOCAL_PACKAGE_DIRECTORIES[name]
  if (directory === undefined) fail('LIVE_WEB_LOCAL_PACKAGE_UNKNOWN')
  return pathToFileURL(path.join(PROJECT_ROOT, directory, 'dist', 'index.js'))
}


async function copyInputIntoTask(stagedRoot, taskRoot, deadline) {
  assertSourceBudget(deadline)
  const sourceInput = path.join(stagedRoot, 'input')
  const destinationInput = path.join(taskRoot, 'input')
  const scaffoldPlaceholder = path.join(destinationInput, '.gitkeep')
  try {
    const placeholder = await lstat(scaffoldPlaceholder)
    if (!placeholder.isFile() || placeholder.isSymbolicLink() || placeholder.size !== 0) {
      fail('LIVE_WEB_TASK_PLACEHOLDER_INVALID')
    }
    await rm(scaffoldPlaceholder)
  } catch (error) {
    if (error instanceof Error && error.message === 'LIVE_WEB_TASK_PLACEHOLDER_INVALID') throw error
    if (error?.code !== 'ENOENT') throw error
  }
  await copyBlindContents(stagedRoot, sourceInput, destinationInput, deadline)
}


export async function prepareBlindTask(runRoot, stagedRoot, deadline) {
  assertSourceBudget(deadline)
  const { sourceRoot } = await sourceFiles(stagedRoot, deadline)
  const scope = await blindScopeEntries(sourceRoot, deadline)
  const workspaceRoot = path.join(runRoot, 'workspace')
  const { createTask } = await import(localPackageModuleUrl('workspace').href)
  const { taskId, taskRoot } = await createTask({
    workspaceRoot,
    date: new Date().toISOString().slice(0, 10).replaceAll('-', ''),
    slug: 'live-web',
    title: 'Live Web isolated analysis',
  })
  assertSourceBudget(deadline)
  await copyInputIntoTask(sourceRoot, taskRoot, deadline)
  // Chat/request files are original inputs too. Keep them inside the same
  // read-only task boundary exposed to the model, without replacing input data.
  const contextRoot = path.join(taskRoot, 'input', 'context')
  if (existsSync(contextRoot)) fail('LIVE_WEB_CONTEXT_COLLISION')
  await mkdir(contextRoot)
  for (const entry of scope) {
    if (entry === 'input') continue
    const origin = path.join(sourceRoot, entry)
    const destination = path.join(contextRoot, entry)
    if (!contained(sourceRoot, origin) || !contained(contextRoot, destination)) fail('LIVE_WEB_SOURCE_PATH_INVALID')
    await copyBlindEntry(sourceRoot, origin, destination, deadline)
  }
  assertSourceBudget(deadline)
  return { workspaceRoot, taskId, taskRoot }
}


export function sessionCleanupBlocked() {
  return { outcome: 'blocked', code: 'LIVE_WEB_SESSION_CLEANUP_BLOCKED' }
}


export function selectWebWorkflowSession(candidates) {
  if (!Array.isArray(candidates)) fail('LIVE_WEB_SESSION_EVIDENCE_MISSING')
  const active = candidates.filter(candidate => {
    const summary = objectValue(candidate)?.summary
    return Number.isSafeInteger(summary?.turns) && summary.turns > 0
      && Number.isSafeInteger(summary?.toolCalls) && summary.toolCalls > 0
  })
  if (active.length !== 1) fail('LIVE_WEB_SESSION_EVIDENCE_MISSING')
  return active[0]
}


async function cleanupWebSessions(before, sessionsRoot, taskRoot, startedAt, endedAt = Date.now()) {
  try {
    return await cleanupOwnedSessions(before, sessionsRoot, taskRoot, startedAt, endedAt)
  } catch {
    return sessionCleanupBlocked()
  }
}


export async function directoryHasMaterialEntries(directory) {
  try {
    return (await readdir(directory)).some(entry => entry !== '.gitkeep')
  } catch {
    return false
  }
}


function manifestsMatch(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}


async function runPlaywright(url, channel, task, options, runRoot, deadline, sessionsRoot, sessionStartedAt) {
  const timeoutMs = remainingLiveWebBudget(deadline)
  await requireCommand(pnpmCommand(), [
    'pnpm', 'exec', 'playwright', 'test', 'tests/live/web-real.spec.ts', '--config=playwright.config.ts',
  ], {
    cwd: PROJECT_ROOT,
    env: dshChildEnvironment({
      DA_RUN_LIVE_WEB: '1',
      DA_LIVE_WEB_URL: url,
      DA_LIVE_WEB_CHANNEL: channel,
      DA_LIVE_WEB_TASK_ID: task.taskId,
      DA_LIVE_WEB_TASK_ROOT: task.taskRoot,
      DA_LIVE_WEB_WORKSPACE_ROOT: task.workspaceRoot,
      DA_LIVE_WEB_MODEL: options.model,
      DA_LIVE_WEB_EVIDENCE_FILE: path.join(runRoot, 'ui-evidence.json'),
      DA_LIVE_WEB_DEADLINE: String(deadline),
      DA_LIVE_WEB_SESSIONS_ROOT: sessionsRoot,
      DA_LIVE_WEB_SESSION_STARTED_AT: String(sessionStartedAt),
      DA_LIVE_WEB_PLAYWRIGHT_TIMEOUT_MS: String(timeoutMs),
      DA_LIVE_WEB_MODE: options.surfaceSmoke ? 'surface-smoke' : 'real-workflow',
      DSH_TELEMETRY_DISABLED: '1',
    }),
    timeoutMs,
    deadline,
  }, 'LIVE_WEB_UI_E2E_FAILED')
}


async function readUiEvidence(filename) {
  try {
    const value = JSON.parse(await readFile(filename, 'utf8'))
    if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
    const ui = objectValue(value.ui)
    if (ui === undefined) fail('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
    return {
      workspaceSelected: ui.workspaceSelected === true,
      submitted: ui.submitted === true,
      approvals: Number.isSafeInteger(ui.approvals) ? ui.approvals : 0,
      planApprovalObserved: ui.planApprovalObserved === true,
      finalApprovalObserved: ui.finalApprovalObserved === true,
      finalAbsentBeforeApproval: ui.finalAbsentBeforeApproval === true,
      refreshed: ui.refreshed === true,
      skillsInjected: Array.isArray(ui.skillsInjected)
        ? ui.skillsInjected.filter(value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value))
        : [],
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED') throw error
    fail('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
  }
}


export function safeUiCheckpoint(value) {
  return typeof value === 'string' && /^[a-z]+(?:-[a-z]+)*$/u.test(value) ? value : undefined
}


async function readUiCheckpoint(filename) {
  try {
    const value = JSON.parse(await readFile(filename, 'utf8'))
    return safeUiCheckpoint(value?.checkpoint)
  } catch {
    return undefined
  }
}


export async function workflowEvidence(taskId, taskRoot) {
  const { EventStore, project } = await import(localPackageModuleUrl('workflow-core').href)
  const events = []
  for await (const event of new EventStore(taskRoot).read(taskId)) events.push(event)
  if (events.length === 0) fail('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
  const state = project(events)
  const plans = events
    .filter(event => event.type === 'plan.proposed' || event.type === 'plan.revised')
    .map(event => objectValue(event.payload)?.plan)
    .filter(plan => objectValue(plan) !== undefined)
  const plan = objectValue(plans.at(-1))
  const stages = Array.isArray(plan?.stages) ? plan.stages : []
  const completedOperations = stages.flatMap(stage => {
    const value = objectValue(stage)
    return typeof value?.id === 'string'
      && typeof value.operation === 'string'
      && objectValue(state.stages)?.[value.id]?.status === 'completed'
      ? [value.operation]
      : []
  })
  let artifactHashesVerified = state.artifacts.length > 0
  const artifactSha256 = []
  for (const artifact of state.artifacts) {
    const filename = path.resolve(taskRoot, artifact.path)
    if (!contained(taskRoot, filename) || !existsSync(filename)) {
      artifactHashesVerified = false
      continue
    }
    const actual = createHash('sha256').update(await readFile(filename)).digest('hex')
    if (actual !== artifact.sha256) artifactHashesVerified = false
    artifactSha256.push(actual)
  }
  const validationArtifact = state.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.validation+json')
  let validationPassed = false
  if (validationArtifact !== undefined) {
    try {
      const validation = JSON.parse(await readFile(path.resolve(taskRoot, validationArtifact.path), 'utf8'))
      validationPassed = validation?.status === 'pass' || validation?.status === 'passed'
    } catch {}
  }
  const finalArtifacts = state.artifacts.filter(artifact => artifact.path.startsWith('output/final/'))
  return {
    planApproved: state.approvals[`plan:${state.planVersion}`]?.decision === 'approved',
    planVersion: state.planVersion,
    completedOperations: [...new Set(completedOperations)].sort(),
    validationPassed,
    finalPublished: finalArtifacts.length > 0,
    artifactHashesVerified,
    artifactSha256: [...new Set(artifactSha256)].sort(),
    eventTypes: [...new Set(events.map(event => event.type))].sort(),
  }
}


function safeWebSessionEvidence(summary) {
  return {
    eventTypes: Array.isArray(summary.eventTypes) ? summary.eventTypes : [],
    toolCalls: Number.isSafeInteger(summary.toolCalls) ? summary.toolCalls : 0,
    toolResults: Number.isSafeInteger(summary.toolResults) ? summary.toolResults : 0,
    approvalsAsked: Number.isSafeInteger(summary.approvalsAsked) ? summary.approvalsAsked : 0,
    approvalsDecided: Number.isSafeInteger(summary.approvalsDecided) ? summary.approvalsDecided : 0,
    turns: Number.isSafeInteger(summary.turns) ? summary.turns : 0,
    toolNames: Array.isArray(summary.toolNames) ? summary.toolNames : [],
    models: Array.isArray(summary.models) ? summary.models : [],
    exactModelEvidence: summary.exactModelEvidence === true,
    allToolResultsPaired: summary.allToolResultsPaired === true,
    tokenUsage: objectValue(summary.tokenUsage) ?? {},
  }
}


async function writeSafeReport(runRoot, report) {
  await writeFile(path.join(runRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
}


async function removeRunData(runRoot) {
  for (const entry of ['artifacts', 'blind-source', 'workspace']) {
    const target = path.join(runRoot, entry)
    if (contained(runRoot, target)) await rm(target, { recursive: true, force: true })
  }
  for (const entry of ['source-manifest-before.json', 'ui-evidence.json', 'pnpm-userconfig.cjs']) {
    const target = path.join(runRoot, entry)
    if (contained(runRoot, target)) await rm(target, { force: true })
  }
}


async function main() {
  const options = assertLiveWebGate(parseLiveWebOptions(process.argv.slice(2)))
  const startedAt = Date.now()
  const deadline = createLiveWebDeadline(startedAt, options.timeoutMs)
  const dshHome = path.resolve(process.env.DSH_HOME)
  const runRoot = path.join(PROJECT_ROOT, 'try', 'live-real-project', safeRunId())
  const channel = options.browser === 'playwright' ? browserChannel() : undefined
  let phase = 'source-inspection'
  let profileDir
  let web
  let sourceBefore
  let doctorModel
  let task
  let sessionsBefore = new Set()
  let sessionStartedAt = startedAt
  let sessionSnapshotTaken = false
  const finalize = createWebRunFinalizer({
    stopRuntime: async () => { if (web !== undefined) await stopOwnedProcess(web.child) },
    cleanupSessions: () => sessionSnapshotTaken && task !== undefined
      ? cleanupWebSessions(sessionsBefore, path.join(dshHome, 'sessions'), task.workspaceRoot, sessionStartedAt)
      : Promise.resolve({ outcome: 'not-required', artifacts: 0 }),
    removeData: () => removeRunData(runRoot),
    removeProfile: () => cleanupOwnedLiveWebResources(undefined, profileDir),
  })
  try {
    await mkdir(path.dirname(runRoot), { recursive: true })
    await mkdir(runRoot, { recursive: false })
    if (options.surfaceSmoke) {
      phase = 'surface-workspace-prepare'
      const workspaceRoot = path.join(runRoot, 'workspace')
      await mkdir(workspaceRoot, { recursive: true })
      task = { workspaceRoot, taskId: 'surface-smoke', taskRoot: workspaceRoot }
    } else {
      if (options.archivedProject === undefined) fail('LIVE_WEB_ARCHIVED_PROJECT_REQUIRED')
      const inspection = await inspectArchivedProject(options.archivedProject, deadline)
      sourceBefore = inspection.manifest
      await writeFile(path.join(runRoot, 'source-manifest-before.json'), `${JSON.stringify(sourceBefore, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
      phase = 'blind-copy'
      const blindSource = path.join(runRoot, 'blind-source')
      await copyBlindScope(options.archivedProject, blindSource, inspection.scope, deadline)
      if (!manifestsMatch(sourceBefore, await sourceManifest(options.archivedProject, deadline))) fail('LIVE_WEB_SOURCE_MUTATED')
      phase = 'task-prepare'
      task = await prepareBlindTask(runRoot, blindSource, deadline)
    }
    phase = 'tarball-build'
    const artifacts = await buildTarballs(runRoot, deadline)
    phase = 'profile-install'
    profileDir = await installProfile(dshHome, artifacts, runRoot, deadline)
    phase = 'profile-composition-preflight'
    await runProfileCompositionPreflight(profileDir, dshHome, deadline)
    if (!options.surfaceSmoke) {
      phase = 'doctor-live-model'
      doctorModel = await verifyDoctorLiveModel(options.model, dshHome, deadline)
    }
    phase = 'session-snapshot'
    sessionStartedAt = Date.now()
    sessionsBefore = await snapshotSessionPaths(path.join(dshHome, 'sessions'))
    sessionSnapshotTaken = true
    phase = 'web-start'
    web = await startOfficialWeb(profileDir, dshChildEnvironment({
      ...liveWebRuntimeOverrides(),
      DSH_HOME: dshHome,
      DSH_TELEMETRY_DISABLED: '1',
      DA_WORKSPACE_ROOT: task.workspaceRoot,
      DA_PROJECT_ROOT: PROJECT_ROOT,
      DA_PYTHON: path.join(PROJECT_ROOT, '.venv', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python'),
      DA_LIVE_MAX_MODEL_CALLS: String(options.maxModelCalls),
      DA_LIVE_MAX_TOKENS: String(options.maxTokens),
    }), deadline)
    phase = 'web-health'
    await requireWebHealth(web.url, deadline)
    phase = 'ui-e2e'
    if (options.browser === 'codex') {
      const { runCodexBrowser } = await import('./live-web-codex.mjs')
      await runCodexBrowser({ url: web.url, task, options, runRoot, deadline,
        sessionsRoot: path.join(dshHome, 'sessions'), sessionStartedAt })
    } else {
      await runPlaywright(
        web.url, channel, task, options, runRoot, deadline, path.join(dshHome, 'sessions'), sessionStartedAt,
      )
    }
    if (!options.surfaceSmoke) {
      phase = 'source-postcheck'
      if (options.archivedProject === undefined || sourceBefore === undefined || !manifestsMatch(sourceBefore, await sourceManifest(options.archivedProject, deadline))) {
        fail('LIVE_WEB_SOURCE_MUTATED')
      }
      phase = 'workflow-evidence'
      const ownedSessions = await readOwnedSessions(
        sessionsBefore,
        path.join(dshHome, 'sessions'),
        task.workspaceRoot,
        sessionStartedAt,
        Date.now(),
      ).catch(() => fail('LIVE_WEB_SESSION_EVIDENCE_MISSING'))
      const session = selectWebWorkflowSession(ownedSessions)
      const evidence = {
        ui: await readUiEvidence(path.join(runRoot, 'ui-evidence.json')),
        session: safeWebSessionEvidence(session.summary),
        workflow: await workflowEvidence(task.taskId, task.taskRoot),
        sourceUnchanged: true,
      }
      assertRealWorkflowEvidence(evidence, doctorModel)
      const cleanup = await finalize()
      assertWebRunCleanup(cleanup)
      if (cleanup.sessionCleanup.outcome !== 'removed') fail('LIVE_WEB_SESSION_CLEANUP_BLOCKED')
      const report = {
        schemaVersion: '1.0', outcome: 'passed', profile: PROFILE_NAME,
        model: `deepseek-official/${doctorModel}`, limits: safeWebRunLimits(options),
        durationMs: Date.now() - startedAt, ...evidence,
        ...cleanup,
      }
      await writeSafeReport(runRoot, report)
      process.stdout.write(`${JSON.stringify(report)}\n`)
      return
    }
    const surfaceSessions = await readOwnedSessions(
      sessionsBefore, path.join(dshHome, 'sessions'), task.workspaceRoot, sessionStartedAt, Date.now(),
    ).catch(() => fail('LIVE_WEB_SESSION_EVIDENCE_MISSING'))
    if (surfaceSessions.length < 1) fail('LIVE_WEB_SESSION_EVIDENCE_MISSING')
    const cleanup = await finalize()
    assertWebRunCleanup(cleanup)
    if (cleanup.sessionCleanup.outcome !== 'removed' || cleanup.sessionCleanup.artifacts < 1) fail('LIVE_WEB_SESSION_CLEANUP_BLOCKED')
    await rm(runRoot, { recursive: true, force: true })
    process.stdout.write('LIVE_WEB_SURFACE_SMOKE_PASSED\n')
  } catch (error) {
    if (existsSync(runRoot)) {
      const uiCheckpoint = await readUiCheckpoint(path.join(runRoot, 'ui-evidence.json'))
      const sessionOwnership = sessionSnapshotTaken && task !== undefined
        ? await classifyNewSessionOwnership(
          sessionsBefore, path.join(dshHome, 'sessions'), task.workspaceRoot, runRoot, sessionStartedAt,
        ).catch(() => undefined)
        : undefined
      const failureSessions = sessionSnapshotTaken && task !== undefined
        ? await readOwnedSessions(
          sessionsBefore, path.join(dshHome, 'sessions'), task.workspaceRoot, sessionStartedAt, Date.now(),
        ).then(sessions => sessions.map(session => safeWebSessionEvidence(session.summary))).catch(() => undefined)
        : undefined
      const cleanup = await finalize()
      await writeSafeReport(runRoot, {
        schemaVersion: '1.0',
        outcome: 'failed',
        model: options.model,
        limits: safeWebRunLimits(options),
        durationMs: Date.now() - startedAt,
        phase,
        failureCode: stableLiveWebFailureCode(error),
        ...(uiCheckpoint === undefined ? {} : { uiCheckpoint }),
        ...(sessionOwnership === undefined ? {} : { sessionOwnership }),
        ...(failureSessions === undefined ? {} : { failureSessions }),
        ...cleanup,
      }).catch(() => {})
    }
    throw error
  } finally {
    await finalize()
  }
}


if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(error => { process.stderr.write(`${stableLiveWebFailureCode(error)}\n`); process.exitCode = 2 })
}
