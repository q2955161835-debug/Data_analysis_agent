import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { compatibilityChildEnvironment } from './compat-environment.mjs'
import { HARNESS_SURFACES } from './resolve-harness-versions.mjs'

const CHANNELS = new Set(['resolved', 'previous-1', 'previous-2', 'upstream-preflight'])
const PROJECT_PACKAGES = [
  ['@data-analysis-agent/contracts', 'packages/contracts'], ['@data-analysis-agent/workspace', 'packages/workspace'],
  ['@data-analysis-agent/harness-adapter', 'packages/harness-adapter'], ['@data-analysis-agent/workflow-core', 'packages/workflow-core'],
  ['@data-analysis-agent/policies', 'packages/policies'], ['@data-analysis-agent/skills-runtime', 'packages/skills-runtime'],
  ['@data-analysis-agent/tools', 'packages/tools'], ['@data-analysis-agent/profile', 'packages/profile-data-analysis'],
]
export const ADAPTER_HARNESS_DEPENDENCIES = [
  '@deepseek-ai/dsh-anonymous-user-id',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-invariants',
  '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-timeout',
]

function contained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}
function normalized(value) { const resolved = path.resolve(value).replaceAll('/', path.sep); return process.platform === 'win32' ? resolved.toLowerCase() : resolved }
export function assertRealContained(root, candidate) {
  const realRoot = realpathSync(root); const realCandidate = realpathSync(candidate)
  if (!contained(realRoot, realCandidate)) throw new Error('COMPAT_REALPATH_ESCAPE')
  return realCandidate
}
function assertNoReparseAncestors(projectRoot, root) {
  for (const ancestor of [path.resolve(projectRoot), path.resolve(projectRoot, 'try'), root]) {
    if (!existsSync(ancestor)) continue
    if (lstatSync(ancestor).isSymbolicLink() || normalized(realpathSync(ancestor)) !== normalized(ancestor)) throw new Error('COMPAT_REPARSE_ANCESTOR_FORBIDDEN')
  }
}
export function compatibilityRoot(projectRoot = process.cwd()) { return path.resolve(projectRoot, 'try', 'compat') }
export function compatibilityChannelRoot(channel, projectRoot = process.cwd()) {
  if (!CHANNELS.has(channel)) throw new Error('COMPAT_CHANNEL_INVALID')
  const root = compatibilityRoot(projectRoot); const target = path.resolve(root, channel)
  if (!contained(root, target)) throw new Error('COMPAT_PATH_ESCAPE')
  return target
}
export function ensureCompatibilityChannel(channel, projectRoot = process.cwd()) {
  const root = compatibilityRoot(projectRoot); mkdirSync(root, { recursive: true }); assertNoReparseAncestors(projectRoot, root)
  const target = compatibilityChannelRoot(channel, projectRoot)
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) throw new Error('COMPAT_CHANNEL_SYMLINK_FORBIDDEN')
  mkdirSync(target, { recursive: true }); return assertRealContained(root, target)
}
function safeChild(root, name) { const target = path.resolve(root, name); if (!contained(root, target)) throw new Error('COMPAT_PATH_ESCAPE'); return target }
function recreateChild(root, name) {
  const target = safeChild(root, name)
  if (existsSync(target)) { if (lstatSync(target).isSymbolicLink()) throw new Error('COMPAT_CHILD_SYMLINK_FORBIDDEN'); assertRealContained(root, target); rmSync(target, { recursive: true, force: true }) }
  mkdirSync(target, { recursive: true }); return assertRealContained(root, target)
}
function pnpmCommand() { return process.platform === 'win32' ? 'corepack.cmd' : 'corepack' }
function commandResult(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env: compatibilityChildEnvironment(process.env), encoding: 'utf8', timeout: 180_000, shell: process.platform === 'win32' })
  return { command: [command, ...args].join(' '), exitCode: result.status ?? 1, stdout: `${result.stdout ?? ''}`.trim(), stderr: `${result.stderr ?? ''}`.trim() }
}
function workspaceArtifacts(projectRoot, installRoot) {
  const artifactsRoot = recreateChild(installRoot, 'artifacts')
  const userconfig = path.join(installRoot, 'pnpm-userconfig.cjs')
  writeFileSync(userconfig, 'registry=https://registry.npmjs.org/\n', 'utf8')
  const pnpmConfig = [`--config.userconfig=${userconfig}`]
  const build = commandResult(pnpmCommand(), ['pnpm', ...pnpmConfig, 'build'], projectRoot)
  if (build.exitCode !== 0) return { artifactsRoot, commands: [build], artifacts: [] }
  const filters = PROJECT_PACKAGES.flatMap(([name]) => ['--filter', name])
  const pack = commandResult(pnpmCommand(), ['pnpm', ...pnpmConfig, ...filters, 'pack', '--pack-destination', artifactsRoot], projectRoot)
  const artifacts = PROJECT_PACKAGES.map(([name, directory]) => {
    const manifest = JSON.parse(readFileSync(path.join(projectRoot, directory, 'package.json'), 'utf8'))
    return [name, path.join(artifactsRoot, `${name.slice(1).replaceAll('/', '-')}-${manifest.version}.tgz`)]
  })
  return { artifactsRoot, commands: [build, pack], artifacts }
}
export function runtimeManifest(version, artifacts, projectRoot, artifactsRoot) {
  const rootManifest = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8')); const cordisVersion = rootManifest.devDependencies?.['@deepseek-ai/cordis']
  if (typeof cordisVersion !== 'string') throw new Error('COMPAT_CORDIS_VERSION_MISSING')
  const runtimeRoot = path.join(artifactsRoot, '..', 'runtime')
  const projectDependencies = Object.fromEntries(artifacts.map(([name, artifact]) => [name, `file:${path.relative(runtimeRoot, artifact).replaceAll('\\', '/')}`]))
  return { name: 'data-analysis-harness-compat-runtime', private: true, type: 'module', packageManager: 'pnpm@10.23.0', pnpm: { overrides: projectDependencies }, dependencies: {
    ...projectDependencies,
    ...Object.fromEntries([...HARNESS_SURFACES, ...ADAPTER_HARNESS_DEPENDENCIES].map(packageName => [packageName, version])), '@deepseek-ai/cordis': cordisVersion,
  } }
}
export function prepareRegistryInstall({ channel, version, projectRoot = process.cwd() }) {
  const installRoot = ensureCompatibilityChannel(channel, projectRoot); const packaged = workspaceArtifacts(projectRoot, installRoot); const runtimeRoot = recreateChild(installRoot, 'runtime')
  if (packaged.commands.some(item => item.exitCode !== 0)) return { installRoot, runtimeRoot, commands: packaged.commands }
  writeFileSync(path.join(runtimeRoot, 'package.json'), `${JSON.stringify(runtimeManifest(version, packaged.artifacts, projectRoot, packaged.artifactsRoot), null, 2)}\n`, 'utf8')
  copyFileSync(path.join(projectRoot, 'scripts', 'compat-isolated-probe.mjs'), path.join(runtimeRoot, 'probe.mjs')); assertRealContained(installRoot, runtimeRoot)
  const userconfig = path.join(installRoot, 'pnpm-userconfig.cjs')
  const install = commandResult(pnpmCommand(), ['pnpm', `--config.userconfig=${userconfig}`, 'install', '--ignore-workspace', '--lockfile=false', '--ignore-scripts', '--config.link-workspace-packages=false'], runtimeRoot)
  return { installRoot, runtimeRoot, commands: [...packaged.commands, install] }
}
export function installRegistryChannel(options) { return prepareRegistryInstall(options) }
export function installUpstreamChannel({ channel = 'upstream-preflight', commit, projectRoot = process.cwd() }) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit)) throw new Error('COMPAT_UPSTREAM_COMMIT_INVALID')
  const installRoot = ensureCompatibilityChannel(channel, projectRoot); const sourceRoot = recreateChild(installRoot, 'source')
  const clone = commandResult('git', ['clone', '--depth', '1', 'https://github.com/deepseek-ai/deepseek-harness.git', sourceRoot], installRoot)
  if (clone.exitCode !== 0) return { installRoot, sourceRoot, commands: [clone] }
  const head = commandResult('git', ['rev-parse', 'HEAD'], sourceRoot)
  if (head.exitCode !== 0 || head.stdout !== commit) return { installRoot, sourceRoot, commands: [clone, head] }
  assertRealContained(installRoot, sourceRoot); return { installRoot, sourceRoot, commands: [clone, head] }
}
function parseArgs(argv) {
  const values = new Map(); for (let index = 0; index < argv.length; index += 1) { const flag = argv[index]; if (flag !== '--channel' && flag !== '--version') throw new Error('COMPAT_ARGUMENT_INVALID'); const value = argv[index + 1]; if (value === undefined || value.startsWith('--')) throw new Error('COMPAT_ARGUMENT_VALUE_REQUIRED'); values.set(flag, value); index += 1 }
  const channel = values.get('--channel'); const version = values.get('--version'); if (channel === undefined || version === undefined) throw new Error('COMPAT_ARGUMENT_REQUIRED'); return { channel, version }
}
function main() { const result = installRegistryChannel(parseArgs(process.argv.slice(2))); process.stdout.write(`${JSON.stringify({ installRoot: result.installRoot, runtimeRoot: result.runtimeRoot, commands: result.commands.map(({ command, exitCode }) => ({ command, exitCode })) })}\n`); process.exitCode = result.commands.some(item => item.exitCode !== 0) ? 1 : 0 }
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) { try { main() } catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'COMPAT_INSTALL_FAILED'}\n`); process.exitCode = 2 } }
