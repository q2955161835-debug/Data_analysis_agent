import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type { ArtifactRecord, WorkflowEvent } from '../../packages/contracts/src/index.js'
import { createDeliveryApprovalRequest, createDeliveryTool, type DeliveryPublishRequest } from '../../packages/tools/src/delivery-tool.js'
import { apply } from '../../packages/profile-data-analysis/src/index.js'
import { createOperationCatalog } from '../../packages/profile-data-analysis/src/operation-catalog.js'
import { DATA_ANALYSIS_SYSTEM_PROMPT } from '../../packages/profile-data-analysis/src/system-prompt.js'
import { CapabilityRegistry, EventStore, compileOperationPlan, project, revisePlan, type CapabilityDescriptor, type RequirementSpec, type WorkflowPlan, type WorkflowState } from '../../packages/workflow-core/src/index.js'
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


function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}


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


async function writeArtifact(taskRoot: string, relativePath: string, content: string, mediaType: string): Promise<ArtifactRecord> {
  const absolute = path.join(taskRoot, ...relativePath.split('/'))
  await mkdir(path.dirname(absolute), { recursive: true })
  await writeFile(absolute, content, 'utf8')
  return { path: relativePath, sha256: sha256(content), bytes: Buffer.byteLength(content), mediaType, createdAt: fixedTime }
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
    const dispose = await apply(context)
    expect(context.systemPrompt.sections.map(section => section.name)).toContain('data-analysis:workflow')
    expect(context.tools.catalog.map(tool => tool.name)).toEqual(['worker_run', 'scraping_run', 'delivery_publish'])
    expect(context.handlers.get('tools/pre-execute')).toHaveLength(1)
    expect(context.handlers.get('session/event')).toHaveLength(1)
    dispose()
    expect(context.tools.catalog).toEqual([])

    const missingSkills = createFakeProfileContext() as Record<string, unknown>
    delete missingSkills.skills
    await expect(apply(missingSkills)).rejects.toThrow('Required Harness capabilities are missing: skills')

    const plan = compileOperationPlan(requirement, goldenOperations())
    expect(plan.stages.map(stage => stage.operation)).toEqual([
      'enterprise.kpi', 'delivery.package', 'validation.verify', 'delivery.publish',
    ])
    const kpiStage = plan.stages[0]!
    const revised = revisePlan({
      current: plan,
      completedStageIds: [kpiStage.id],
      reason: 'failed-assumption',
      evidence: [kpiStage.outputs.find(output => output.mediaType === 'application/vnd.da.enterprise-analysis+json')!],
    }, capabilityRegistry())
    expect(revised.planVersion).toBe(2)
    expect(revised.stages.find(stage => stage.id === kpiStage.id)).toEqual(kpiStage)

    const store = new EventStore(created.taskRoot)
    const events: WorkflowEvent[] = []
    let sequence = 1
    await record(store, events, event(requirement.taskId, sequence++, 'plan.proposed', { plan }, undefined, 'plan-v1'))
    await record(store, events, event(requirement.taskId, sequence++, 'plan.approved', { requestId: 'plan-v1', actor: 'user' }, undefined, 'plan-v1'))
    for (const stage of plan.stages.slice(0, 3)) {
      const runId = `run-${stage.id}`
      await record(store, events, event(requirement.taskId, sequence++, 'stage.started', {}, stage.id, runId))
      await record(store, events, event(requirement.taskId, sequence++, 'stage.completed', {}, stage.id, runId))
    }
    const publishStage = plan.stages.at(-1)!
    const report = await writeArtifact(created.taskRoot, 'output/candidate/run-kpi/report.txt', 'worker-generated candidate\n', 'text/plain')
    const manifestContent = `${JSON.stringify({ schemaVersion: '1.0', runId: 'run-kpi', artifacts: [{ ...report, sourceArtifacts: [], generatorVersion: '0.1.0' }] })}\n`
    const manifest = await writeArtifact(created.taskRoot, 'output/candidate/run-kpi/manifest.json', manifestContent, 'application/vnd.da.candidate-manifest+json')
    const validationContent = `${JSON.stringify({ schemaVersion: '1.0', status: 'passed', candidateManifestSha256: manifest.sha256, checks: [], planVersion: 1, validatorVersion: '0.1.0', validatedAt: fixedTime })}\n`
    const validation = await writeArtifact(created.taskRoot, 'output/acceptance/validation.json', validationContent, 'application/vnd.da.validation+json')
    const publishRun = 'run-publish'
    await record(store, events, event(requirement.taskId, sequence++, 'stage.started', {}, publishStage.id, publishRun))
    await record(store, events, event(requirement.taskId, sequence++, 'artifact.published', { artifact: validation }, publishStage.id, publishRun))

    const request: DeliveryPublishRequest = {
      taskId: requirement.taskId, taskRoot: created.taskRoot, stageId: publishStage.id, runId: 'run-kpi',
      artifacts: [report, manifest].map(({ path: artifactPath, sha256: artifactSha256, mediaType }) => ({
        path: artifactPath, sha256: artifactSha256, mediaType,
      })),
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
    expect(project(replayed).stages[publishStage.id]?.status).toBe('completed')
    await expect(readFile(path.join(created.taskRoot, 'output', 'final', 'v001', 'report.txt'), 'utf8')).resolves.toBe('worker-generated candidate\n')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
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
