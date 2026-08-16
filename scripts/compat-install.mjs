import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { HARNESS_SURFACES } from './resolve-harness-versions.mjs'


const CHANNELS = new Set(['resolved', 'previous-1', 'previous-2', 'upstream-preflight'])


function contained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}


export function compatibilityRoot(projectRoot = process.cwd()) {
  return path.resolve(projectRoot, 'try', 'compat')
}


export function compatibilityChannelRoot(channel, projectRoot = process.cwd()) {
  if (!CHANNELS.has(channel)) throw new Error('COMPAT_CHANNEL_INVALID')
  const root = compatibilityRoot(projectRoot)
  const target = path.resolve(root, channel)
  if (!contained(root, target)) throw new Error('COMPAT_PATH_ESCAPE')
  return target
}


function assertSafeChannelRoot(channel, projectRoot) {
  const target = compatibilityChannelRoot(channel, projectRoot)
  const root = compatibilityRoot(projectRoot)
  mkdirSync(root, { recursive: true })
  if (lstatSync(root).isSymbolicLink()) throw new Error('COMPAT_ROOT_SYMLINK_FORBIDDEN')
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) throw new Error('COMPAT_CHANNEL_SYMLINK_FORBIDDEN')
  mkdirSync(target, { recursive: true })
  const resolvedRoot = path.resolve(root)
  const resolvedTarget = path.resolve(target)
  if (!contained(resolvedRoot, resolvedTarget)) throw new Error('COMPAT_PATH_ESCAPE')
  return resolvedTarget
}


function pnpmCommand() {
  return process.platform === 'win32' ? 'corepack.cmd' : 'corepack'
}


function commandResult(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', timeout: 180_000, shell: process.platform === 'win32',
  })
  return {
    command: [command, ...args].join(' '),
    exitCode: result.status ?? 1,
    stdout: `${result.stdout ?? ''}`.trim(),
    stderr: `${result.stderr ?? ''}`.trim(),
  }
}


export function prepareRegistryInstall({ channel, version, projectRoot = process.cwd() }) {
  const installRoot = assertSafeChannelRoot(channel, projectRoot)
  const manifest = {
    name: `data-analysis-harness-compat-${channel}`,
    private: true,
    packageManager: 'pnpm@10.23.0',
    dependencies: Object.fromEntries(HARNESS_SURFACES.map(packageName => [packageName, version])),
  }
  writeFileSync(path.join(installRoot, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return installRoot
}


export function installRegistryChannel(options) {
  const installRoot = prepareRegistryInstall(options)
  const command = commandResult(pnpmCommand(), ['pnpm', 'install', '--lockfile=false', '--ignore-scripts'], installRoot)
  return { installRoot, command }
}


export function installUpstreamChannel({ channel = 'upstream-preflight', commit, projectRoot = process.cwd() }) {
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit)) throw new Error('COMPAT_UPSTREAM_COMMIT_INVALID')
  const installRoot = assertSafeChannelRoot(channel, projectRoot)
  const sourceRoot = path.resolve(installRoot, 'source')
  if (!contained(installRoot, sourceRoot)) throw new Error('COMPAT_PATH_ESCAPE')
  if (existsSync(sourceRoot)) {
    if (lstatSync(sourceRoot).isSymbolicLink()) throw new Error('COMPAT_SOURCE_SYMLINK_FORBIDDEN')
    rmSync(sourceRoot, { recursive: true, force: true })
  }
  const clone = commandResult('git', [
    'clone', '--depth', '1', 'https://github.com/deepseek-ai/deepseek-harness.git', sourceRoot,
  ], installRoot)
  if (clone.exitCode !== 0) return { installRoot, sourceRoot, commands: [clone] }
  const head = commandResult('git', ['rev-parse', 'HEAD'], sourceRoot)
  if (head.exitCode !== 0 || head.stdout !== commit) return { installRoot, sourceRoot, commands: [clone, head] }
  const install = commandResult(pnpmCommand(), ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts'], sourceRoot)
  return { installRoot, sourceRoot, commands: [clone, head, install] }
}


function parseArgs(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag !== '--channel' && flag !== '--version') throw new Error('COMPAT_ARGUMENT_INVALID')
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error('COMPAT_ARGUMENT_VALUE_REQUIRED')
    values.set(flag, value)
    index += 1
  }
  const channel = values.get('--channel')
  const version = values.get('--version')
  if (channel === undefined || version === undefined) throw new Error('COMPAT_ARGUMENT_REQUIRED')
  return { channel, version }
}


function main() {
  const options = parseArgs(process.argv.slice(2))
  const result = installRegistryChannel(options)
  process.stdout.write(`${JSON.stringify({ installRoot: result.installRoot, command: result.command })}\n`)
  process.exitCode = result.command.exitCode
}


if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main() }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'COMPAT_INSTALL_FAILED'}\n`)
    process.exitCode = 2
  }
}
