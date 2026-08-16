import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type {
  ArtifactRecord,
  WorkerResponse,
  WorkflowEvent,
  WorkflowPlan,
} from '../../packages/contracts/src/index.js'
import type {
  HarnessBridge,
  ProjectToolCall,
  ProjectToolDefinition,
} from '../../packages/harness-adapter/src/index.js'
import { createPolicyEngine } from '../../packages/policies/src/index.js'
import { createDataAnalysisCapabilities } from '../../packages/profile-data-analysis/src/index.js'
import {
  CORE_SKILL_NAMES,
  installSkillsRuntimePlugin,
} from '../../packages/skills-runtime/src/index.js'
import {
  installDataAnalysisTools,
  type DeliveryPublishRequest,
  type ScopedWorkerRequest,
  type WorkerExecutor,
} from '../../packages/tools/src/index.js'
import {
  CapabilityRegistry,
  EventStore,
  PlanStore,
  compilePlan,
  nextRunnableStages,
  project,
  revisePlan,
  type RequirementSpec,
  type WorkflowState,
} from '../../packages/workflow-core/src/index.js'


interface ReplayAction {
  tool: 'worker_run' | 'scraping_run' | 'delivery_publish'
  operation: string
  status: 'ok' | 'error'
  errorCode?: string
}


interface CrossDomainFixture {
  schemaVersion: '1.0'
  taskId: string
  requirement: Omit<RequirementSpec, 'taskId'>
  candidate: {
    version: string
    reportPath: string
    manifestPath: string
    report: string
  }
  offlineReplay: ReplayAction[]
}


const fixturePath = path.resolve('tests', 'fixtures', 'workflow', 'cross-domain-task.json')
const testWorkspacePrefix = path.resolve('try', 'e2e-offline-adaptive-workflow-')
const fixedTime = '2026-08-16T06:00:00.000Z'
const validationPath = 'output/acceptance/validation.json'


function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}


async function loadFixture(): Promise<CrossDomainFixture> {
  return JSON.parse(await readFile(fixturePath, 'utf8')) as CrossDomainFixture
}


async function writeArtifact(
  taskRoot: string,
  relativePath: string,
  contents: string,
  mediaType: string,
): Promise<ArtifactRecord> {
  const absolute = path.join(taskRoot, ...relativePath.split('/'))
  await mkdir(path.dirname(absolute), { recursive: true })
  await writeFile(absolute, contents, 'utf8')
  return {
    path: relativePath,
    sha256: sha256(contents),
    bytes: Buffer.byteLength(contents),
    mediaType,
    createdAt: fixedTime,
  }
}


function declaredOutputs(request: ScopedWorkerRequest): Array<{ path: string; mediaType: string }> {
  const value = request.parameters.declaredOutputs
  if (!Array.isArray(value)) throw new TypeError('offline replay requires declaredOutputs')
  return value.map((output) => {
    if (
      typeof output !== 'object'
      || output === null
      || typeof (output as Record<string, unknown>).path !== 'string'
      || typeof (output as Record<string, unknown>).mediaType !== 'string'
    ) {
      throw new TypeError('offline replay received an invalid declared output')
    }
    return output as { path: string; mediaType: string }
  })
}


function createOfflineBridge(): {
  bridge: HarnessBridge
  definitions: Map<string, ProjectToolDefinition>
  notifyToolResult(call: ProjectToolCall, result: unknown): void
} {
  const definitions = new Map<string, ProjectToolDefinition>()
  const resultListeners = new Set<(call: ProjectToolCall, result: unknown) => void>()
  const bridge: HarnessBridge = {
    capabilities: {
      version: '0.1.0-rc.6',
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
    },
    registerTool(definition) {
      definitions.set(definition.name, definition)
      return () => { definitions.delete(definition.name) }
    },
    addMonotonicToolGuard: () => () => {},
    addToolPolicy: () => () => {},
    observeToolResult(listener) {
      resultListeners.add(listener)
      return () => { resultListeners.delete(listener) }
    },
    observeSessionEvent: () => () => {},
    listSkills: async () => CORE_SKILL_NAMES.map(name => ({ name, description: `offline ${name}` })),
    async loadSkill(name) {
      if (!CORE_SKILL_NAMES.includes(name as typeof CORE_SKILL_NAMES[number])) {
        throw new Error(`unknown offline skill: ${name}`)
      }
      return {
        name,
        description: `offline ${name}`,
        content: await readFile(path.resolve('skills', 'core', name, 'SKILL.md'), 'utf8'),
      }
    },
    requestApproval: async () => 'approved',
    forkSession: async () => {},
  }
  return {
    bridge,
    definitions,
    notifyToolResult(call, result) {
      for (const listener of resultListeners) listener(call, result)
    },
  }
}


let activeTestWorkspaceRoot: string | undefined


afterEach(async () => {
  vi.unstubAllGlobals()
  if (activeTestWorkspaceRoot !== undefined) {
    await rm(activeTestWorkspaceRoot, { recursive: true, force: true })
    activeTestWorkspaceRoot = undefined
  }
})


describe('offline adaptive cross-domain workflow', () => {
  test('replans after quality failure and publishes only validated, exactly approved output', async () => {
    const fixture = await loadFixture()
    const fetchSpy = vi.fn(() => {
      throw new Error('offline E2E must not call fetch')
    })
    vi.stubGlobal('fetch', fetchSpy)
    await mkdir(path.dirname(testWorkspacePrefix), { recursive: true })
    const testWorkspaceRoot = await mkdtemp(testWorkspacePrefix)
    activeTestWorkspaceRoot = testWorkspaceRoot
    const taskRoot = path.join(testWorkspaceRoot, 'tasks', fixture.taskId)
    await mkdir(path.join(taskRoot, 'input'), { recursive: true })
    await mkdir(path.join(taskRoot, 'work'), { recursive: true })
    await writeFile(
      path.join(taskRoot, 'input', 'acquisition-request.json'),
      `${JSON.stringify({ source: 'offline-replay', network: false })}\n`,
      'utf8',
    )

    const report = await writeArtifact(
      taskRoot,
      fixture.candidate.reportPath,
      fixture.candidate.report,
      'application/vnd.da.final-artifact',
    )
    const manifestContents = `${JSON.stringify({
      schemaVersion: '1.0',
      candidateVersion: fixture.candidate.version,
      files: [{
        path: report.path,
        sha256: report.sha256,
        bytes: report.bytes,
        mediaType: report.mediaType,
      }],
    })}\n`
    const manifest = await writeArtifact(
      taskRoot,
      fixture.candidate.manifestPath,
      manifestContents,
      'application/vnd.da.candidate-manifest+json',
    )

    const capabilities = createDataAnalysisCapabilities()
    const registry = new CapabilityRegistry()
    for (const capability of capabilities) registry.register(capability)
    const requirement: RequirementSpec = { taskId: fixture.taskId, ...fixture.requirement }
    let currentPlan = compilePlan(requirement, capabilities)
    expect(currentPlan.stages.map(stage => stage.capability)).toEqual([
      'acquisition', 'quality', 'statistics', 'enterprise', 'validation', 'delivery',
    ])

    const eventStore = new EventStore(taskRoot)
    const planStore = new PlanStore(taskRoot)
    await planStore.append(currentPlan, 'offline replay initial plan')
    let eventSequence = 0
    let currentState: WorkflowState

    const readEvents = async (): Promise<WorkflowEvent[]> => {
      const events: WorkflowEvent[] = []
      for await (const event of eventStore.read(fixture.taskId)) events.push(event)
      return events
    }
    const replay = async (): Promise<WorkflowState> => project(await readEvents())
    const append = async (
      type: WorkflowEvent['type'],
      payload: Record<string, unknown>,
      stageId?: string,
      runId = 'orchestrator',
    ): Promise<void> => {
      eventSequence += 1
      await eventStore.append({
        schemaVersion: '1.0',
        eventId: `evt-${String(eventSequence).padStart(3, '0')}`,
        taskId: fixture.taskId,
        runId,
        ...(stageId === undefined ? {} : { stageId }),
        type,
        occurredAt: fixedTime,
        payload,
      })
      currentState = await replay()
    }

    await append('plan.proposed', { plan: currentPlan }, undefined, 'plan-v1')
    expect(nextRunnableStages(currentPlan, currentState!)).toEqual([])
    await append('plan.approved', { requestId: 'approval-plan-v1', actor: 'user' }, undefined, 'plan-v1')
    await append('artifact.published', { artifact: report }, undefined, 'fixture-input')
    await append('artifact.published', { artifact: manifest }, undefined, 'fixture-input')

    let replayCursor = 0
    const consumeReplay = (tool: ReplayAction['tool'], operation: string): ReplayAction => {
      const action = fixture.offlineReplay[replayCursor]
      expect(action, `missing replay action ${replayCursor}`).toBeDefined()
      expect(action).toMatchObject({ tool, operation })
      replayCursor += 1
      return action!
    }

    const executeWorker: WorkerExecutor = async (request) => {
      const tool = request.capability === 'acquisition' ? 'scraping_run' : 'worker_run'
      const action = consumeReplay(tool, request.operation)
      if (action.status === 'error') {
        return {
          schemaVersion: '1.0', status: 'error', artifacts: [], warnings: [],
          error: {
            code: action.errorCode ?? 'OFFLINE_REPLAY_FAILED',
            message: 'offline replay injected a quality failure',
            retryable: true,
          },
          metrics: { elapsedMs: 1 },
        }
      }

      const artifacts: ArtifactRecord[] = []
      for (const output of declaredOutputs(request)) {
        artifacts.push(await writeArtifact(
          taskRoot,
          output.path,
          `${JSON.stringify({
            schemaVersion: '1.0', capability: request.capability, operation: request.operation,
            runId: request.runId,
          })}\n`,
          output.mediaType,
        ))
      }
      if (request.capability === 'validation') {
        artifacts.push(await writeArtifact(
          taskRoot,
          validationPath,
          `${JSON.stringify({
            schemaVersion: '1.0', status: 'pass', candidateManifestSha256: manifest.sha256,
            checks: [{ checkId: 'offline-replay', status: 'pass' }],
          })}\n`,
          'application/vnd.da.validation+json',
        ))
      }
      return {
        schemaVersion: '1.0', status: 'ok', artifacts, warnings: [],
        metrics: { elapsedMs: 1, rowsRead: 12, rowsWritten: 12 },
      }
    }

    const offline = createOfflineBridge()
    const taskRootFor = (taskId: string): string => {
      if (taskId !== fixture.taskId) throw new Error('unexpected task boundary')
      return taskRoot
    }
    const getState = async (): Promise<WorkflowState> => replay()
    const disposeTools = installDataAnalysisTools(offline.bridge, { executeWorker, taskRootFor, getState })
    const installedSkills = installSkillsRuntimePlugin(offline.bridge, {
      cwd: path.resolve('.'),
      coreRoot: path.resolve('skills', 'core'),
      provenancePath: path.resolve('skills', 'core', 'provenance.json'),
      taskRootFor,
      availableTools: [
        'worker_run', 'scraping_run', 'delivery_publish',
        'workspace_create', 'workflow_plan', 'artifact_read',
      ],
      allowedRiskClasses: ['read', 'network', 'write', 'destructive', 'external_code'],
      now: () => fixedTime,
    })
    expect(offline.definitions.size).toBe(3)
    expect((await installedSkills.runtime.catalog()).map(skill => skill.name)).toEqual(
      [...CORE_SKILL_NAMES].sort((left, right) => left.localeCompare(right)),
    )

    const policy = createPolicyEngine({
      taskId: fixture.taskId,
      taskRoot,
      getState: () => currentState!,
    })
    const authorize = async (call: ProjectToolCall, delivery = false): Promise<void> => {
      const decision = policy.evaluate(call)
      expect(decision.kind).toBe('ask')
      if (decision.kind !== 'ask') throw new Error('offline replay expected an approval request')
      const request = policy.lastRequest(decision.requestId)
      expect(request).toBeDefined()
      await append('tool.requested', { requestId: request!.id }, call.stageId, call.runId)
      await append(delivery ? 'delivery.approved' : 'tool.approved', {
        requestId: request!.id,
        actor: 'user',
        requestDigest: request!.requestDigest,
      }, call.stageId, call.runId)
      expect(policy.evaluate(call)).toEqual({ kind: 'allow' })
    }

    const runWorkerStage = async (
      stageCapability: string,
      runId: string,
    ): Promise<WorkerResponse> => {
      const stage = currentPlan.stages.find(candidate => candidate.capability === stageCapability)
      if (stage === undefined) throw new Error(`stage not found: ${stageCapability}`)
      expect(nextRunnableStages(currentPlan, currentState!).map(candidate => candidate.id)).toContain(stage.id)
      await append('stage.started', {}, stage.id, runId)
      for (const skill of stage.skills) {
        await installedSkills.runtime.activate({
          name: skill,
          taskId: fixture.taskId,
          stageId: stage.id,
          reason: `offline replay ${stage.operation}`,
        })
      }
      const args: ScopedWorkerRequest = {
        taskId: fixture.taskId,
        schemaVersion: '1.0',
        taskRoot,
        stageId: stage.id,
        runId,
        capability: stage.capability,
        operation: stage.operation,
        inputs: stage.inputs,
        parameters: {
          declaredOutputs: stage.outputs,
          ...(stage.capability === 'acquisition'
            ? { url: 'https://offline.invalid/public-dataset', offlineReplay: true }
            : {}),
        },
        outputDir: `work/stages/${stage.id}/runs/${runId}`,
        limits: { timeoutSeconds: 5, maxOutputBytes: 1024 * 1024 },
      }
      const toolName = stage.capability === 'acquisition' ? 'scraping_run' : 'worker_run'
      const call: ProjectToolCall = {
        toolName, args, taskId: fixture.taskId, stageId: stage.id, runId,
      }
      await authorize(call)
      const definition = offline.definitions.get(toolName)
      if (definition === undefined) throw new Error(`tool not registered: ${toolName}`)
      const response = await definition.execute(args, new AbortController().signal) as WorkerResponse
      offline.notifyToolResult(call, response)
      if (response.status === 'ok') {
        for (const artifact of response.artifacts) {
          await append('artifact.published', { artifact }, stage.id, runId)
        }
        await append('stage.completed', {}, stage.id, runId)
      } else {
        await append('stage.failed', { error: response.error }, stage.id, runId)
      }
      return response
    }

    const acquisition = await runWorkerStage('acquisition', 'run-001')
    expect(acquisition.status).toBe('ok')
    const qualityFailure = await runWorkerStage('quality', 'run-002')
    expect(qualityFailure).toMatchObject({ status: 'error', error: { code: 'QUALITY_THRESHOLD_FAILED' } })

    const acquisitionEvidence = acquisition.artifacts.find(
      artifact => artifact.mediaType === 'application/vnd.da.dataset+json',
    )
    expect(acquisitionEvidence).toBeDefined()
    const revisedPlan = revisePlan({
      current: currentPlan,
      completedStageIds: [currentPlan.stages.find(stage => stage.capability === 'acquisition')!.id],
      evidence: [acquisitionEvidence!],
      reason: 'failed-assumption',
    }, registry)
    expect(revisedPlan.stages.find(stage => stage.capability === 'quality')?.operation).toBe('quality.repair')
    await planStore.append(revisedPlan, 'quality threshold failure replay')
    await append('plan.revised', {
      plan: revisedPlan,
      retryStageIds: [revisedPlan.stages.find(stage => stage.capability === 'quality')!.id],
    }, undefined, 'plan-v2')
    currentPlan = revisedPlan
    expect(nextRunnableStages(currentPlan, currentState!)).toEqual([])
    await append('plan.approved', { requestId: 'approval-plan-v2', actor: 'user' }, undefined, 'plan-v2')

    expect((await runWorkerStage('quality', 'run-003')).status).toBe('ok')
    expect((await runWorkerStage('statistics', 'run-004')).status).toBe('ok')
    expect((await runWorkerStage('enterprise', 'run-005')).status).toBe('ok')
    expect((await runWorkerStage('validation', 'run-006')).status).toBe('ok')

    const deliveryStage = currentPlan.stages.find(stage => stage.capability === 'delivery')!
    expect(nextRunnableStages(currentPlan, currentState!).map(stage => stage.id)).toContain(deliveryStage.id)
    await append('stage.started', {}, deliveryStage.id, 'run-007')
    for (const skill of deliveryStage.skills) {
      await installedSkills.runtime.activate({
        name: skill,
        taskId: fixture.taskId,
        stageId: deliveryStage.id,
        reason: 'offline replay validated publication',
      })
    }
    consumeReplay('delivery_publish', deliveryStage.operation)
    const deliveryArgs: DeliveryPublishRequest = {
      taskId: fixture.taskId,
      taskRoot,
      stageId: deliveryStage.id,
      runId: 'run-007',
      artifacts: [
        { path: report.path, sha256: report.sha256, mediaType: report.mediaType },
        { path: manifest.path, sha256: manifest.sha256, mediaType: manifest.mediaType },
      ],
    }
    const deliveryCall: ProjectToolCall = {
      toolName: 'delivery_publish', args: deliveryArgs, taskId: fixture.taskId,
      stageId: deliveryStage.id, runId: 'run-007',
    }
    await authorize(deliveryCall, true)
    const deliveryTool = offline.definitions.get('delivery_publish')!
    const deliveryResult = await deliveryTool.execute(
      deliveryArgs,
      new AbortController().signal,
    ) as { published: ArtifactRecord[] }
    offline.notifyToolResult(deliveryCall, deliveryResult)
    for (const artifact of deliveryResult.published) {
      await append('artifact.published', { artifact }, deliveryStage.id, 'run-007')
    }
    await append('stage.completed', {}, deliveryStage.id, 'run-007')
    await installedSkills.flush()

    const events = await readEvents()
    const firstProjection = project(events)
    const secondProjection = project(events)
    expect(firstProjection).toEqual(secondProjection)
    expect(firstProjection.planVersion).toBe(2)
    expect(Object.values(firstProjection.stages).every(stage => stage.status === 'completed')).toBe(true)
    expect(firstProjection.stages[currentPlan.stages.find(stage => stage.capability === 'quality')!.id]?.attempts).toBe(2)
    expect(await planStore.history(fixture.taskId)).toHaveLength(2)
    expect(nextRunnableStages(currentPlan, firstProjection)).toEqual([])
    expect(events.map(event => event.type)).toContain('plan.revised')
    expect(events.filter(event => event.type === 'tool.requested')).toHaveLength(7)
    expect(replayCursor).toBe(fixture.offlineReplay.length)
    await expect(readFile(path.join(taskRoot, 'output', 'final', 'v1', 'report.txt'), 'utf8'))
      .resolves.toBe(fixture.candidate.report)

    const skillAudit = (await readFile(
      path.join(taskRoot, 'work', 'workflow', 'skill-activations.jsonl'),
      'utf8',
    )).trim().split('\n').map(line => JSON.parse(line) as { kind: string; skill?: { name: string } })
    const activated = new Set(skillAudit.filter(item => item.kind === 'activation').map(item => item.skill?.name))
    for (const skill of currentPlan.stages.flatMap(stage => stage.skills)) expect(activated).toContain(skill)
    expect(fetchSpy).not.toHaveBeenCalled()

    installedSkills.dispose()
    disposeTools()
  })
})
