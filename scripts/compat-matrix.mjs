import { mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { compatibilityChildEnvironment } from './compat-environment.mjs'
import { ADAPTER_HARNESS_DEPENDENCIES, compatibilityChannelRoot, ensureCompatibilityChannel, installRegistryChannel, installUpstreamChannel } from './compat-install.mjs'
import { HARNESS_SURFACES, readUpstreamCommit, resolveHarnessVersions } from './resolve-harness-versions.mjs'

const REGISTRY_CHANNELS = ['resolved', 'previous-1', 'previous-2']
function pnpmCommand() { return process.platform === 'win32' ? 'corepack.cmd' : 'corepack' }
function command(commandName, args, cwd) {
  const result = spawnSync(commandName, args, { cwd, env: compatibilityChildEnvironment(), encoding: 'utf8', timeout: 180_000, shell: process.platform === 'win32' })
  return { command: [commandName, ...args].join(' '), exitCode: result.status ?? 1, stdout: `${result.stdout ?? ''}`.trim(), stderr: `${result.stderr ?? ''}`.trim() }
}
export function recordedCommand(value, projectRoot) {
  const root = path.resolve(projectRoot).replaceAll('\\', '/')
  const command = value.command.replaceAll('\\', '/').replaceAll(root, '').replaceAll('=/', '=').replaceAll(' /try/', ' try/')
  return { command, exitCode: value.exitCode }
}
function runtimeVersion(commandName, args) { const result = command(commandName, args, process.cwd()); return result.exitCode === 0 ? `${result.stdout}${result.stderr}`.trim() : 'unavailable' }
function runtimeInfo() { return { node: process.version, pnpm: runtimeVersion(pnpmCommand(), ['pnpm', '--version']), python: runtimeVersion(process.platform === 'win32' ? 'python' : 'python3', ['--version']) } }
function relative(projectRoot, filename) { return path.relative(projectRoot, filename).replaceAll('\\', '/') }
function isNetworkFailure(commands) { return commands.some(item => /(?:ENOTFOUND|ETIMEDOUT|ECONNRESET|network|socket hang up)/iu.test(item.stderr)) }
function record(value) { return typeof value === 'object' && value !== null && !Array.isArray(value) }
const CHECK_KEYS = ['adapterBridge', 'credentialProbe', 'profileOfflineBoot', 'workerTool']
const CAPABILITY_KEYS = ['version', 'profileBundles', 'toolsPreExecute', 'toolsResult', 'sessionEvents', 'sessionFork', 'approvals', 'skills', 'monotonicToolGuard', 'sandbox', 'structuredWorkflow']
const RESOLUTION_CODES = new Set(['ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'])

export function safeResolutionFailure(error) {
  let current = error
  while (typeof current === 'object' && current !== null) {
    const code = current.code
    if (typeof code === 'string' && RESOLUTION_CODES.has(code)) return { reasonCode: `network-${code.toLowerCase()}` }
    if (typeof current.status === 'number' && current.status >= 400 && current.status <= 599) return { reasonCode: 'registry-http-error', httpStatus: current.status }
    current = current.cause
  }
  return { reasonCode: 'registry-resolution-unavailable' }
}

export async function retryRegistryResolution(resolve, attempts = 3) {
  let failure
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await resolve() } catch (error) {
      failure = error
      if (!safeResolutionFailure(error).reasonCode.startsWith('network-')) throw error
    }
  }
  throw failure
}

export function validateProbeObservation(observed, targetVersion) {
  if (!record(observed) || !record(observed.capabilities) || !record(observed.checks) || !record(observed.surfaceVersions) || !record(observed.adapterDependencyVersions) || !record(observed.modulePaths)) return { ok: false, failureCategory: 'project-probe-output-invalid' }
  if (!Object.hasOwn(observed.capabilities, 'version') || typeof observed.capabilities.version !== 'string' || CAPABILITY_KEYS.some(key => key !== 'version' && (!Object.hasOwn(observed.capabilities, key) || typeof observed.capabilities[key] !== 'boolean')) || CHECK_KEYS.some(key => !Object.hasOwn(observed.checks, key) || typeof observed.checks[key] !== 'boolean')) return { ok: false, failureCategory: 'project-probe-output-invalid' }
  if (CHECK_KEYS.some(key => observed.checks[key] !== true)) return { ok: false, failureCategory: 'project-contract-failed' }
  const actualSurfaceKeys = Object.keys(observed.surfaceVersions).sort()
  const expectedSurfaceKeys = [...HARNESS_SURFACES].sort()
  if (actualSurfaceKeys.length !== expectedSurfaceKeys.length || actualSurfaceKeys.some((key, index) => key !== expectedSurfaceKeys[index]) || HARNESS_SURFACES.some(key => !Object.hasOwn(observed.surfaceVersions, key) || observed.surfaceVersions[key] !== targetVersion)) return { ok: false, failureCategory: 'target-version-mismatch' }
  const actualAdapterKeys = Object.keys(observed.adapterDependencyVersions).sort()
  const expectedAdapterKeys = [...ADAPTER_HARNESS_DEPENDENCIES].sort()
  if (actualAdapterKeys.length !== expectedAdapterKeys.length || actualAdapterKeys.some((key, index) => key !== expectedAdapterKeys[index]) || ADAPTER_HARNESS_DEPENDENCIES.some(key => !Object.hasOwn(observed.adapterDependencyVersions, key) || observed.adapterDependencyVersions[key] !== targetVersion)) return { ok: false, failureCategory: 'target-version-mismatch' }
  return { ok: true }
}

function writeResult(result, projectRoot) {
  const channelRoot = ensureCompatibilityChannel(result.target.channel, projectRoot)
  const reportPath = path.join(channelRoot, 'result.json')
  result.reportPath = relative(projectRoot, reportPath)
  writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  return result
}
function resultBase(target, resolvedAt, runtime) { return { schemaVersion: '1.1', resolvedAt, runtime, target, status: 'blocked', capabilities: {}, commands: [], reportPath: '' } }

function renderMatrix(summary) {
  const rows = summary.results.map(result => [result.target.channel, result.target.version, result.target.commit ?? '—', result.status, result.failureCategory ?? '—', result.reportPath])
  const versionDescription = summary.versions.length > 0
    ? `共同 ${summary.track} 版本：${summary.versions.join('、')}。`
    : 'registry 解析失败，所有阻塞通道已写入 blocked 报告。'
  return [
    '# DeepSeek Harness 兼容矩阵', '', '本矩阵在每个通道中安装本项目的打包产物与精确 Harness 版本，再从通道 runtime 导入 Adapter、Profile 与 Tools；不会读取凭据或发起模型请求。', '',
    `- 解析时间：${summary.resolvedAt}`, `- Node：${summary.runtime.node}`, `- pnpm：${summary.runtime.pnpm}`, `- Python：${summary.runtime.python}`, `- 版本策略：${versionDescription}`, '',
    '| 通道 | 精确版本 | Git commit | 状态 | 失败分类 | 机器报告 |', '| --- | --- | --- | --- | --- | --- |', ...rows.map(row => `| ${row.join(' | ')} |`), '',
    '`pnpm test:compat` 会受控更新此文档与 Git 忽略的 `try/compat/<channel>/result.json`；只有此文档是预期的可提交结果。`passed` 表示隔离 runtime probe 成功，`unsupported` 仅用于未建立同等隔离 runtime 的上游预检，`blocked` 表示解析或网络前置条件不可用。', '',
  ].join('\n')
}

async function runRegistryTarget(target, projectRoot, resolvedAt, runtime) {
  const installation = installRegistryChannel({ channel: target.channel, version: target.version, projectRoot })
  const commands = installation.commands.map(item => recordedCommand(item, projectRoot))
  const installationFailed = installation.commands.some(item => item.exitCode !== 0)
  if (installationFailed) {
    const result = { ...resultBase(target, resolvedAt, runtime), status: isNetworkFailure(installation.commands) ? 'blocked' : 'failed', commands, failureCategory: isNetworkFailure(installation.commands) ? 'registry-network-blocked' : 'target-install-incompatible' }
    return writeResult(result, projectRoot)
  }
  const probe = command(process.execPath, ['probe.mjs'], installation.runtimeRoot)
  commands.push(recordedCommand(probe, projectRoot))
  if (probe.exitCode !== 0) return writeResult({ ...resultBase(target, resolvedAt, runtime), status: 'failed', commands, failureCategory: 'project-contract-failed' }, projectRoot)
  let observed
  try { observed = JSON.parse(probe.stdout) } catch { return writeResult({ ...resultBase(target, resolvedAt, runtime), status: 'failed', commands, failureCategory: 'project-probe-output-invalid' }, projectRoot) }
  const validation = validateProbeObservation(observed, target.version)
  if (!validation.ok) {
    return writeResult({ ...resultBase(target, resolvedAt, runtime), status: 'failed', capabilities: record(observed.capabilities) ? observed.capabilities : {}, commands, failureCategory: validation.failureCategory, probe: { checks: observed.checks, modulePaths: observed.modulePaths, surfaceVersions: observed.surfaceVersions, adapterDependencyVersions: observed.adapterDependencyVersions } }, projectRoot)
  }
  const result = { ...resultBase(target, resolvedAt, runtime), status: 'passed', capabilities: observed.capabilities, commands, probe: { checks: observed.checks, modulePaths: observed.modulePaths, surfaceVersions: observed.surfaceVersions, adapterDependencyVersions: observed.adapterDependencyVersions, unverifiedCapabilities: observed.unverifiedCapabilities } }
  return writeResult(result, projectRoot)
}

async function runUpstreamTarget(target, projectRoot, resolvedAt, runtime) {
  if (target.commit === undefined) return writeResult({ ...resultBase(target, resolvedAt, runtime), status: 'blocked', failureCategory: 'upstream-resolution-blocked' }, projectRoot)
  const installation = installUpstreamChannel({ commit: target.commit, projectRoot })
  const commands = installation.commands.map(item => recordedCommand(item, projectRoot))
  const failureCategory = isNetworkFailure(installation.commands) ? 'upstream-network-blocked' : 'unsupported-change'
  return writeResult({ ...resultBase(target, resolvedAt, runtime), status: installation.commands.every(item => item.exitCode === 0) ? 'unsupported' : 'blocked', commands, failureCategory }, projectRoot)
}

function blockedTargets(channels) {
  const selected = channels ?? [...REGISTRY_CHANNELS, 'upstream-preflight']
  return selected.map(channel => ({ channel, version: channel === 'upstream-preflight' ? 'HEAD' : 'unknown', source: channel === 'upstream-preflight' ? 'github' : 'registry' }))
}

export async function runCompatibilityMatrix({ projectRoot = process.cwd(), channels } = {}) {
  const runtime = runtimeInfo(); let resolution
  try {
    if (channels?.length === 1 && channels[0] === 'upstream-preflight') {
      const resolvedAt = new Date().toISOString()
      let commit
      try { commit = readUpstreamCommit() } catch {}
      resolution = { resolvedAt, versions: [], targets: [{ channel: 'upstream-preflight', version: 'HEAD', source: 'github', ...(commit === undefined ? {} : { commit }) }] }
    } else resolution = await retryRegistryResolution(() => resolveHarnessVersions())
  }
  catch (error) {
    const resolvedAt = new Date().toISOString(); const resolverFailure = safeResolutionFailure(error); const results = blockedTargets(channels).map(target => writeResult({ ...resultBase(target, resolvedAt, runtime), failureCategory: target.source === 'github' ? 'upstream-resolution-blocked' : 'registry-resolution-blocked', ...(target.source === 'registry' ? { resolverFailure } : {}) }, projectRoot))
    const summary = { resolvedAt, runtime, versions: [], track: 'unknown', results }; const documentPath = path.join(projectRoot, 'doc', '兼容性', 'DeepSeek-Harness兼容矩阵.md'); mkdirSync(path.dirname(documentPath), { recursive: true }); writeFileSync(documentPath, renderMatrix(summary), 'utf8'); return summary
  }
  const selected = channels === undefined ? undefined : new Set(channels)
  const targets = selected === undefined ? resolution.targets : resolution.targets.filter(target => selected.has(target.channel))
  if (targets.length === 0) throw new Error('COMPAT_CHANNEL_SELECTION_EMPTY')
  const results = []
  for (const target of targets) results.push(target.source === 'registry' ? await runRegistryTarget(target, projectRoot, resolution.resolvedAt, runtime) : await runUpstreamTarget(target, projectRoot, resolution.resolvedAt, runtime))
  const summary = { ...resolution, runtime, track: resolution.versions.some(version => !version.includes('-')) ? 'stable' : 'RC', results }
  const documentPath = path.join(projectRoot, 'doc', '兼容性', 'DeepSeek-Harness兼容矩阵.md'); mkdirSync(path.dirname(documentPath), { recursive: true }); writeFileSync(documentPath, renderMatrix(summary), 'utf8'); return summary
}
function parseArgs(argv) { const channels = []; for (let index = 0; index < argv.length; index += 1) { if (argv[index] !== '--channel' || argv[index + 1] === undefined) throw new Error('COMPAT_ARGUMENT_INVALID'); channels.push(argv[index + 1]); index += 1 } return channels.length === 0 ? undefined : channels }
async function main() { const summary = await runCompatibilityMatrix({ channels: parseArgs(process.argv.slice(2)) }); process.stdout.write(`${JSON.stringify({ resolvedAt: summary.resolvedAt, results: summary.results.map(result => ({ target: result.target, status: result.status, reportPath: result.reportPath })) })}\n`); process.exitCode = summary.results.some(result => result.target.channel !== 'upstream-preflight' && result.status !== 'passed') ? 1 : 0 }
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : 'COMPAT_MATRIX_FAILED'}\n`); process.exitCode = 1 })
