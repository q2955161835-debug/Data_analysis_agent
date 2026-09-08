import path from 'node:path'
import { describe, expect, test } from 'vitest'

import { recordedCommand, retryRegistryResolution, safeResolutionFailure, validateProbeObservation } from '../../scripts/compat-matrix.mjs'


const targetVersion = '0.1.0-rc.6'
const surfaceVersions = {
  '@deepseek-ai/dsh-base': targetVersion,
  '@deepseek-ai/dsh-web-app': targetVersion,
  '@deepseek-ai/dsh-headless': targetVersion,
}
const adapterDependencyVersions = Object.fromEntries([
  '@deepseek-ai/dsh-anonymous-user-id',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-invariants',
  '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-timeout',
].map(name => [name, targetVersion]))
const validObservation = {
  capabilities: {
    version: targetVersion,
    profileBundles: true,
    toolsPreExecute: true,
    approvals: true,
    toolsResult: true,
    sessionEvents: true,
    sessionFork: false,
    skills: true,
    monotonicToolGuard: true,
    sandbox: false,
    structuredWorkflow: false,
  },
  checks: { adapterBridge: true, credentialProbe: true, profileOfflineBoot: true, workerTool: true },
  surfaceVersions,
  adapterDependencyVersions,
  modulePaths: { adapter: 'runtime/node_modules/@data-analysis-agent/harness-adapter' },
}

describe('registry compatibility probe validation', () => {
  test('keeps resolver failures diagnosable without retaining an arbitrary error message', () => {
    expect(safeResolutionFailure(Object.assign(new Error('socket to a private registry failed'), { code: 'ENOTFOUND' }))).toEqual({ reasonCode: 'network-enotfound' })
    expect(safeResolutionFailure(new Error('contains an API key-like value'))).toEqual({ reasonCode: 'registry-resolution-unavailable' })
  })

  test('retries a transient registry resolver failure before writing blocked reports', async () => {
    let attempts = 0
    await expect(retryRegistryResolution(async () => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('transient'), { code: 'ECONNRESET' })
      return 'resolved'
    })).resolves.toBe('resolved')
    expect(attempts).toBe(2)
  })

  test('writes workspace command paths relative to the repository', () => {
    const projectRoot = path.resolve('try/project')
    const userconfig = path.join(projectRoot, 'try', 'compat', 'resolved', 'pnpmrc')
    expect(recordedCommand({ command: `pnpm --config.userconfig=${userconfig} install`, exitCode: 0 }, projectRoot)).toEqual({
      command: 'pnpm --config.userconfig=try/compat/resolved/pnpmrc install',
      exitCode: 0,
    })
  })

  test('does not accept an empty surface version record as a target version match', () => {
    expect(validateProbeObservation({ ...validObservation, surfaceVersions: {} }, targetVersion)).toMatchObject({
      ok: false,
      failureCategory: 'target-version-mismatch',
    })
  })

  test('requires the credential probe and exact Adapter dependency versions', () => {
    const { credentialProbe: _removed, ...missingCredentialProbe } = validObservation.checks
    expect(validateProbeObservation({ ...validObservation, checks: missingCredentialProbe }, targetVersion)).toMatchObject({
      ok: false,
      failureCategory: 'project-probe-output-invalid',
    })
    expect(validateProbeObservation({
      ...validObservation,
      adapterDependencyVersions: { ...adapterDependencyVersions, '@deepseek-ai/dsh-timeout': '0.1.0-rc.2' },
    }, targetVersion)).toMatchObject({
      ok: false,
      failureCategory: 'target-version-mismatch',
    })
  })

  test('fails closed for false checks, malformed output, and unexpected surface versions', () => {
    expect(validateProbeObservation({ ...validObservation, checks: { ...validObservation.checks, workerTool: false } }, targetVersion)).toMatchObject({
      ok: false,
      failureCategory: 'project-contract-failed',
    })
    expect(validateProbeObservation({ ...validObservation, capabilities: null }, targetVersion)).toMatchObject({
      ok: false,
      failureCategory: 'project-probe-output-invalid',
    })
    expect(validateProbeObservation({ ...validObservation, surfaceVersions: { ...surfaceVersions, '@deepseek-ai/dsh-extra': targetVersion } }, targetVersion)).toMatchObject({
      ok: false,
      failureCategory: 'target-version-mismatch',
    })
  })

  test('rejects inherited checks and capabilities instead of treating prototypes as probe evidence', () => {
    const inheritedChecks = Object.create({ adapterBridge: true, profileOfflineBoot: true, workerTool: true })
    expect(validateProbeObservation({ ...validObservation, checks: inheritedChecks }, targetVersion)).toEqual({
      ok: false,
      failureCategory: 'project-probe-output-invalid',
    })
    const inheritedCapabilities = Object.create(validObservation.capabilities)
    expect(validateProbeObservation({ ...validObservation, capabilities: inheritedCapabilities }, targetVersion)).toEqual({
      ok: false,
      failureCategory: 'project-probe-output-invalid',
    })
  })

  test('accepts only the complete observed contract for the exact target version', () => {
    expect(validateProbeObservation(validObservation, targetVersion)).toEqual({ ok: true })
  })
})
