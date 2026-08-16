import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type { ArtifactRecord, WorkflowEvent } from '../../packages/contracts/src/index.js'
import type { ProjectToolDefinition } from '../../packages/harness-adapter/src/index.js'
import { createDeliveryApprovalRequest, createDeliveryTool, type DeliveryPublishRequest } from '../../packages/tools/src/delivery-tool.js'
import type { ScopedWorkerRequest } from '../../packages/tools/src/worker-tool.js'
import { apply } from '../../packages/profile-data-analysis/src/index.js'
import { createOperationCatalog } from '../../packages/profile-data-analysis/src/operation-catalog.js'
import { DATA_ANALYSIS_SYSTEM_PROMPT } from '../../packages/profile-data-analysis/src/system-prompt.js'
import { CapabilityRegistry, EventStore, compileOperationPlan, project, revisePlan, type CapabilityDescriptor, type RequirementSpec } from '../../packages/workflow-core/src/index.js'
import { createTask } from '../../packages/workspace/src/scaffold.js'
import { createFakeProfileContext } from '../../packages/profile-data-analysis/tests/offline-fixture.js'


interface GoldenRequirement extends RequirementSpec {
  schemaVersion: '1.0'
}


const fixtureRoot = path.resolve('tests', 'fixtures', 'e2e', 'plugin-golden-task')
const fixedTime = '2026-08-16T08:00:00.000Z'
const roots: string[] = []
const GOLDEN_OPERATIONS = new Set([
  'enterprise.kpi', 'delivery.package', 'validation.verify', 'delivery.publish',
])


function goldenOperations() {
  return createOperationCatalog().filter(operation => GOLDEN_OPERATIONS.has(operation.operation))
}


function capabilityRegistry(): CapabilityRegistry {
  const grouped = new Map<string, CapabilityDescriptor>()
  for (const operation of goldenOperations()) {
    const current = grouped.get(operation.capability) ?? {
      id: operation.capability,
      operations: [], requiredSkills: [], accepts: [], produces: [], defaultRisks: [],
    }
    current.operations.push(operation.operation)
    current.requiredSkills.push(...operation.requiredSkills)
    current.accepts.push(...operation.accepts)
    current.produces.push(...operation.produces)
    current.defaultRisks.push(...operation.defaultRisks)
    grouped.set(operation.capability, current)
  }
  const registry = new CapabilityRegistry()
  for (const descriptor of grouped.values()) {
    registry.register({
      ...descriptor,
      operations: [...new Set(descriptor.operations)].sort(),
      requiredSkills: [...new Set(descriptor.requiredSkills)].sort(),
      accepts: [...new Set(descriptor.accepts)].sort(),
      produces: [...new Set(descriptor.produces)].sort(),
      defaultRisks: [...new Set(descriptor.defaultRisks)].sort(),
    })
  }
  return registry
}


function event(taskId: string, sequence: number, type: WorkflowEvent['type'], payload: Record<string, unknown>, stageId?: string, runId = `run-${sequence}`): WorkflowEvent {
  return {
    schemaVersion: '1.0', eventId: `event-${String(sequence).padStart(3, '0')}-${randomUUID()}`,
    taskId, runId, type, occurredAt: fixedTime, payload, ...(stageId === undefined ? {} : { stageId }),
  }
}


async function record(store: EventStore, events: WorkflowEvent[], item: WorkflowEvent): Promise<void> {
  events.push(item)
  await store.append(item)
}


function registeredTool(context: ReturnType<typeof createFakeProfileContext>, name: string): ProjectToolDefinition {
  const definition = context.tools.catalog.find(tool => tool.name === name)
  if (definition === undefined || typeof definition.execute !== 'function') {
    throw new Error(`registered tool missing: ${name}`)
  }
  return definition as unknown as ProjectToolDefinition
}


function artifactRef(artifact: ArtifactRecord): { path: string; sha256: string; mediaType?: string } {
  return {
    path: artifact.path,
    sha256: artifact.sha256,
    ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
  }
}


afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})


describe('offline DSH plugin golden path', () => {
  test('installs the plugin, creates an openable task, replans the representative route, and publishes only after exact approval', async () => {
    expect(DATA_ANALYSIS_SYSTEM_PROMPT).toContain('Agent 负责需求理解、方法选择、阶段切换和综合审校')
    expect(DATA_ANALYSIS_SYSTEM_PROMPT).toContain('Tools/Worker 只辅助高风险边界、可复算计算与文件交付')

    const fetchSpy = vi.fn(() => { throw new Error('offline golden path must not call fetch') })
    vi.stubGlobal('fetch', fetchSpy)
    const workspaceRoot = await mkdtemp(path.resolve('try', 'e2e-plugin-golden-'))
    roots.push(workspaceRoot)
    const created = await createTask({ workspaceRoot, date: '20260816', slug: 'plugin-golden', title: '插件黄金路径' })
    await cp(path.join(fixtureRoot, 'metrics.csv'), path.join(created.taskRoot, 'input', 'metrics.csv'))
    const requirement = JSON.parse(await readFile(path.join(fixtureRoot, 'requirement.json'), 'utf8')) as GoldenRequirement

    await Promise.all([
      'AGENTS.md', 'README.md', 'doc/需求清单.md', 'doc/计划清单.md', 'doc/验收标准.md',
      'input', 'work', 'output/candidate', 'output/acceptance', 'output/final', 'try',
    ].map(async required => expect(await readFileOrDirectory(path.join(created.taskRoot, required))).toBe(true)))

    const context = createFakeProfileContext()
    context.dataAnalysis.workspaceRoot = workspaceRoot
    context.dataAnalysis.pythonCommand = path.resolve('.venv', 'Scripts', 'python.exe')
    const dispose = await apply(context)
    expect(context.systemPrompt.sections.map(section => section.name)).toContain('data-analysis:workflow')
    expect(context.tools.catalog.map(tool => tool.name)).toEqual(['worker_run', 'scraping_run', 'delivery_publish'])
    expect(context.handlers.get('tools/pre-execute')).toHaveLength(1)
    expect(context.handlers.get('session/event')).toHaveLength(1)

    const missingSkills = createFakeProfileContext() as Record<string, unknown>
    delete missingSkills.skills
    await expect(apply(missingSkills)).rejects.toThrow('Required Harness capabilities are missing: skills')

    const plan = compileOperationPlan(requirement, goldenOperations())
    expect(plan.stages.map(stage => stage.operation)).toEqual([
      'enterprise.kpi', 'delivery.package', 'validation.verify', 'delivery.publish',
    ])
    const kpiStage = plan.stages[0]!

    const store = new EventStore(created.taskRoot)
    const events: WorkflowEvent[] = []
    let sequence = 1
    await record(store, events, event(requirement.taskId, sequence++, 'plan.proposed', { plan }, undefined, 'plan-v1'))
    await record(store, events, event(requirement.taskId, sequence++, 'plan.approved', { requestId: 'plan-v1', actor: 'user' }, undefined, 'plan-v1'))

    const worker = registeredTool(context, 'worker_run')
    const kpiRun = 'run-kpi'
    await record(store, events, event(requirement.taskId, sequence++, 'stage.started', {}, kpiStage.id, 'event-kpi'))
    const kpi = await worker.execute({
      taskId: requirement.taskId, schemaVersion: '1.0', taskRoot: created.taskRoot, stageId: kpiStage.id,
      runId: kpiRun, capability: 'enterprise', operation: 'enterprise.kpi',
      inputs: [{ path: 'input/metrics.csv', mediaType: 'text/csv' }], parameters: requirement.kpiParameters,
      outputDir: `work/stages/${kpiStage.id}/runs/${kpiRun}`,
      limits: { timeoutSeconds: 30, maxOutputBytes: 20_000_000 },
    } satisfies ScopedWorkerRequest, new AbortController().signal) as { status: string; artifacts: ArtifactRecord[] }
    expect(kpi.status).toBe('ok')
    for (const artifact of kpi.artifacts) await record(store, events, event(requirement.taskId, sequence++, 'artifact.published', { artifact }, kpiStage.id, 'event-kpi'))
    await record(store, events, event(requirement.taskId, sequence++, 'stage.completed', {}, kpiStage.id, 'event-kpi'))

    const enterpriseEvidence = kpi.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.enterprise-analysis+json')!
    const revised = revisePlan({
      current: plan, completedStageIds: [kpiStage.id], reason: 'failed-assumption', evidence: [artifactRef(enterpriseEvidence)],
    }, capabilityRegistry())
    await record(store, events, event(requirement.taskId, sequence++, 'plan.revised', { plan: revised }, undefined, 'plan-v2'))
    await record(store, events, event(requirement.taskId, sequence++, 'plan.approved', { requestId: 'plan-v2', actor: 'user' }, undefined, 'plan-v2'))
    expect(project(events).planVersion).toBe(2)
    expect(project(events).stages[kpiStage.id]?.status).toBe('completed')

    const packageStage = revised.stages.find(stage => stage.operation === 'delivery.package')!
    const packageRun = 'run-delivery'
    const analysis = kpi.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.enterprise-analysis+json')!
    const metricTable = kpi.artifacts.find(artifact => artifact.mediaType === 'text/csv')!
    const packageParameters = structuredClone(requirement.deliveryParameters) as { sections: Array<{ sourceArtifacts: string[] }> }
    for (const section of packageParameters.sections) {
      section.sourceArtifacts = section.sourceArtifacts.map(source => source.endsWith('/analysis.json') ? analysis.path : metricTable.path)
    }
    await record(store, events, event(requirement.taskId, sequence++, 'stage.started', {}, packageStage.id, 'event-package'))
    const packageResponse = await worker.execute({
      taskId: requirement.taskId, schemaVersion: '1.0', taskRoot: created.taskRoot, stageId: packageStage.id,
      runId: packageRun, capability: 'delivery', operation: 'delivery.package',
      inputs: [artifactRef(analysis), artifactRef(metricTable)], parameters: packageParameters,
      outputDir: `output/candidate/${packageRun}`,
      limits: { timeoutSeconds: 30, maxOutputBytes: 20_000_000 },
    } satisfies ScopedWorkerRequest, new AbortController().signal) as { status: string; artifacts: ArtifactRecord[] }
    expect(packageResponse.status, JSON.stringify(packageResponse)).toBe('ok')
    for (const artifact of packageResponse.artifacts) await record(store, events, event(requirement.taskId, sequence++, 'artifact.published', { artifact }, packageStage.id, 'event-package'))
    await record(store, events, event(requirement.taskId, sequence++, 'stage.completed', {}, packageStage.id, 'event-package'))

    const validationStage = revised.stages.find(stage => stage.operation === 'validation.verify')!
    const manifest = packageResponse.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.candidate-manifest+json')!
    await record(store, events, event(requirement.taskId, sequence++, 'stage.started', {}, validationStage.id, 'event-validation'))
    const validationResponse = await worker.execute({
      taskId: requirement.taskId, schemaVersion: '1.0', taskRoot: created.taskRoot, stageId: validationStage.id,
      runId: packageRun, capability: 'validation', operation: 'validation.verify', inputs: [artifactRef(manifest)],
      parameters: { planVersion: 2 }, outputDir: 'output/acceptance',
      limits: { timeoutSeconds: 30, maxOutputBytes: 20_000_000 },
    } satisfies ScopedWorkerRequest, new AbortController().signal) as { status: string; artifacts: ArtifactRecord[] }
    expect(validationResponse.status, JSON.stringify(validationResponse)).toBe('ok')
    const validation = validationResponse.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.validation+json')!
    await record(store, events, event(requirement.taskId, sequence++, 'artifact.published', { artifact: validation }, validationStage.id, 'event-validation'))
    await record(store, events, event(requirement.taskId, sequence++, 'stage.completed', {}, validationStage.id, 'event-validation'))

    const publishStage = revised.stages.find(stage => stage.operation === 'delivery.publish')!
    const publishRun = 'event-publish'
    await record(store, events, event(requirement.taskId, sequence++, 'stage.started', {}, publishStage.id, publishRun))

    const request: DeliveryPublishRequest = {
      taskId: requirement.taskId, taskRoot: created.taskRoot, stageId: publishStage.id, runId: packageRun,
      artifacts: packageResponse.artifacts.map(artifactRef),
    }
    const beforeApproval = createDeliveryTool({ taskRootFor: () => created.taskRoot, getState: async () => project(events), now: () => fixedTime })
    await expect(beforeApproval.execute(request, new AbortController().signal)).rejects.toMatchObject({ code: 'DELIVERY_APPROVAL_REQUIRED' })
    await expect(readFile(path.join(created.taskRoot, 'output', 'final', 'v001', 'report.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

    const approval = createDeliveryApprovalRequest(request)
    await record(store, events, event(requirement.taskId, sequence++, 'tool.requested', { requestId: approval.id }, publishStage.id, publishRun))
    await record(store, events, event(requirement.taskId, sequence++, 'delivery.approved', { requestId: approval.id, actor: 'user', requestDigest: approval.requestDigest }, publishStage.id, publishRun))
    expect(project(events).approvals[approval.id]?.requestDigest).toBe(approval.requestDigest)
    const result = await createDeliveryTool({ taskRootFor: () => created.taskRoot, getState: async () => project(events), now: () => fixedTime }).execute(request, new AbortController().signal)
    for (const artifact of result.published) await record(store, events, event(requirement.taskId, sequence++, 'artifact.published', { artifact }, publishStage.id, publishRun))
    await record(store, events, event(requirement.taskId, sequence++, 'stage.completed', {}, publishStage.id, publishRun))

    const replayed = []
    for await (const item of store.read(requirement.taskId)) replayed.push(item)
    expect(project(replayed)).toEqual(project(events))
    expect(replayed.map(item => item.type)).toContain('plan.revised')
    expect(project(replayed).planVersion).toBe(2)
    expect(project(replayed).stages[publishStage.id]?.status).toBe('completed')
    await expect(stat(path.join(created.taskRoot, 'output', 'final', 'v001', 'report.docx'))).resolves.toMatchObject({ size: expect.any(Number) })
    expect(fetchSpy).not.toHaveBeenCalled()
    dispose()
    expect(context.tools.catalog).toEqual([])
    expect(context.tools.guards).toEqual([])
    expect(context.handlers.get('tools/pre-execute')).toEqual([])
    expect(context.handlers.get('tools/result')).toEqual([])
    expect(context.handlers.get('session/event')).toEqual([])
    expect(context.systemPrompt.sections).toEqual([])
  }, 30_000)
})


async function readFileOrDirectory(candidate: string): Promise<boolean> {
  try {
    await readFile(candidate)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EISDIR') throw error
    return true
  }
}
