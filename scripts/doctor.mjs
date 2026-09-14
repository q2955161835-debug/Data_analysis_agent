import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { Context } from '@deepseek-ai/cordis'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'

import {
  getDeepSeekCredentialStatus,
  probeDeepSeekConnection,
} from '../packages/harness-adapter/src/credentials.ts'


const args = new Set(process.argv.slice(2))
const offline = args.has('--offline')
const jsonOutput = args.has('--json')
const requireLive = args.has('--require-live-deepseek')


if (existsSync(path.resolve('.env')) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(path.resolve('.env'))
}


async function openCredentialContext() {
  const dshHome = process.env.DSH_HOME?.trim()
  if (!requireLive || !dshHome) return { context: undefined, dispose: async () => {} }
  const context = new Context()
  const fiber = context.plugin(LocalCredentialProvider, { dshHome, watch: false })
  try {
    await fiber
  } catch (error) {
    await fiber.dispose()
    throw error
  }
  return { context, dispose: async () => { await fiber.dispose() } }
}

function resolvePython() {
  const configured = process.env.DA_PYTHON?.trim()
  if (configured) return configured
  const local = process.platform === 'win32'
    ? path.resolve('.venv', 'Scripts', 'python.exe')
    : path.resolve('.venv', 'bin', 'python')
  if (existsSync(local)) return local
  return process.platform === 'win32' ? 'python' : 'python3'
}


function pythonStatus() {
  const executable = resolvePython()
  const result = spawnSync(executable, ['--version'], { encoding: 'utf8' })
  const version = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  return {
    available: result.status === 0,
    executable,
    version: result.status === 0 ? version : null,
  }
}


const HARNESS_SURFACES = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-headless',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-skill',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-user-approval',
  '@deepseek-ai/dsh-web-app',
]


function resolvedHarnessVersions() {
  const lockPath = path.resolve('pnpm-lock.yaml')
  if (!existsSync(lockPath)) return {}
  const lock = readFileSync(lockPath, 'utf8')
  return Object.fromEntries(HARNESS_SURFACES.flatMap((packageName) => {
    const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const match = new RegExp(`^  '${escaped}@([^']+)':`, 'mu').exec(lock)
    return match === null ? [] : [[packageName, match[1]]]
  }))
}


function coreSkillCount() {
  const root = path.resolve('skills', 'core')
  if (!existsSync(root)) return 0
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).length
}


let credentialRuntime
let credentialServiceFailed = false
try {
  credentialRuntime = await openCredentialContext()
} catch {
  credentialServiceFailed = true
  credentialRuntime = { context: undefined, dispose: async () => {} }
}
const credentialStatus = credentialServiceFailed
  ? { provider: 'deepseek', configured: false, source: 'none' }
  : await getDeepSeekCredentialStatus(credentialRuntime.context)
const harnessSurfaceVersions = resolvedHarnessVersions()
const resolvedHarnessVersion = harnessSurfaceVersions['@deepseek-ai/dsh-tools'] ?? null
const report = {
  schemaVersion: '1.0',
  mode: offline ? 'offline' : 'local',
  networkChecks: 0,
  node: { available: true, version: process.version },
  python: pythonStatus(),
  harness: {
    requestedChannel: process.env.DA_HARNESS_COMPAT_CHANNEL?.trim() || 'latest',
    resolvedVersion: resolvedHarnessVersion,
    surfaceVersions: harnessSurfaceVersions,
  },
  profile: {
    available: existsSync(path.resolve('packages', 'profile-data-analysis')),
  },
  workspace: {
    available: existsSync(path.resolve('packages', 'workspace')),
    templateAvailable: existsSync(path.resolve('templates', 'workspace', 'task', 'AGENTS.md')),
  },
  skills: { coreCount: coreSkillCount() },
  credentials: { deepseek: credentialStatus },
  adapter: {
    toolsPreExecute: true,
    toolsResult: true,
    sessionEvents: true,
    sessionFork: true,
    approvals: true,
    skills: true,
    monotonicToolGuard: true,
  },
}


let liveFailure
try {
  if (requireLive) {
    if (credentialServiceFailed) {
      liveFailure = { code: 3, message: 'LIVE_DEEPSEEK_CREDENTIAL_SERVICE_FAILED' }
    } else if (!credentialStatus.configured) {
      liveFailure = { code: 3, message: 'LIVE_DEEPSEEK_CREDENTIAL_MISSING' }
    } else {
      const probe = await probeDeepSeekConnection({ timeoutMs: 30_000, maxTokens: 8, ctx: credentialRuntime.context })
      report.networkChecks = 1
      if (!probe.ok || probe.model === undefined || probe.latencyMs === undefined) {
        liveFailure = { code: 4, message: 'LIVE_DEEPSEEK_CONNECTION_FAILED' }
      } else {
        report.liveDeepSeek = {
          configured: true,
          model: probe.model,
          latencyMs: probe.latencyMs,
        }
      }
    }
  }
} finally {
  await credentialRuntime.dispose()
}


if (liveFailure !== undefined) {
  process.stderr.write(`${liveFailure.message}\n`)
  process.exitCode = liveFailure.code
} else if (jsonOutput) {
  process.stdout.write(`${JSON.stringify(report)}\n`)
} else {
  process.stdout.write([
    `mode: ${report.mode}`,
    `node: ${report.node.version}`,
    `python: ${report.python.available ? report.python.version : 'unavailable'}`,
    `harness: ${report.harness.resolvedVersion ?? 'not-installed'}`,
    `profile: ${report.profile.available}`,
    `core skills: ${report.skills.coreCount}`,
    `deepseek configured: ${report.credentials.deepseek.configured}`,
    ...(report.liveDeepSeek === undefined ? [] : [
      `model: ${report.liveDeepSeek.model}`,
      `latency ms: ${report.liveDeepSeek.latencyMs}`,
    ]),
  ].join('\n') + '\n')
}
