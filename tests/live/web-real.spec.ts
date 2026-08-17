import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'

import { expect, test } from '@playwright/test'

import {
  assertLiveWebGate,
  assertRealWorkflowEvidence,
  copyBlindScope,
  createLiveWebDeadline,
  createLiveWebProfilePatch,
  classifyWebBootFailure,
  inspectArchivedProject,
  createLiveWebProfileManifest,
  remainingLiveWebBudget,
  sourceManifest,
  snapshotSessionTree,
  removeNewSessionData,
  parseLiveWebOptions,
  parseOfficialWebUrl,
  profileCompositionPreflightArgs,
} from '../../scripts/live-web.mjs'


const temporaryRoots: string[] = []


async function temporaryArchive(): Promise<string> {
  const root = await mkdtemp(path.join(process.cwd(), 'try', 'web-real-spec-'))
  temporaryRoots.push(root)
  return root
}


function liveWebUrl(): string | undefined {
  const url = process.env.DA_LIVE_WEB_URL
  return typeof url === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/u.test(url) ? url : undefined
}


async function writeUiEvidence(evidence: Record<string, unknown>): Promise<void> {
  const filename = process.env.DA_LIVE_WEB_EVIDENCE_FILE
  if (typeof filename !== 'string' || filename === '') return
  await writeFile(filename, `${JSON.stringify(evidence)}\n`, { encoding: 'utf8', flag: 'wx' })
}


function storedOfficeDocument(entryName: string, text: string): Buffer {
  const name = Buffer.from(entryName, 'utf8')
  const original = Buffer.from(text, 'utf8')
  const body = deflateRawSync(original)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 6)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(original.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0, 8)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(original.length, 24)
  central.writeUInt16LE(name.length, 28)
  const centralOffset = local.length + name.length + body.length
  central.writeUInt32LE(0, 42)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12)
  end.writeUInt32LE(centralOffset, 16)
  return Buffer.concat([local, name, body, central, name, end])
}


test.afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})


test.describe('live Web runner safety boundary', () => {
  test('requires explicit opt-in, an archived project, and the Doctor-confirmed Flash model', () => {
    const argv = [
      '--archived-project', 'D:\\archive-root\\second-project',
      '--model', 'deepseek-v4-flash',
      '--max-model-calls', '2', '--max-tokens', '256', '--timeout-ms', '120000',
    ]

    expect(assertLiveWebGate(parseLiveWebOptions(argv), { DA_RUN_LIVE_WEB: '1', DSH_HOME: 'D:\\harness-home' })).toMatchObject({
      model: 'deepseek-v4-flash', maxModelCalls: 2, maxTokens: 256, timeoutMs: 120000,
    })
    expect(parseLiveWebOptions(['--archived-project', 'D:\\archive-root\\second-project', '--model', 'deepseek-v4-flash'])).toMatchObject({
      maxModelCalls: 16, maxTokens: 2048,
    })
    expect(parseLiveWebOptions([
      '--archived-project', 'D:\\archive-root\\second-project', '--model', 'deepseek-v4-flash',
      '--max-model-calls', '16', '--max-tokens', '2048',
    ])).toMatchObject({ maxModelCalls: 16, maxTokens: 2048 })
    expect(parseLiveWebOptions(['--surface-smoke', '--model', 'deepseek-v4-flash'])).toMatchObject({
      surfaceSmoke: true, archivedProject: undefined,
    })
    expect(() => assertLiveWebGate(parseLiveWebOptions(argv), {})).toThrow('LIVE_WEB_OPT_IN_REQUIRED')
    expect(() => assertLiveWebGate(parseLiveWebOptions(argv), { DA_RUN_LIVE_WEB: '1' })).toThrow('LIVE_WEB_DSH_HOME_REQUIRED')
    expect(() => parseLiveWebOptions(['--model', 'deepseek-v4-flash'])).toThrow('LIVE_WEB_ARCHIVED_PROJECT_REQUIRED')
    expect(() => parseLiveWebOptions([...argv.slice(0, 3), 'another-model', ...argv.slice(4)])).toThrow('LIVE_WEB_MODEL_INVALID')
    expect(() => parseLiveWebOptions([...argv.slice(0, 5), '17', ...argv.slice(6)])).toThrow('LIVE_WEB_LIMIT_INVALID')
    expect(() => parseLiveWebOptions(['--surface-smoke', ...argv])).toThrow('LIVE_WEB_ARGUMENT_INVALID')
  })

  test('composes only the official base, Web, and data-analysis profile bundles', () => {
    const manifest = createLiveWebProfileManifest({
      '@data-analysis-agent/contracts': '..\\artifacts\\contracts.tgz',
      '@data-analysis-agent/workspace': '..\\artifacts\\workspace.tgz',
      '@data-analysis-agent/harness-adapter': '..\\artifacts\\adapter.tgz',
      '@data-analysis-agent/workflow-core': '..\\artifacts\\workflow.tgz',
      '@data-analysis-agent/policies': '..\\artifacts\\policies.tgz',
      '@data-analysis-agent/skills-runtime': '..\\artifacts\\skills.tgz',
      '@data-analysis-agent/tools': '..\\artifacts\\tools.tgz',
      '@data-analysis-agent/profile': '..\\artifacts\\profile.tgz',
      '@data-analysis-agent/live-web-limits': '..\\artifacts\\limits.tgz',
    }, {
      devDependencies: {
        '@deepseek-ai/cordis': '4.0.1',
        '@deepseek-ai/dsh': '0.1.0-rc.6',
        '@deepseek-ai/dsh-base': '0.1.0-rc.6',
        '@deepseek-ai/dsh-web-app': '0.1.0-rc.6',
        '@deepseek-ai/dsh-credentials': '0.1.0-rc.6',
        '@deepseek-ai/dsh-invariants': '0.1.0-rc.6',
        '@deepseek-ai/dsh-llm': '0.1.0-rc.6',
        '@deepseek-ai/dsh-llm-deepseek': '0.1.0-rc.6',
        '@deepseek-ai/dsh-session': '0.1.0-rc.6',
        '@deepseek-ai/dsh-skill': '0.1.0-rc.6',
        '@deepseek-ai/dsh-tools': '0.1.0-rc.6',
        '@deepseek-ai/dsh-user-approval': '0.1.0-rc.6',
      },
    })

    expect(manifest.dsh.profile.bundles).toEqual([
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@data-analysis-agent/profile',
    ])
    expect(manifest.dsh.profile.bundles).not.toContain('@deepseek-ai/dsh-headless')
    expect(manifest.dependencies['@data-analysis-agent/profile']).toBe('file:../artifacts/profile.tgz')
    expect(manifest.dependencies['@data-analysis-agent/live-web-limits']).toBe('file:../artifacts/limits.tgz')
    expect(createLiveWebProfilePatch()).toContain("name: '@data-analysis-agent/live-web-limits'")
  })

  test('uses one deadline across profile build, install, and browser interaction', () => {
    const deadline = createLiveWebDeadline(1_000, 900)

    expect(remainingLiveWebBudget(deadline, 1_100, 500)).toBe(500)
    expect(remainingLiveWebBudget(deadline, 1_700, 500)).toBe(200)
    expect(() => remainingLiveWebBudget(deadline, 1_900, 500)).toThrow('LIVE_WEB_TOTAL_TIMEOUT')
  })

  test('accepts only the official loopback readiness line from the owned Web process', () => {
    expect(parseOfficialWebUrl('dsh web: http://127.0.0.1:43123')).toBe('http://127.0.0.1:43123')
    expect(parseOfficialWebUrl('dsh web: http://localhost:43123')).toBe('http://localhost:43123')
    expect(parseOfficialWebUrl('dsh web: http://192.168.1.7:43123')).toBeUndefined()
    expect(parseOfficialWebUrl('unrelated application output')).toBeUndefined()
  })

  test('keeps Web boot diagnostics stable without retaining raw stderr', () => {
    expect(classifyWebBootFailure('HARNESS_CAPABILITY_MISSING')).toBe('LIVE_WEB_HARNESS_CAPABILITY_MISSING')
    expect(classifyWebBootFailure('systemPrompt assembly failed')).toBe('LIVE_WEB_DSH_SYSTEM_PROMPT_ASSEMBLY_FAILED')
    expect(classifyWebBootFailure('plugin did not activate')).toBe('LIVE_WEB_DSH_PLUGIN_ACTIVATION_FAILED')
  })

  test('uses the official dump-config composition preflight before serving Web', () => {
    expect(profileCompositionPreflightArgs()).toEqual(['--profile', 'data-analysis-web', '--dump-config'])
  })

  test('never treats a surface smoke as real archived-workflow acceptance evidence', () => {
    expect(() => assertRealWorkflowEvidence({ surfaceReady: true, refreshed: true })).toThrow('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
  })

  test('scans the full archived source while exposing only input, chat, and metadata to the blind task', async () => {
    const archive = await temporaryArchive()
    await mkdir(path.join(archive, 'input'), { recursive: true })
    await mkdir(path.join(archive, 'work'), { recursive: true })
    await writeFile(path.join(archive, 'input', 'data.csv'), 'value\n1\n', 'utf8')
    await writeFile(path.join(archive, 'chat.md'), 'Summarise the supplied measurements.', 'utf8')
    await writeFile(path.join(archive, 'task.json'), '{"title":"analysis"}', 'utf8')
    await writeFile(path.join(archive, 'work', 'original-answer.md'), 'Do not expose this.', 'utf8')

    const inspected = await inspectArchivedProject(archive)

    expect(inspected.manifest.entries.map(entry => Object.keys(entry).sort())).toEqual([
      ['path', 'sha256', 'size'], ['path', 'sha256', 'size'], ['path', 'sha256', 'size'], ['path', 'sha256', 'size'],
    ])
    expect(inspected.scope).toEqual(['chat.md', 'input', 'task.json'])
    expect(inspected.manifest.entries.some(entry => entry.path.startsWith('work/'))).toBe(true)
    const blindCopy = `${archive}-blind-copy`
    temporaryRoots.push(blindCopy)
    await copyBlindScope(archive, blindCopy, inspected.scope)
    await expect(access(path.join(blindCopy, 'input', 'data.csv'))).resolves.toBeUndefined()
    await expect(access(path.join(blindCopy, 'chat.md'))).resolves.toBeUndefined()
    await expect(access(path.join(blindCopy, 'task.json'))).resolves.toBeUndefined()
    await expect(access(path.join(blindCopy, 'work', 'original-answer.md'))).rejects.toBeDefined()
    await expect(sourceManifest(archive)).resolves.toEqual(inspected.manifest)
  })

  test('rejects credentials and direct identifiers found in text or Office XML before copying', async () => {
    const credentials = await temporaryArchive()
    await mkdir(path.join(credentials, 'input'), { recursive: true })
    const credentialName = ['DEEPSEEK', 'API_KEY'].join('_')
    await writeFile(path.join(credentials, 'input', 'config.txt'), `${credentialName}=not-a-real-secret`, 'utf8')
    await expect(inspectArchivedProject(credentials)).rejects.toThrow('LIVE_WEB_SOURCE_CREDENTIALS_DETECTED')

    const pii = await temporaryArchive()
    await mkdir(path.join(pii, 'input'), { recursive: true })
    await writeFile(path.join(pii, 'input', 'notes.docx'), storedOfficeDocument('word/document.xml', '<w:t>contact@example.test</w:t>'))
    await expect(inspectArchivedProject(pii)).rejects.toThrow('LIVE_WEB_SOURCE_PII_SUSPECTED')

    const sensitivePath = await temporaryArchive()
    await mkdir(path.join(sensitivePath, 'input'), { recursive: true })
    await writeFile(path.join(sensitivePath, 'input', 'data.csv'), 'value\n1\n', 'utf8')
    await writeFile(path.join(sensitivePath, 'chat-contact@example.test.md'), 'no direct identifiers in content', 'utf8')
    await expect(inspectArchivedProject(sensitivePath)).rejects.toThrow('LIVE_WEB_SOURCE_PII_SUSPECTED')
  })

  test('removes only session-tree files and empty directories created after the owned run begins', async () => {
    const root = await temporaryArchive()
    const sessions = path.join(root, 'sessions')
    await mkdir(path.join(sessions, 'existing', 'nested'), { recursive: true })
    await writeFile(path.join(sessions, 'existing', 'nested', 'keep.jsonl'), '{}\n', 'utf8')
    const before = await snapshotSessionTree(sessions)

    await mkdir(path.join(sessions, 'owned', 'attachments'), { recursive: true })
    await writeFile(path.join(sessions, 'owned', 'session.jsonl'), '{}\n', 'utf8')
    await writeFile(path.join(sessions, 'owned', 'attachments', 'payload.bin'), 'owned', 'utf8')
    await writeFile(path.join(sessions, 'existing', 'created-during-run.bin'), 'owned', 'utf8')
    await removeNewSessionData(before, sessions)

    await expect(access(path.join(sessions, 'existing', 'nested', 'keep.jsonl'))).resolves.toBeUndefined()
    await expect(access(path.join(sessions, 'existing', 'created-during-run.bin'))).rejects.toBeDefined()
    await expect(access(path.join(sessions, 'owned'))).rejects.toBeDefined()
  })
})


test.describe('official Web surface', () => {
  test.skip(liveWebUrl() === undefined || process.env.DA_RUN_LIVE_WEB !== '1', 'live Web runner did not explicitly opt in')

  test('starts on loopback, exposes accessible controls at narrow and wide viewports, and survives a refresh', async ({ page }) => {
    const url = liveWebUrl()
    if (url === undefined) throw new Error('LIVE_WEB_UI_URL_INVALID')
    const consoleErrors: string[] = []
    const failedResponses: number[] = []
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.type()) })
    page.on('response', response => { if (response.status() >= 400) failedResponses.push(response.status()) })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(url)
    await expect(page.locator('body')).toBeVisible()
    const narrowControls = page.getByRole('button')
    expect(await narrowControls.count()).toBeGreaterThan(0)
    await expect(narrowControls.first()).toBeVisible()

    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByRole('button').first()).toBeVisible()
    await page.reload()
    await expect(page.locator('body')).toBeVisible()
    expect(consoleErrors).toEqual([])
    expect(failedResponses).toEqual([])
    await writeUiEvidence({ schemaVersion: '1.0', surfaceReady: true, refreshed: true })
  })
})
