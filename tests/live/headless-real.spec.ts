import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'

import { describe, expect, test } from 'vitest'

import { approvalArgsDigest } from '../../packages/policies/src/approval.js'

import {
  assertLiveHeadlessGate,
  assertSessionEvidence,
  createLiveDeadline,
  createPnpmEnvironment,
  createLiveProfileManifest,
  createLiveProfilePatch,
  createLiveWorkerCalls,
  createWorkerDigestEnvironment,
  classifyDshFailure,
  classifyNewSessionOwnership,
  cleanupOwnedSessions,
  failureSessionEvidence,
  localPackageModuleUrl,
  profileCompositionPreflightArgs,
  parseLiveHeadlessOptions,
  readOwnedSessions,
  readNewSession,
  remainingLiveBudget,
  runCommand,
  stableLiveFailureCode,
  workerCallDigest,
} from '../../scripts/live-headless.mjs'

function harnessProjectKey(cwd: string): string {
  let readable = ''
  let separatorRun = false
  for (const ch of cwd) {
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/u.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/u, '') || 'root').slice(0, 251)}--`
}


describe('live Headless runner safety boundary', () => {
  test('requires an explicit live opt-in and exposes only bounded public options', () => {
    const credentialVariable = ['DEEPSEEK', 'API', 'KEY'].join('_')
    const options = parseLiveHeadlessOptions([])
    expect(() => assertLiveHeadlessGate(options, {
      DSH_HOME: 'D:\\29551\\deepseek-harness',
      [credentialVariable]: 'live-headless-secret-sentinel',
    })).toThrow('LIVE_HEADLESS_OPT_IN_REQUIRED')

    const gated = assertLiveHeadlessGate(options, {
      DA_RUN_LIVE_HEADLESS: '1',
      DSH_HOME: 'D:\\29551\\deepseek-harness',
      [credentialVariable]: 'live-headless-secret-sentinel',
    })
    expect(gated).toEqual({ maxModelCalls: 4, maxTokens: 1024, timeoutMs: 180_000 })
    expect(JSON.stringify(gated)).not.toContain('live-headless-secret-sentinel')
  })

  test.each([
    [['--max-model-calls', '0'], 'LIVE_HEADLESS_MODEL_CALL_LIMIT_INVALID'],
    [['--max-tokens', '0'], 'LIVE_HEADLESS_TOKEN_LIMIT_INVALID'],
    [['--timeout-ms', '0'], 'LIVE_HEADLESS_TIMEOUT_INVALID'],
  ])('rejects invalid live limit %j with a stable code', (argv, code) => {
    expect(() => parseLiveHeadlessOptions(argv)).toThrow(code)
  })

  test('derives the two child-visible worker digests from the exact prompted call objects', () => {
    const calls = createLiveWorkerCalls({ taskId: 'live-task', taskRoot: 'D:\\trusted-task' })
    const environment = createWorkerDigestEnvironment(calls)

    expect(calls).toHaveLength(2)
    expect(environment).toEqual({
      DA_LIVE_WORKER_CALL_DIGEST_1: workerCallDigest(calls[0]),
      DA_LIVE_WORKER_CALL_DIGEST_2: workerCallDigest(calls[1]),
    })
    expect(environment.DA_LIVE_WORKER_CALL_DIGEST_1).toBe(approvalArgsDigest(calls[0]))
    expect(environment.DA_LIVE_WORKER_CALL_DIGEST_2).toBe(approvalArgsDigest(calls[1]))
    expect(Object.values(environment).every(value => /^[a-f0-9]{64}$/u.test(value))).toBe(true)
    expect(JSON.stringify(environment)).not.toContain('input/data.csv')
    expect(workerCallDigest({ b: 2, a: 1 })).toBe(workerCallDigest({ a: 1, b: 2 }))
    expect(workerCallDigest({ ...calls[0], outputDir: 'work/live/other' })).not.toBe(environment.DA_LIVE_WORKER_CALL_DIGEST_1)
  })

  test('emits the Python quality parameter aliases accepted by the Worker contract', () => {
    const [quality, statistics] = createLiveWorkerCalls({ taskId: 'live-task', taskRoot: 'D:\\trusted-task' })
    const fields = (quality.parameters as { fields: Array<Record<string, unknown>> }).fields

    expect(fields.map(field => field.logical_type)).toEqual(['identifier', 'category', 'number', 'integer'])
    expect(fields.every(field => !Object.hasOwn(field, 'logicalType'))).toBe(true)
    expect(quality.outputDir).toBe('work/stages/S001-quality-profile/runs/live-quality-001')
    expect(statistics.outputDir).toBe('work/stages/S002-statistics-descriptive/runs/live-statistics-001')
  })

  test('uses one total deadline and fails when no budget remains', () => {
    const deadline = createLiveDeadline(1_000, 900)

    expect(remainingLiveBudget(deadline, 1_100, 500)).toBe(500)
    expect(remainingLiveBudget(deadline, 1_700, 500)).toBe(200)
    expect(() => remainingLiveBudget(deadline, 1_900, 500)).toThrow('LIVE_HEADLESS_TOTAL_TIMEOUT')
  })

  test('terminates the complete owned process tree when a Headless command times out', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'live-headless-process-tree-'))
    const pidFile = path.join(root, 'grandchild.pid')
    let grandchildPid: number | undefined
    const processExists = (pid: number) => {
      try { process.kill(pid, 0); return true } catch { return false }
    }
    try {
      const source = [
        "const { spawn } = require('node:child_process')",
        "const { writeFileSync } = require('node:fs')",
        `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })`,
        `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))`,
        'setInterval(() => {}, 1000)',
      ].join(';')

      const result = await runCommand(process.execPath, ['-e', source], {
        cwd: root,
        env: process.env,
        timeoutMs: 250,
      })
      grandchildPid = Number(await readFile(pidFile, 'utf8'))

      expect(result.timedOut).toBe(true)
      expect(Number.isSafeInteger(grandchildPid)).toBe(true)
      expect(processExists(grandchildPid)).toBe(false)
    } finally {
      if (grandchildPid !== undefined && processExists(grandchildPid)) {
        try { process.kill(grandchildPid) } catch {}
      }
      await rm(root, { recursive: true, force: true })
    }
  }, 10_000)

  test.each([
    ['workerCalls', 3],
    ['toolResults', 3],
    ['approvalsAsked', 3],
    ['approvalsDecided', 3],
  ] as const)('rejects extra %s session evidence', (field, value) => {
    const exact = {
      eventTypes: ['turn/start', 'turn/end', 'assistant/message', 'tool/call', 'tool/result', 'approval/asked', 'approval/decided', 'request/header'],
      workerCalls: 2, toolResults: 2, approvalsAsked: 2, approvalsDecided: 2,
      toolCalls: 2, requestHeaders: 2, exactCallEvidence: true, exactModelEvidence: true,
      models: ['deepseek-official/deepseek-v4-flash'],
    }

    expect(() => assertSessionEvidence(exact)).not.toThrow()
    expect(() => assertSessionEvidence({ ...exact, [field]: value })).toThrow('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
  })

  test('rejects unpaired calls, approvals, results, or a mixed model route', () => {
    const exact = {
      eventTypes: ['turn/start', 'turn/end', 'assistant/message', 'tool/call', 'tool/result', 'approval/asked', 'approval/decided', 'request/header'],
      workerCalls: 2, toolCalls: 2, toolResults: 2, approvalsAsked: 2, approvalsDecided: 2,
      requestHeaders: 2, exactCallEvidence: true, exactModelEvidence: true,
      models: ['deepseek-official/deepseek-v4-flash'],
    }

    expect(() => assertSessionEvidence({ ...exact, exactCallEvidence: false })).toThrow('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
    expect(() => assertSessionEvidence({ ...exact, exactModelEvidence: false })).toThrow('LIVE_HEADLESS_MODEL_EVIDENCE_MISSING')
    expect(() => assertSessionEvidence({ ...exact, models: [...exact.models, 'other/provider-model'] })).toThrow('LIVE_HEADLESS_MODEL_EVIDENCE_MISSING')
  })

  test('builds an external-profile manifest from local tarballs without workspace references', () => {
    const manifest = createLiveProfileManifest({
      '@data-analysis-agent/contracts': '..\\artifacts\\contracts.tgz',
      '@data-analysis-agent/profile': '..\\artifacts\\profile.tgz',
      '@data-analysis-agent/live-headless-limits': '..\\artifacts\\limits.tgz',
    })

    expect(manifest.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-headless',
      '@data-analysis-agent/profile',
    ])
    expect(manifest.dependencies['@data-analysis-agent/profile']).toBe('file:../artifacts/profile.tgz')
    expect(manifest.dependencies['@data-analysis-agent/live-headless-limits']).toBe('file:../artifacts/limits.tgz')
    expect(manifest.dependencies['@deepseek-ai/dsh-credentials']).toBe('0.1.0-rc.6')
    expect(manifest.dependencies['@deepseek-ai/dsh-llm-deepseek']).toBe('0.1.0-rc.6')
    expect(manifest.dependencies['@deepseek-ai/dsh-invariants']).toBe('0.1.0-rc.6')
    expect(JSON.stringify(manifest)).not.toContain('workspace:')
  })

  test('resolves runner-only workspace imports from the built local package output', () => {
    expect(localPackageModuleUrl('workspace').href).toMatch(/packages\/workspace\/dist\/index\.js$/u)
    expect(localPackageModuleUrl('workflow-core').protocol).toBe('file:')
  })

  test('keeps only cache-location variables needed by offline pnpm and excludes credentials', () => {
    const credentialVariable = ['DEEPSEEK', 'API', 'KEY'].join('_')
    const environment = createPnpmEnvironment({
      PATH: 'safe-path',
      LOCALAPPDATA: 'C:\\Users\\example\\AppData\\Local',
      [credentialVariable]: 'live-headless-secret-sentinel',
    })
    expect(environment.LOCALAPPDATA).toBe('C:\\Users\\example\\AppData\\Local')
    expect(environment[credentialVariable]).toBeUndefined()
  })

  test('records only stable runner failure codes', () => {
    expect(stableLiveFailureCode(new Error('LIVE_HEADLESS_DSH_FAILED'))).toBe('LIVE_HEADLESS_DSH_FAILED')
    expect(stableLiveFailureCode(new Error('provider body must not be retained'))).toBe('LIVE_HEADLESS_FAILED')
  })

  test('classifies a captured Headless boot failure without retaining its text', () => {
    expect(classifyDshFailure('Error: Cannot find package @data-analysis-agent/profile')).toBe('LIVE_HEADLESS_DSH_PROFILE_RESOLUTION_FAILED')
    expect(classifyDshFailure('MISSING_CREDENTIAL')).toBe('LIVE_HEADLESS_CREDENTIAL_UNAVAILABLE')
    expect(classifyDshFailure('dsh: plugin(s) failed to load: data-analysis-profile')).toBe('LIVE_HEADLESS_DSH_PLUGIN_LOAD_FAILED')
    expect(classifyDshFailure('PROFILE_WORKSPACE_ROOT_REQUIRED')).toBe('LIVE_HEADLESS_PROFILE_RUNTIME_CONFIG_INVALID')
    expect(classifyDshFailure('Required Harness capabilities are missing: approvals')).toBe('LIVE_HEADLESS_HARNESS_CAPABILITY_MISSING')
    expect(classifyDshFailure('waiting for services: approval')).toBe('LIVE_HEADLESS_DSH_UNRESOLVED_SERVICES')
    expect(classifyDshFailure('parameters.properties.name.minLength is not a supported keyword')).toBe('LIVE_HEADLESS_DSH_UNSUPPORTED_SCHEMA')
    expect(classifyDshFailure('no agent factory is registered')).toBe('LIVE_HEADLESS_DSH_NO_AGENT_FACTORY')
    expect(classifyDshFailure('agentDefaultModel current selection failed')).toBe('LIVE_HEADLESS_DSH_DEFAULT_MODEL_INVALID')
    expect(classifyDshFailure('session persistence is not configured')).toBe('LIVE_HEADLESS_DSH_SESSION_PREPARE_FAILED')
    expect(classifyDshFailure('system prompt assembly failed')).toBe('LIVE_HEADLESS_DSH_SYSTEM_PROMPT_ASSEMBLY_FAILED')
    expect(classifyDshFailure('tool parameters must be lossless JSON')).toBe('LIVE_HEADLESS_DSH_TOOL_PARAMETERS_INVALID')
  })

  test('uses the official dump-config mode as a no-model Profile composition preflight', () => {
    expect(profileCompositionPreflightArgs()).toEqual([
      '--profile',
      'data-analysis-headless',
      '--dump-config',
    ])
  })

  test('patches the external Profile with only its bounded test-only limits plugin', () => {
    expect(createLiveProfilePatch()).toContain('@data-analysis-agent/live-headless-limits')
    expect(createLiveProfilePatch()).not.toContain('preflight')
  })

  test('projects only safe session telemetry into a failed live-run report', () => {
    const privateText = ['private', 'model', 'response'].join('-')
    const evidence = failureSessionEvidence({
      sessionId: 'opaque-session-id',
      eventTypes: ['turn/start', 'assistant/message'],
      workerCalls: 0,
      toolResults: 0,
      approvalsAsked: 0,
      approvalsDecided: 0,
      assistantMessages: 1,
      turns: 1,
      models: ['deepseek-official/deepseek-v4-flash'],
      tokenUsage: { inputTokens: 9, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
      message: privateText,
    } as never)

    expect(evidence).toEqual({
      eventTypes: ['assistant/message', 'turn/start'],
      workerCalls: 0,
      toolResults: 0,
      approvalsAsked: 0,
      approvalsDecided: 0,
      assistantMessages: 1,
      turns: 1,
      models: ['deepseek-official/deepseek-v4-flash'],
      tokenUsage: { inputTokens: 9, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
    })
    expect(JSON.stringify(evidence)).not.toContain(privateText)
    expect(JSON.stringify(evidence)).not.toContain('opaque-session-id')
  })

  test('reads only the official compressed session bound to this task and run window', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'live-headless-session-'))
    const sessionId = 'session-compressed-evidence'
    const taskRoot = path.resolve(root, 'trusted-task')
    const foreignTaskRoot = path.resolve(root, 'foreign-task')
    const startedAt = Date.now()
    const sessionDirectory = path.join(root, harnessProjectKey(taskRoot), sessionId)
    const foreignDirectory = path.join(root, harnessProjectKey(foreignTaskRoot), 'foreign-session')
    try {
      await mkdir(sessionDirectory, { recursive: true })
      await mkdir(foreignDirectory, { recursive: true })
      const header = JSON.stringify({
        type: 'session',
        version: 0,
        id: sessionId,
        createdAt: startedAt + 1,
        cwd: taskRoot,
        delegationDepth: 0,
      }) + '\n'
      const foreignHeader = JSON.stringify({
        type: 'session',
        version: 0,
        id: 'foreign-session',
        createdAt: startedAt + 1,
        cwd: foreignTaskRoot,
        delegationDepth: 0,
      }) + '\n'
      const events = [
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'request/header', data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } }, reason: 'initial' } },
        { type: 'assistant/message', data: { message: { source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } } } },
        { type: 'tool/call', data: { callId: 'call-1', name: 'worker_run' } },
        { type: 'approval/asked', data: { id: 'approval-1', toolName: 'worker_run', callId: 'call-1' } },
        { type: 'approval/decided', data: { id: 'approval-1', outcome: 'allowed-once' } },
        { type: 'tool/result', data: { message: { source: { callId: 'call-1' } } } },
        { type: 'request/header', data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } }, reason: 'change' } },
        { type: 'assistant/message', data: { message: { source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } } } },
        { type: 'tool/call', data: { callId: 'call-2', name: 'worker_run' } },
        { type: 'approval/asked', data: { id: 'approval-2', toolName: 'worker_run', callId: 'call-2' } },
        { type: 'approval/decided', data: { id: 'approval-2', outcome: 'allowed-once' } },
        { type: 'tool/result', data: { message: { source: { callId: 'call-2' } } } },
        { type: 'turn/end', data: { turn: 1, reason: 'idle' } },
      ]
      const content = `${header}${events.map(event => JSON.stringify(event)).join('\n')}\n`
      await writeFile(path.join(sessionDirectory, 'session.jsonl.zstd'), zstdCompressSync(content))
      await writeFile(path.join(foreignDirectory, 'session.jsonl.zstd'), zstdCompressSync(foreignHeader))

      const session = await readNewSession(new Set(), root, taskRoot, startedAt, startedAt + 10)

      expect(session.summary.sessionId).toBe(sessionId)
      expect(session.summary.eventTypes).toContain('session')
      expect(() => assertSessionEvidence(session.summary)).not.toThrow()

      const secondApproval = events.find(event => event.type === 'approval/asked' && event.data.id === 'approval-2')
      if (secondApproval === undefined) throw new Error('test fixture missing second approval')
      secondApproval.data.callId = 'call-1'
      const duplicateApprovalContent = `${header}${events.map(event => JSON.stringify(event)).join('\n')}\n`
      await writeFile(path.join(sessionDirectory, 'session.jsonl.zstd'), zstdCompressSync(duplicateApprovalContent))
      const duplicateApproval = await readNewSession(new Set(), root, taskRoot, startedAt, startedAt + 10)
      expect(() => assertSessionEvidence(duplicateApproval.summary)).toThrow('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('reads a plaintext session through the official persistence backend', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'live-headless-plain-session-'))
    const taskRoot = path.resolve(root, 'trusted-task')
    const sessionId = 'session-plaintext-evidence'
    const createdAt = Date.now()
    const sessionDirectory = path.join(root, harnessProjectKey(taskRoot), sessionId)
    try {
      await mkdir(sessionDirectory, { recursive: true })
      await writeFile(path.join(sessionDirectory, 'session.jsonl'), `${JSON.stringify({
        type: 'session', version: 0, id: sessionId, createdAt, cwd: taskRoot, delegationDepth: 0,
      })}\n`)

      const session = await readNewSession(new Set(), root, taskRoot, createdAt, createdAt + 10)

      expect(session.summary.sessionId).toBe(sessionId)
      expect(session.summary.eventTypes).toEqual(['session'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('collects and removes only new sessions bound to the exact task and time window', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'live-headless-owned-sessions-'))
    const taskRoot = path.resolve(root, 'trusted-task')
    const foreignTaskRoot = path.resolve(root, 'foreign-task')
    const createdAt = Date.now()
    const ownedFiles: string[] = []
    try {
      for (const id of ['owned-one', 'owned-two']) {
        const directory = path.join(root, harnessProjectKey(taskRoot), id)
        const filename = path.join(directory, 'session.jsonl')
        await mkdir(directory, { recursive: true })
        await writeFile(filename, `${JSON.stringify({ type: 'session', version: 0, id, createdAt, cwd: taskRoot, delegationDepth: 0 })}\n`)
        ownedFiles.push(filename)
      }
      const foreignDirectory = path.join(root, harnessProjectKey(foreignTaskRoot), 'foreign')
      const foreignFile = path.join(foreignDirectory, 'session.jsonl')
      await mkdir(foreignDirectory, { recursive: true })
      await writeFile(foreignFile, `${JSON.stringify({ type: 'session', version: 0, id: 'foreign', createdAt, cwd: foreignTaskRoot, delegationDepth: 0 })}\n`)

      expect(await readOwnedSessions(new Set(), root, taskRoot, createdAt, createdAt + 10)).toHaveLength(2)
      expect(await classifyNewSessionOwnership(new Set(), root, taskRoot, root, createdAt, createdAt + 10)).toEqual({
        newArtifacts: 3, decodedInWindow: 3, exactTaskRoot: 2, insideWorkspace: 1, outsideWorkspace: 0,
      })
      await expect(readNewSession(new Set(), root, taskRoot, createdAt, createdAt + 10))
        .rejects.toThrow('LIVE_HEADLESS_SESSION_EVIDENCE_MISSING')
      expect(await cleanupOwnedSessions(new Set(), root, taskRoot, createdAt, createdAt + 10))
        .toEqual({ outcome: 'removed', artifacts: 2 })
      for (const filename of ownedFiles) await expect(readFile(filename)).rejects.toBeDefined()
      await expect(readFile(foreignFile, 'utf8')).resolves.toContain('foreign')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
