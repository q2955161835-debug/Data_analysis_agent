import { mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { compatibilityChannelRoot, installRegistryChannel, installUpstreamChannel } from './compat-install.mjs'
import { resolveHarnessVersions } from './resolve-harness-versions.mjs'


const CONTRACT_FILES = [
  'tests/compat/adapter-contract.spec.ts',
  'tests/compat/profile-boot.spec.ts',
  'tests/compat/worker-tool.spec.ts',
]


function pnpmCommand() {
  return process.platform === 'win32' ? 'corepack.cmd' : 'corepack'
}


function standardCapabilities(version) {
  return {
    version,
    profileBundles: true,
    toolsPreExecute: true,
    toolsResult: true,
    sessionEvents: true,
    sessionFork: true,
    approvals: true,
    skills: true,
    monotonicToolGuard: true,
    sandbox: true,
    structuredWorkflow: true,
  }
}


function command(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: 'utf8', timeout: 180_000, shell: process.platform === 'win32',
  })
  return { command: [command, ...args].join(' '), exitCode: result.status ?? 1 }
}


function offlineEnvironment(compatibilityRoot) {
  const env = { ...process.env, DA_HARNESS_COMPAT_ROOT: compatibilityRoot }
  delete env.DEEPSEEK_API_KEY
  return env
}


function failureCategory(result) {
  return result.commands.some(item => item.exitCode !== 0) ? 'upstream-regression' : undefined
}


function recorded(commandResult) {
  return { command: commandResult.command, exitCode: commandResult.exitCode }
}


function writeResult(result, projectRoot) {
  const reportPath = path.join(compatibilityChannelRoot(result.target.channel, projectRoot), 'result.json')
  result.reportPath = reportPath
  writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  return reportPath
}


function renderMatrix(summary) {
  const rows = summary.results.map(result => [
    result.target.channel,
    result.target.version,
    result.target.commit ?? '—',
    result.status,
    result.failureCategory ?? '—',
    result.reportPath.replaceAll('\\', '/'),
  ])
  return [
    '# DeepSeek Harness 兼容矩阵',
    '',
    '本矩阵仅运行离线 Adapter、Profile 启动与 Worker Tool 契约；不会读取凭据或发起模型请求。',
    '',
    `- 解析时间：${summary.resolvedAt}`,
    `- Node：${process.version}`,
    `- pnpm：${summary.pnpmVersion}`,
    `- Python：${summary.pythonVersion}`,
    `- 官方版本选择：三种 Harness surface 当前没有稳定 semver；按共同的官方已发布 RC 版本选择当前 ${summary.versions[0]} 与前两版 ${summary.versions[1]}、${summary.versions[2]}。`,
    '',
    '| 通道 | 精确版本 | Git commit | 状态 | 失败分类 | 机器报告 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(row => `| ${row.join(' | ')} |`),
    '',
    '状态：`passed` 表示本项目离线契约通过；`failed` 表示阻塞通道失败；`unsupported` 表示上游预检无法在当前受支持安装路径执行；`blocked` 表示解析或网络前置条件不可用。失败分类为 `project-regression`、`upstream-regression` 或 `unsupported-change`。',
    '',
  ].join('\n')
}


function runtimeVersion(commandName, args) {
  const result = spawnSync(commandName, args, { encoding: 'utf8', timeout: 30_000, shell: process.platform === 'win32' })
  return result.status === 0 ? `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() : 'unavailable'
}


async function runRegistryTarget(target, projectRoot) {
  const installation = installRegistryChannel({ channel: target.channel, version: target.version, projectRoot })
  const commands = [recorded(installation.command)]
  const test = installation.command.exitCode === 0
    ? command(pnpmCommand(), ['pnpm', 'vitest', 'run', ...CONTRACT_FILES], projectRoot, offlineEnvironment(installation.installRoot))
    : undefined
  if (test !== undefined) commands.push(test)
  const status = commands.every(item => item.exitCode === 0) ? 'passed' : 'failed'
  const result = {
    target,
    status,
    capabilities: standardCapabilities(target.version),
    commands,
    reportPath: '',
    ...(status === 'failed' ? { failureCategory: failureCategory({ commands }) ?? 'project-regression' } : {}),
  }
  result.reportPath = writeResult(result, projectRoot)
  return result
}


async function runUpstreamTarget(target, projectRoot) {
  if (target.commit === undefined) {
    const result = {
      target,
      status: 'blocked',
      capabilities: standardCapabilities('unknown'),
      commands: [],
      reportPath: '',
      failureCategory: 'upstream-regression',
    }
    result.reportPath = writeResult(result, projectRoot)
    return result
  }
  const installation = installUpstreamChannel({ commit: target.commit, projectRoot })
  const commands = installation.commands.map(recorded)
  const installPassed = commands.every(item => item.exitCode === 0)
  const test = installPassed
    ? command(pnpmCommand(), ['pnpm', 'vitest', 'run', ...CONTRACT_FILES], projectRoot, offlineEnvironment(installation.sourceRoot))
    : undefined
  if (test !== undefined) commands.push(test)
  const passed = commands.every(item => item.exitCode === 0)
  const result = {
    target,
    status: passed ? 'passed' : 'unsupported',
    capabilities: standardCapabilities(target.version),
    commands,
    reportPath: '',
    ...(passed ? {} : { failureCategory: 'unsupported-change' }),
  }
  result.reportPath = writeResult(result, projectRoot)
  return result
}


export async function runCompatibilityMatrix({ projectRoot = process.cwd(), channels } = {}) {
  const selected = channels === undefined ? undefined : new Set(channels)
  const resolution = await resolveHarnessVersions()
  const targets = selected === undefined ? resolution.targets : resolution.targets.filter(target => selected.has(target.channel))
  if (targets.length === 0) throw new Error('COMPAT_CHANNEL_SELECTION_EMPTY')
  const results = []
  for (const target of targets) {
    results.push(target.source === 'registry'
      ? await runRegistryTarget(target, projectRoot)
      : await runUpstreamTarget(target, projectRoot))
  }
  const pnpmVersion = runtimeVersion(pnpmCommand(), ['pnpm', '--version'])
  const pythonVersion = runtimeVersion(process.platform === 'win32' ? 'python' : 'python3', ['--version'])
  const summary = { ...resolution, results, pnpmVersion, pythonVersion }
  const documentPath = path.join(projectRoot, 'doc', '兼容性', 'DeepSeek-Harness兼容矩阵.md')
  mkdirSync(path.dirname(documentPath), { recursive: true })
  writeFileSync(documentPath, renderMatrix(summary), 'utf8')
  return summary
}


function parseArgs(argv) {
  const channels = []
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--channel' || argv[index + 1] === undefined) throw new Error('COMPAT_ARGUMENT_INVALID')
    channels.push(argv[index + 1])
    index += 1
  }
  return channels.length === 0 ? undefined : channels
}


async function main() {
  const summary = await runCompatibilityMatrix({ channels: parseArgs(process.argv.slice(2)) })
  process.stdout.write(`${JSON.stringify({ resolvedAt: summary.resolvedAt, results: summary.results.map(result => ({ target: result.target, status: result.status, reportPath: result.reportPath })) })}\n`)
  const blocking = summary.results.some(result => result.target.channel !== 'upstream-preflight' && result.status !== 'passed')
  process.exitCode = blocking ? 1 : 0
}


if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : 'COMPAT_MATRIX_FAILED'}\n`)
    process.exitCode = 1
  })
}
