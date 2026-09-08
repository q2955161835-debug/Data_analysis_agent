import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'

import { expect, test } from '@playwright/test'
import { readOwnedSessions } from '../../scripts/live-headless.mjs'

import {
  assertLiveWebGate,
  assertRealWorkflowEvidence,
  copyBlindScope,
  createLiveWebDeadline,
  createLiveWebProfilePatch,
  classifyWebBootFailure,
  cleanupOwnedLiveWebResources,
  directoryHasMaterialEntries,
  inspectArchivedProject,
  liveWebRuntimeOverrides,
  liveWorkflowCorrection,
  createLiveWebProfileManifest,
  remainingLiveWebBudget,
  sourceManifest,
  sessionCleanupBlocked,
  parseLiveWebOptions,
  parseOfficialWebUrl,
  prepareBlindTask,
  profileCompositionCommandArgs,
  profileCompositionPreflightArgs,
  resolveLiveDoctorModel,
  safeUiCheckpoint,
  selectWebWorkflowSession,
  stopOwnedProcess,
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
  await writeFile(filename, `${JSON.stringify(evidence)}\n`, { encoding: 'utf8', flag: 'w' })
}


async function writeUiCheckpoint(checkpoint: string): Promise<void> {
  await writeUiEvidence({ schemaVersion: '1.0', checkpoint })
}


async function requireExactWorkspaceSession(workspaceRoot: string): Promise<void> {
  const sessionsRoot = process.env.DA_LIVE_WEB_SESSIONS_ROOT
  const startedAt = Number(process.env.DA_LIVE_WEB_SESSION_STARTED_AT)
  if (typeof sessionsRoot !== 'string' || !path.isAbsolute(sessionsRoot) || !Number.isSafeInteger(startedAt)) {
    throw new Error('LIVE_WEB_UI_CONFIGURATION_INVALID')
  }
  await expect.poll(async () => (
    await readOwnedSessions(new Set(), sessionsRoot, workspaceRoot, startedAt, Date.now())
  ).length, { timeout: 15_000 }).toBeGreaterThan(0)
}


async function scheduleNewSession(page: import('@playwright/test').Page): Promise<void> {
  const scheduled = await page.evaluate(() => {
    const labels = new Set(['New Session', '新建会话'])
    const buttons = [...document.querySelectorAll('button')]
      .filter(button => labels.has(button.textContent?.trim() ?? '') && button.getClientRects().length > 0)
    if (buttons.length !== 1) return false
    const button = buttons[0]
    setTimeout(() => button.click(), 0)
    return true
  })
  if (!scheduled) throw new Error('LIVE_WEB_UI_NEW_SESSION_UNAVAILABLE')
}


const REQUIRED_LIVE_SKILLS = [
  'requirement-plan',
  'adaptive-analysis-workflow',
  'data-quality-provenance',
  'statistical-analysis',
  'deliverable-production',
  'delivery-validation',
] as const


function liveWorkflowPrompt(taskId: string, taskRoot: string): string {
  const invocations = REQUIRED_LIVE_SKILLS.map(name => `/${name}`).join(' ')
  return `${invocations}\n请把当前工作区当作唯一任务边界，完成归档项目的真实数据分析并发布最终交付。` +
    `任务 ID 是 ${taskId}，taskRoot 是 ${taskRoot}。先以该任务 input 的绝对路径发现实际文件名，读取聊天和初始文件，恢复原始需求；` +
    '不要读取工作区外内容，不联网，不向我追问可自行判断的细节。必须先用 workflow_plan 提交并等待批准，计划至少包含按顺序依赖的 ' +
    'quality.profile、statistics.descriptive、delivery.package、validation.verify、delivery.publish。' +
    '质量阶段先从实际表头构造字段定义；统计阶段选择真实数值字段；交付至少生成 docx。' +
    'delivery.package、validation.verify 和 delivery.publish 必须使用同一个 candidate runId，且使用工具返回的精确 artifact path、sha256、mediaType。' +
    '每个 worker_run 都写入该阶段独立目录；validation 写 output/acceptance；最后只有验证通过后才调用 delivery_publish。' +
    '完成前自行处理所有工具结果并确保 output/final 有可读交付。'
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
    expect(createLiveWebProfilePatch()).not.toContain("name: '@deepseek-ai/dsh-host-directory-picker-browse'")
    expect(createLiveWebProfilePatch()).not.toContain("name: '@deepseek-ai/dsh-client-ui-directory-picker-browse'")
    expect(liveWebRuntimeOverrides()).toEqual({ SSH_TTY: 'data-analysis-live-web-browse' })
  })

  test('uses one deadline across profile build, install, and browser interaction', () => {
    const deadline = createLiveWebDeadline(1_000, 900)

    expect(remainingLiveWebBudget(deadline, 1_100, 500)).toBe(500)
    expect(remainingLiveWebBudget(deadline, 1_700, 500)).toBe(200)
    expect(() => remainingLiveWebBudget(deadline, 1_900, 500)).toThrow('LIVE_WEB_TOTAL_TIMEOUT')
  })

  test('keeps only stable non-sensitive UI checkpoint names', () => {
    expect(safeUiCheckpoint('workspace-dialog-visible')).toBe('workspace-dialog-visible')
    expect(safeUiCheckpoint('task/root')).toBeUndefined()
    expect(safeUiCheckpoint('prompt response')).toBeUndefined()
  })

  test('does not mistake a scaffold placeholder for a published deliverable', async () => {
    const root = await temporaryArchive()
    const finalRoot = path.join(root, 'output', 'final')
    await mkdir(finalRoot, { recursive: true })
    await writeFile(path.join(finalRoot, '.gitkeep'), '', 'utf8')
    expect(await directoryHasMaterialEntries(finalRoot)).toBe(false)
    await writeFile(path.join(finalRoot, 'report.docx'), 'synthetic', 'utf8')
    expect(await directoryHasMaterialEntries(finalRoot)).toBe(true)
  })

  test('selects the one task-bound session that actually ran tools', () => {
    const idle = { summary: { turns: 0, toolCalls: 0 }, sessionFile: 'idle' }
    const active = { summary: { turns: 1, toolCalls: 6 }, sessionFile: 'active' }
    expect(selectWebWorkflowSession([idle, active])).toBe(active)
    expect(() => selectWebWorkflowSession([active, { summary: { turns: 1, toolCalls: 1 } }]))
      .toThrow('LIVE_WEB_SESSION_EVIDENCE_MISSING')
  })

  test('keeps the one allowed correction focused on the project workflow tools', () => {
    const correction = liveWorkflowCorrection('20260817-live-web', path.resolve('try', 'task'))
    expect(correction).toContain('下一次工具调用必须是 workflow_plan')
    expect(correction).toContain('delivery_publish')
    expect(correction).toContain('不要再调用 glob/read/pwsh/skill/todo_write')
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
    expect(profileCompositionCommandArgs('D:\\profile\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js')).toEqual([
      'D:\\profile\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js',
      '--profile', 'data-analysis-web', '--dump-config',
    ])
  })

  test('never treats a surface smoke as real archived-workflow acceptance evidence', () => {
    expect(() => assertRealWorkflowEvidence({ surfaceReady: true, refreshed: true })).toThrow('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
  })

  test('accepts only the complete UI, session, Skills, workflow, validation, and final evidence chain', () => {
    const evidence = {
      ui: {
        workspaceSelected: true, submitted: true, planApprovalObserved: true,
        finalApprovalObserved: true, finalAbsentBeforeApproval: true, refreshed: true,
        skillsInjected: [
          'requirement-plan', 'adaptive-analysis-workflow', 'data-quality-provenance',
          'statistical-analysis', 'deliverable-production', 'delivery-validation',
        ],
      },
      session: {
        models: ['deepseek-official/deepseek-v4-flash'], exactModelEvidence: true,
        allToolResultsPaired: true,
        toolNames: ['workflow_plan', 'worker_run', 'worker_run', 'worker_run', 'worker_run', 'delivery_publish'],
      },
      workflow: {
        planApproved: true,
        completedOperations: [
          'quality.profile', 'statistics.descriptive', 'delivery.package', 'validation.verify', 'delivery.publish',
        ],
        validationPassed: true, finalPublished: true, artifactHashesVerified: true,
      },
      sourceUnchanged: true,
    }

    expect(assertRealWorkflowEvidence(evidence, 'deepseek-v4-flash')).toEqual(evidence)
    expect(() => assertRealWorkflowEvidence({ ...evidence, ui: { ...evidence.ui, finalAbsentBeforeApproval: false } }, 'deepseek-v4-flash'))
      .toThrow('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
    expect(() => assertRealWorkflowEvidence({ ...evidence, session: { ...evidence.session, models: ['other/model'] } }, 'deepseek-v4-flash'))
      .toThrow('LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED')
  })

  test('accepts only a Doctor live model that exactly matches the requested model', () => {
    const doctorReport = { liveDeepSeek: { configured: true, model: 'deepseek-v4-flash', latencyMs: 1 } }
    expect(resolveLiveDoctorModel(doctorReport, 'deepseek-v4-flash')).toBe('deepseek-v4-flash')
    expect(() => resolveLiveDoctorModel(doctorReport, 'another-model')).toThrow('LIVE_WEB_DOCTOR_MODEL_MISMATCH')
    expect(() => resolveLiveDoctorModel({}, 'deepseek-v4-flash')).toThrow('LIVE_WEB_DOCTOR_FAILED')
  })

  test('scans the full archived source while exposing only input, chat, and request text to the blind task', async () => {
    const archive = await temporaryArchive()
    await mkdir(path.join(archive, 'input'), { recursive: true })
    await mkdir(path.join(archive, 'work'), { recursive: true })
    await writeFile(path.join(archive, 'input', 'data.csv'), 'value\n1\n', 'utf8')
    await writeFile(path.join(archive, 'chat.md'), 'Summarise the supplied measurements.', 'utf8')
    await writeFile(path.join(archive, 'request.txt'), 'Create a concise quality summary.', 'utf8')
    await writeFile(path.join(archive, 'work', 'original-answer.md'), 'Do not expose this.', 'utf8')

    const inspected = await inspectArchivedProject(archive)

    expect(inspected.manifest.entries.map(entry => Object.keys(entry).sort())).toEqual([
      ['path', 'sha256', 'size'], ['path', 'sha256', 'size'], ['path', 'sha256', 'size'], ['path', 'sha256', 'size'],
    ])
    expect(inspected.scope).toEqual(['chat.md', 'input', 'request.txt'])
    expect(inspected).not.toHaveProperty('metadata')
    expect(inspected.manifest.entries.some(entry => entry.path.startsWith('work/'))).toBe(true)
    const blindCopy = `${archive}-blind-copy`
    temporaryRoots.push(blindCopy)
    await copyBlindScope(archive, blindCopy, inspected.scope)
    await expect(access(path.join(blindCopy, 'input', 'data.csv'))).resolves.toBeUndefined()
    await expect(access(path.join(blindCopy, 'chat.md'))).resolves.toBeUndefined()
    await expect(access(path.join(blindCopy, 'request.txt'))).resolves.toBeUndefined()
    await expect(access(path.join(blindCopy, 'task.json'))).rejects.toBeDefined()
    await expect(access(path.join(blindCopy, 'metadata.json'))).rejects.toBeDefined()
    await expect(access(path.join(blindCopy, 'work', 'original-answer.md'))).rejects.toBeDefined()
    await expect(sourceManifest(archive)).resolves.toEqual(inspected.manifest)

    for (const forbiddenName of ['task.json', 'metadata.json']) {
      const forbiddenMetadata = await temporaryArchive()
      await mkdir(path.join(forbiddenMetadata, 'input'), { recursive: true })
      await writeFile(path.join(forbiddenMetadata, 'input', 'data.csv'), 'value\n1\n', 'utf8')
      await writeFile(path.join(forbiddenMetadata, 'chat.md'), 'Describe the measurements.', 'utf8')
      await writeFile(path.join(forbiddenMetadata, forbiddenName), '{"title":"analysis"}', 'utf8')
      await expect(inspectArchivedProject(forbiddenMetadata)).rejects.toThrow('LIVE_WEB_SOURCE_METADATA_DENIED')
    }
  })

  test('accepts a standard archive whose chat record is already nested under input', async () => {
    const archive = await temporaryArchive()
    await mkdir(path.join(archive, 'input', '初始文件'), { recursive: true })
    await writeFile(path.join(archive, 'input', 'data.csv'), 'value\n1\n', 'utf8')
    await writeFile(path.join(archive, 'input', '初始文件', '聊天记录.txt'), '请分析 input 内的数据。', 'utf8')

    const inspected = await inspectArchivedProject(archive)

    expect(inspected.scope).toEqual(['input'])
  })

  test('prepares a non-surface task using only the already blind-copied input and context scope', async () => {
    const archive = await temporaryArchive()
    await mkdir(path.join(archive, 'input'), { recursive: true })
    await mkdir(path.join(archive, 'work'), { recursive: true })
    await writeFile(path.join(archive, 'input', 'source.csv'), 'value\n2\n', 'utf8')
    await writeFile(path.join(archive, 'input', '.gitkeep'), '', 'utf8')
    await writeFile(path.join(archive, 'chat.md'), 'Analyse the source data.', 'utf8')
    await writeFile(path.join(archive, 'request.txt'), 'Prepare a concise report.', 'utf8')
    await writeFile(path.join(archive, 'work', 'prior-output.md'), 'Do not inherit this.', 'utf8')
    const blindRoot = `${archive}-blind-source`
    const runRoot = `${archive}-run`
    temporaryRoots.push(blindRoot, runRoot)

    const inspected = await inspectArchivedProject(archive)
    await copyBlindScope(archive, blindRoot, inspected.scope)
    const task = await prepareBlindTask(runRoot, blindRoot, createLiveWebDeadline(Date.now(), 60_000))

    await expect(readFile(path.join(task.taskRoot, 'input', 'source.csv'), 'utf8')).resolves.toBe('value\n2\n')
    await expect(readFile(path.join(task.taskRoot, 'input', 'context', 'chat.md'), 'utf8')).resolves.toBe('Analyse the source data.')
    await expect(readFile(path.join(task.taskRoot, 'input', 'context', 'request.txt'), 'utf8')).resolves.toBe('Prepare a concise report.')
    await expect(access(path.join(task.taskRoot, 'input', 'context', 'work', 'prior-output.md'))).rejects.toBeDefined()
    await expect(access(path.join(task.taskRoot, 'input', 'context', 'task.json'))).rejects.toBeDefined()
    await expect(access(path.join(task.taskRoot, 'input', 'context', 'metadata.json'))).rejects.toBeDefined()
  })

  test('applies the shared deadline before source walking, Office inspection, and blind copying', async () => {
    const archive = await temporaryArchive()
    await mkdir(path.join(archive, 'input'), { recursive: true })
    await writeFile(path.join(archive, 'input', 'data.csv'), 'value\n1\n', 'utf8')
    await writeFile(path.join(archive, 'chat.md'), 'Describe the measurements.', 'utf8')
    const expiredDeadline = Date.now() - 1

    await expect(inspectArchivedProject(archive, expiredDeadline)).rejects.toThrow('LIVE_WEB_TOTAL_TIMEOUT')

    const inspection = await inspectArchivedProject(archive)
    const blindCopy = `${archive}-deadline-copy`
    temporaryRoots.push(blindCopy)
    const originalNow = Date.now
    let calls = 0
    Date.now = () => ++calls <= 10 ? 0 : 1_001
    try {
      await expect(copyBlindScope(archive, blindCopy, inspection.scope, 1_000))
        .rejects.toThrow('LIVE_WEB_TOTAL_TIMEOUT')
    } finally {
      Date.now = originalNow
    }
    await expect(access(blindCopy)).rejects.toBeDefined()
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

    const officeRelationship = await temporaryArchive()
    await mkdir(path.join(officeRelationship, 'input'), { recursive: true })
    await writeFile(path.join(officeRelationship, 'input', 'notes.docx'), storedOfficeDocument(
      'word/_rels/document.xml.rels',
      '<Relationship Target="mailto:contact@example.test"/>',
    ))
    await expect(inspectArchivedProject(officeRelationship)).rejects.toThrow('LIVE_WEB_SOURCE_PII_SUSPECTED')

    const genericCredential = await temporaryArchive()
    await mkdir(path.join(genericCredential, 'input'), { recursive: true })
    const genericName = ['service', 'token'].join('_')
    const genericValue = ['opaque', 'fixture', 'value'].join('-')
    await writeFile(path.join(genericCredential, 'input', 'config.txt'), `${genericName}=${genericValue}`, 'utf8')
    await expect(inspectArchivedProject(genericCredential)).rejects.toThrow('LIVE_WEB_SOURCE_CREDENTIALS_DETECTED')

    const sensitivePath = await temporaryArchive()
    await mkdir(path.join(sensitivePath, 'input'), { recursive: true })
    await writeFile(path.join(sensitivePath, 'input', 'data.csv'), 'value\n1\n', 'utf8')
    await writeFile(path.join(sensitivePath, 'chat-contact@example.test.md'), 'no direct identifiers in content', 'utf8')
    await expect(inspectArchivedProject(sensitivePath)).rejects.toThrow('LIVE_WEB_SOURCE_PII_SUSPECTED')
  })

  test('does not delete any session data without an official evidence-to-root mapping', async () => {
    const root = await temporaryArchive()
    const sessions = path.join(root, 'sessions')
    await mkdir(path.join(sessions, 'existing', 'nested'), { recursive: true })
    await writeFile(path.join(sessions, 'existing', 'nested', 'keep.jsonl'), '{}\n', 'utf8')

    await mkdir(path.join(sessions, 'owned', 'attachments'), { recursive: true })
    await writeFile(path.join(sessions, 'owned', 'session.jsonl'), '{}\n', 'utf8')
    await writeFile(path.join(sessions, 'owned', 'attachments', 'payload.bin'), 'owned', 'utf8')
    await mkdir(path.join(sessions, 'foreign', 'attachments'), { recursive: true })
    await writeFile(path.join(sessions, 'foreign', 'session.jsonl'), '{}\n', 'utf8')
    await writeFile(path.join(sessions, 'foreign', 'attachments', 'payload.bin'), 'foreign', 'utf8')

    await expect(access(path.join(sessions, 'existing', 'nested', 'keep.jsonl'))).resolves.toBeUndefined()
    await expect(access(path.join(sessions, 'owned', 'session.jsonl'))).resolves.toBeUndefined()
    await expect(access(path.join(sessions, 'foreign', 'session.jsonl'))).resolves.toBeUndefined()
    expect(sessionCleanupBlocked()).toEqual({
      outcome: 'blocked', code: 'LIVE_WEB_SESSION_CLEANUP_BLOCKED',
    })
  })

  test('rejects IP identifiers in archived CSV and encoded Office XML before model setup', async () => {
    for (const [name, contents] of [
      ['data.csv', Buffer.from('score,address\n3,192.0.2.12\n')],
      ['data.xlsx', storedOfficeDocument('xl/sharedStrings.xml', '<t>192&#46;0.2.12</t>')],
      ['notes.docx', storedOfficeDocument('word/_rels/document.xml.rels', '<Relationship Target="http://[2001:db8::1]/"/>')],
    ] as const) {
      const archive = await temporaryArchive()
      await mkdir(path.join(archive, 'input'))
      await writeFile(path.join(archive, 'input', name), contents)
      await expect(inspectArchivedProject(archive)).rejects.toThrow('LIVE_WEB_SOURCE_PII_SUSPECTED')
    }
  })

  test('waits for the owned Web child close event and reports cleanup timeout instead of silently succeeding', async () => {
    const closed = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      killed: false,
      kill() {
        this.killed = true
        setTimeout(() => {
          this.exitCode = 0
          this.emit('close', 0)
        }, 1)
        return true
      },
    })
    await expect(stopOwnedProcess(closed, 100)).resolves.toBeUndefined()
    expect(closed.killed).toBe(true)

    const stalled = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      killed: false,
      kill() { this.killed = true; return true },
    })
    await expect(stopOwnedProcess(stalled, 1)).rejects.toThrow('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED')
  })

  test('removes the owned Profile even when the owned Web process cleanup fails', async () => {
    const root = await temporaryArchive()
    const profile = path.join(root, 'data-analysis-web')
    await mkdir(profile, { recursive: true })
    await writeFile(path.join(profile, 'package.json'), JSON.stringify({ name: '@data-analysis-agent/live-web-profile' }), 'utf8')
    const stalled = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      kill() { return true },
    })

    await expect(cleanupOwnedLiveWebResources({ child: stalled }, profile, 1))
      .rejects.toThrow('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED')
    await expect(access(profile)).rejects.toBeDefined()
  })
})


test.describe('official Web surface', () => {
  test.skip(liveWebUrl() === undefined || process.env.DA_RUN_LIVE_WEB !== '1', 'live Web runner did not explicitly opt in')

  test('runs the selected surface mode through accessible official Web controls', async ({ page }) => {
    const url = liveWebUrl()
    if (url === undefined) throw new Error('LIVE_WEB_UI_URL_INVALID')
    const consoleErrors: string[] = []
    const failedResponses: number[] = []
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.type()) })
    page.on('response', response => { if (response.status() >= 400) failedResponses.push(response.status()) })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(url)
    await expect(page.locator('body')).toBeVisible()
    const continueButton = page.getByRole('button', { name: /^(Continue|继续)$/u })
    if (await continueButton.isVisible().catch(() => false)) await continueButton.click()
    const narrowControls = page.getByRole('button')
    expect(await narrowControls.count()).toBeGreaterThan(0)
    await expect(narrowControls.first()).toBeVisible()

    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByRole('button').first()).toBeVisible()

    if (process.env.DA_LIVE_WEB_MODE === 'surface-smoke') {
      await writeUiCheckpoint('surface-ready')
      await page.getByRole('button', { name: /^(Choose workspace|选择工作区)$/u }).click()
      await writeUiCheckpoint('workspace-choose-clicked')
      await page.getByText(/^(Add workspace|添加工作区)(?:\.\.\.|…)?$/u).click()
      await writeUiCheckpoint('workspace-add-clicked')
      const directoryDialog = page.locator('[role="dialog"]:visible')
      await expect(directoryDialog).toHaveCount(1)
      await expect(directoryDialog).toBeVisible()
      await writeUiCheckpoint('workspace-dialog-visible')
      const workspaceRoot = process.env.DA_LIVE_WEB_WORKSPACE_ROOT
      if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) throw new Error('LIVE_WEB_UI_CONFIGURATION_INVALID')
      await directoryDialog.getByRole('button', { name: /^(Edit path|编辑路径)$/u }).click()
      const pathEditor = directoryDialog.getByRole('textbox', { name: /^(Edit path|编辑路径)$/u })
      await pathEditor.fill(workspaceRoot)
      await pathEditor.press('Enter')
      await writeUiCheckpoint('workspace-path-entered')
      const openButton = directoryDialog.getByRole('button', { name: /^(Open|打开)$/u })
      await expect(openButton).toBeEnabled({ timeout: 30_000 })
      await writeUiCheckpoint('workspace-open-enabled')
      await openButton.click()
      await writeUiCheckpoint('workspace-open-clicked')
      await expect(directoryDialog).toBeHidden({ timeout: 15_000 })
      await writeUiCheckpoint('workspace-open-settled')
      await scheduleNewSession(page)
      await writeUiCheckpoint('workspace-session-requested')
      await requireExactWorkspaceSession(workspaceRoot)
      await writeUiCheckpoint('workspace-session-bound')
      await expect(page.locator('textarea:visible, [contenteditable="true"]:visible')).toHaveCount(1)
      await expect(directoryDialog).toBeHidden()
      await page.reload()
      await expect(page.locator('body')).toBeVisible()
      expect(consoleErrors).toEqual([])
      expect(failedResponses).toEqual([])
      await writeUiEvidence({ schemaVersion: '1.0', surfaceReady: true, refreshed: true })
      return
    }

    const taskId = process.env.DA_LIVE_WEB_TASK_ID
    const taskRoot = process.env.DA_LIVE_WEB_TASK_ROOT
    const workspaceRoot = process.env.DA_LIVE_WEB_WORKSPACE_ROOT
    const deadline = Number(process.env.DA_LIVE_WEB_DEADLINE)
    if (typeof taskId !== 'string' || typeof taskRoot !== 'string' || !path.isAbsolute(taskRoot)
      || typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot) || !Number.isSafeInteger(deadline)) {
      throw new Error('LIVE_WEB_UI_CONFIGURATION_INVALID')
    }

    await writeUiCheckpoint('surface-ready')
    const chooseWorkspace = page.getByRole('button', { name: /^(Choose workspace|选择工作区)$/u })
    await expect(chooseWorkspace).toHaveCount(1)
    await expect(chooseWorkspace).toBeVisible()
    await chooseWorkspace.click()
    await writeUiCheckpoint('workspace-choose-clicked')
    await page.getByText(/^(Add workspace|添加工作区)(?:\.\.\.|…)?$/u).click()
    await writeUiCheckpoint('workspace-add-clicked')
    const directoryDialog = page.locator('[role="dialog"]:visible')
    await expect(directoryDialog).toHaveCount(1)
    await expect(directoryDialog).toBeVisible()
    await writeUiCheckpoint('workspace-dialog-visible')
    await directoryDialog.getByRole('button', { name: /^(Edit path|编辑路径)$/u }).click()
    const pathEditor = directoryDialog.getByRole('textbox', { name: /^(Edit path|编辑路径)$/u })
    await pathEditor.fill(workspaceRoot)
    await pathEditor.press('Enter')
    await writeUiCheckpoint('workspace-path-entered')
    const openButton = directoryDialog.getByRole('button', { name: /^(Open|打开)$/u })
    await expect(openButton).toBeEnabled({ timeout: 30_000 })
    await writeUiCheckpoint('workspace-open-enabled')
    await openButton.click()
    await writeUiCheckpoint('workspace-open-clicked')
    await expect(directoryDialog).toBeHidden({ timeout: 15_000 })
    await writeUiCheckpoint('workspace-open-settled')
    await scheduleNewSession(page)
    await writeUiCheckpoint('workspace-session-requested')
    await requireExactWorkspaceSession(workspaceRoot)
    await writeUiCheckpoint('workspace-session-bound')

    const composer = page.locator('textarea:visible, [contenteditable="true"]:visible')
    await expect(composer).toHaveCount(1)
    await expect(composer).toBeVisible()
    await writeUiCheckpoint('workspace-selected')
    await composer.fill(liveWorkflowPrompt(taskId, taskRoot))
    await page.getByRole('button', { name: /^(Send message|发送消息)$/u }).click()
    await writeUiCheckpoint('workflow-submitted')

    const stopGenerating = page.getByRole('button', { name: /^(Stop generating|停止生成)$/u })
    const approvalGroups = page.getByRole('group', { name: /^(Approval details|审批详情)$/u })
    await expect.poll(async () => (await stopGenerating.isVisible().catch(() => false)) || await approvalGroups.count() > 0, {
      timeout: Math.min(30_000, Math.max(1_000, deadline - Date.now())),
    }).toBe(true)
    await writeUiCheckpoint('workflow-active')

    let approvals = 0
    let planApprovalObserved = false
    let finalApprovalObserved = false
    let finalAbsentBeforeApproval = false
    let correctionSent = false
    let idleSince: number | undefined
    const finalRoot = path.join(taskRoot, 'output', 'final')
    while (Date.now() < deadline) {
      const groups = page.getByRole('group', { name: /^(Approval details|审批详情)$/u })
      const count = await groups.count()
      let approvalPending = false
      if (count > 0) {
        const group = groups.last()
        const reason = await group.innerText()
        if (reason.includes('Approve workflow plan version')) planApprovalObserved = true
        if (reason.includes('Publish validated candidate artifacts')) {
          finalApprovalObserved = true
          finalAbsentBeforeApproval = !(await directoryHasMaterialEntries(finalRoot))
        }
        const card = group.locator('..')
        const allow = card.getByRole('button', { name: /^(Allow once|允许一次)$/u })
        approvalPending = await allow.isEnabled().catch(() => false)
        if (approvalPending) {
          await allow.click()
          approvals += 1
          idleSince = undefined
          continue
        }
      }
      const generating = await stopGenerating.isVisible().catch(() => false)
      if (await directoryHasMaterialEntries(finalRoot) && !generating) break
      if (!generating && !approvalPending) {
        idleSince ??= Date.now()
        if (Date.now() - idleSince >= 5_000) {
          if (correctionSent) throw new Error('LIVE_WEB_AGENT_STOPPED_BEFORE_FINAL')
          await composer.fill(liveWorkflowCorrection(taskId, taskRoot))
          await page.getByRole('button', { name: /^(Send message|发送消息)$/u }).click()
          correctionSent = true
          idleSince = undefined
          await writeUiCheckpoint('workflow-correction-submitted')
          await expect.poll(async () => (await stopGenerating.isVisible().catch(() => false)) || await approvalGroups.count() > 0, {
            timeout: Math.min(30_000, Math.max(1_000, deadline - Date.now())),
          }).toBe(true)
          await writeUiCheckpoint('workflow-correction-active')
          continue
        }
      } else {
        idleSince = undefined
      }
      await page.waitForTimeout(250)
    }

    expect(await directoryHasMaterialEntries(finalRoot)).toBe(true)
    await page.reload()
    await expect(page.locator('textarea:visible, [contenteditable="true"]:visible')).toHaveCount(1)
    expect(consoleErrors).toEqual([])
    expect(failedResponses).toEqual([])
    await writeUiEvidence({
      schemaVersion: '1.0',
      ui: {
        workspaceSelected: true,
        submitted: true,
        approvals,
        planApprovalObserved,
        finalApprovalObserved,
        finalAbsentBeforeApproval,
        refreshed: true,
        skillsInjected: [...REQUIRED_LIVE_SKILLS],
      },
    })
  })
})
