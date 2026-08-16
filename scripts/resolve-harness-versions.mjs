import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { compatibilityChildEnvironment } from './compat-environment.mjs'

export const HARNESS_SURFACES = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-headless',
]


function record(value) {
  return typeof value === 'object' && value !== null ? value : {}
}


function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u.exec(version)
  if (match === null) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
  }
}


function comparePrerelease(left, right) {
  if (left === right) return 0
  if (left === '') return 1
  if (right === '') return -1
  const leftParts = left.split('.')
  const rightParts = right.split('.')
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index]
    const b = rightParts[index]
    if (a === b) continue
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNumber = /^\d+$/u.test(a)
    const bNumber = /^\d+$/u.test(b)
    if (aNumber && bNumber) return Number(a) - Number(b)
    if (aNumber) return -1
    if (bNumber) return 1
    return a.localeCompare(b)
  }
  return 0
}


function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === undefined || b === undefined) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  return comparePrerelease(a.prerelease, b.prerelease)
}


function isPublishedVersion(catalog, version) {
  const parsed = parseVersion(version)
  if (parsed === undefined) return false
  const entry = record(record(catalog).versions)[version]
  const metadata = record(entry)
  const tarball = record(metadata.dist).tarball
  const publishedAt = record(catalog.time)[version]
  return metadata.yanked !== true
    && metadata.unpublished !== true
    && typeof tarball === 'string'
    && tarball.length > 0
    && typeof publishedAt === 'string'
    && Number.isFinite(Date.parse(publishedAt))
}


function releaseTrack(version) {
  const parsed = parseVersion(version)
  if (parsed === undefined) return 'other'
  if (parsed.prerelease === '') return 'stable'
  return /^rc(?:\.|$)/iu.test(parsed.prerelease) ? 'rc' : 'other'
}


export function selectCompatibleVersions(catalogs, count = 3) {
  if (!Array.isArray(catalogs) || catalogs.length !== HARNESS_SURFACES.length) {
    throw new Error('HARNESS_REGISTRY_CATALOGS_INVALID')
  }
  const common = Object.keys(record(catalogs[0]).versions ?? {})
    .filter(version => catalogs.every(catalog => isPublishedVersion(catalog, version)))
    .sort((left, right) => compareVersions(right, left))
  const stable = common.filter(version => releaseTrack(version) === 'stable')
  const candidates = stable.length > 0 ? stable : common.filter(version => releaseTrack(version) === 'rc')
  if (candidates.length < count) {
    const track = stable.length > 0 ? 'stable' : 'rc'
    throw new Error(`HARNESS_VERSION_HISTORY_INSUFFICIENT: ${track}, expected ${count}, found ${candidates.length}`)
  }
  return candidates.slice(0, count)
}


export async function fetchRegistryCatalogs(fetchImpl = fetch) {
  return Promise.all(HARNESS_SURFACES.map(async packageName => {
    const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`)
    if (!response.ok) {
      const error = new Error('HARNESS_REGISTRY_REQUEST_FAILED')
      error.status = response.status
      throw error
    }
    return response.json()
  }))
}


export function readUpstreamCommit() {
  const result = spawnSync('git', ['ls-remote', 'https://github.com/deepseek-ai/deepseek-harness.git', 'HEAD'], {
    encoding: 'utf8', timeout: 30_000, env: compatibilityChildEnvironment(),
  })
  const commit = /^([0-9a-f]{40})\s+HEAD$/mu.exec(result.stdout ?? '')?.[1]
  if (result.status !== 0 || commit === undefined) {
    throw new Error('HARNESS_UPSTREAM_COMMIT_UNAVAILABLE')
  }
  return commit
}


export async function resolveHarnessVersions(options = {}) {
  const catalogs = await fetchRegistryCatalogs(options.fetchImpl)
  const versions = selectCompatibleVersions(catalogs)
  const target = (channel, version) => ({ channel, version, source: 'registry' })
  const targets = [
    target('resolved', versions[0]),
    target('previous-1', versions[1]),
    target('previous-2', versions[2]),
  ]
  try {
    targets.push({ channel: 'upstream-preflight', version: 'HEAD', source: 'github', commit: readUpstreamCommit() })
  } catch {
    targets.push({ channel: 'upstream-preflight', version: 'HEAD', source: 'github' })
  }
  return { resolvedAt: new Date().toISOString(), versions, targets }
}


async function main() {
  const result = await resolveHarnessVersions()
  process.stdout.write(`${JSON.stringify(result)}\n`)
}


if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : 'HARNESS_VERSION_RESOLUTION_FAILED'}\n`)
    process.exitCode = 1
  })
}
