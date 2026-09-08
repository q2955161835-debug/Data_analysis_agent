import { createHash } from 'node:crypto'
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
import { workflowEvidence } from '../../scripts/live-web.mjs'


interface GoldenRequirement extends RequirementSpec {
  schemaVersion: '1.0'
}


const fixtureRoot = path.resolve('tests', 'fixtures', 'e2e', 'plugin-golden-task')
const fixedTime = '2026-08-16T08:00:00.000Z'
const roots: string[] = []
const workerTimeoutSeconds = 30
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


async function synchronize(store: EventStore, events: WorkflowEvent[], taskId: string): Promise<void> {
  const persisted: WorkflowEvent[] = []
  for await (const item of store.read(taskId)) persisted.push(item)
  events.splice(0, events.length, ...persisted)
}


function registeredTool(context: ReturnType<typeof createFakeProfileContext>, name: string): ProjectToolDefinition {
  const definition = context.tools.catalog.find(tool => tool.name === name)
  if (definition === undefined || typeof definition.execute !== 'function') {
    throw new Error(`registered tool missing: ${name}`)
  }
  const execute = definition.execute as (args: unknown, execution: unknown) => Promise<unknown>
  return {
    ...definition,
    execute: (args: unknown, signal: AbortSignal) => execute(args, {
      name, arguments: args, agent: context.agent, callId: `golden-${name}`, signal,
    }),
  } as unknown as ProjectToolDefinition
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
    expect(DATA_ANALYSIS_SYSTEM_PROMPT).toContain('必须先调用 workflow_plan 并等待批准')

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
    context.dataAnalysis.pythonCommand = process.platform === 'win32'
      ? path.resolve('.venv', 'Scripts', 'python.exe') : path.resolve('.venv', 'bin', 'python')
    const approvalSpy = vi.spyOn(context.approval, 'request')
    const dispose = await apply(context, context.dataAnalysis)
    expect(context.systemPrompt.sections.map(section => section.name)).toContain('data-analysis:workflow')
    expect(context.tools.catalog.map(tool => tool.name)).toEqual(['workflow_plan', 'worker_run', 'scraping_run', 'delivery_publish'])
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
    const policy = context.handlers.get('tools/pre-execute')![0]!
    const executeThroughPolicy = (name: string, args: unknown) => policy(
      { name, arguments: args },
      () => registeredTool(context, name).execute(args, new AbortController().signal),
    )
    expect(await executeThroughPolicy('workflow_plan', {
      taskId: requirement.taskId, taskRoot: created.taskRoot, plan, reason: 'Initial analysis plan',
    })).toEqual({ planVersion: 1, decision: 'approved' })
    await synchronize(store, events, requirement.taskId)

    const worker = registeredTool(context, 'worker_run')
    const kpiRun = 'run-kpi'
    const beforeKpiLifecycle = events.length
    const kpi = await worker.execute({
      taskId: requirement.taskId, schemaVersion: '1.0', taskRoot: created.taskRoot, stageId: kpiStage.id,
      runId: kpiRun, capability: 'enterprise', operation: 'enterprise.kpi',
      inputs: [{ path: 'input/metrics.csv', mediaType: 'text/csv' }], parameters: requirement.kpiParameters,
      outputDir: `work/stages/${kpiStage.id}/runs/${kpiRun}`,
      limits: { timeoutSeconds: workerTimeoutSeconds, maxOutputBytes: 20_000_000 },
    } satisfies ScopedWorkerRequest, new AbortController().signal) as { status: string; artifacts: ArtifactRecord[] }
    expect(kpi.status, JSON.stringify(kpi)).toBe('ok')
    await synchronize(store, events, requirement.taskId)
    expect(events.slice(beforeKpiLifecycle).map(item => item.type)).toEqual([
      'stage.started', ...kpi.artifacts.map(() => 'artifact.published'), 'stage.completed',
    ])

    const enterpriseEvidence = kpi.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.enterprise-analysis+json')!
    const revised = revisePlan({
      current: plan, completedStageIds: [kpiStage.id], reason: 'failed-assumption', evidence: [artifactRef(enterpriseEvidence)],
    }, capabilityRegistry())
    expect(await executeThroughPolicy('workflow_plan', {
      taskId: requirement.taskId, taskRoot: created.taskRoot, plan: revised, reason: 'New enterprise evidence',
    })).toEqual({ planVersion: 2, decision: 'approved' })
    await synchronize(store, events, requirement.taskId)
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
    const packageResponse = await worker.execute({
      taskId: requirement.taskId, schemaVersion: '1.0', taskRoot: created.taskRoot, stageId: packageStage.id,
      runId: packageRun, capability: 'delivery', operation: 'delivery.package',
      inputs: [artifactRef(analysis), artifactRef(metricTable)], parameters: packageParameters,
      outputDir: `output/candidate/${packageRun}`,
      limits: { timeoutSeconds: workerTimeoutSeconds, maxOutputBytes: 20_000_000 },
    } satisfies ScopedWorkerRequest, new AbortController().signal) as { status: string; artifacts: ArtifactRecord[] }
    expect(packageResponse.status, JSON.stringify(packageResponse)).toBe('ok')
    await synchronize(store, events, requirement.taskId)

    const validationStage = revised.stages.find(stage => stage.operation === 'validation.verify')!
    const manifest = packageResponse.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.candidate-manifest+json')!
    const validationResponse = await worker.execute({
      taskId: requirement.taskId, schemaVersion: '1.0', taskRoot: created.taskRoot, stageId: validationStage.id,
      runId: packageRun, capability: 'validation', operation: 'validation.verify', inputs: [artifactRef(manifest)],
      parameters: { planVersion: 2 }, outputDir: 'output/acceptance',
      limits: { timeoutSeconds: workerTimeoutSeconds, maxOutputBytes: 20_000_000 },
    } satisfies ScopedWorkerRequest, new AbortController().signal) as { status: string; artifacts: ArtifactRecord[] }
    expect(validationResponse.status, JSON.stringify(validationResponse)).toBe('ok')
    const validation = validationResponse.artifacts.find(artifact => artifact.mediaType === 'application/vnd.da.validation+json')!
    await synchronize(store, events, requirement.taskId)

    const publishStage = revised.stages.find(stage => stage.operation === 'delivery.publish')!

    const request: DeliveryPublishRequest = {
      taskId: requirement.taskId, taskRoot: created.taskRoot, stageId: publishStage.id, runId: packageRun,
      artifacts: packageResponse.artifacts.map(artifactRef),
    }
    const beforeApproval = createDeliveryTool({ taskRootFor: () => created.taskRoot, getState: async () => project(events), now: () => fixedTime })
    await expect(beforeApproval.execute(request, new AbortController().signal)).rejects.toMatchObject({ code: 'DELIVERY_APPROVAL_REQUIRED' })
    await expect(readFile(path.join(created.taskRoot, 'output', 'final', 'v001', 'report.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

    const approval = createDeliveryApprovalRequest(request)
    const result = await executeThroughPolicy('delivery_publish', request) as { published: ArtifactRecord[] }
    await synchronize(store, events, requirement.taskId)
    expect(project(events).approvals[approval.id]?.requestDigest).toBe(approval.requestDigest)
    expect(approvalSpy).toHaveBeenCalledTimes(3)
    for (const artifact of result.published) {
      const contents = await readFile(path.join(created.taskRoot, artifact.path))
      expect(createHash('sha256').update(contents).digest('hex')).toBe(artifact.sha256)
      expect(contents.byteLength).toBe(artifact.bytes)
    }

    const replayed = []
    for await (const item of store.read(requirement.taskId)) replayed.push(item)
    expect(project(replayed)).toEqual(project(events))
    expect(replayed.map(item => item.type)).toContain('plan.revised')
    expect(project(replayed).planVersion).toBe(2)
    expect(project(replayed).stages[publishStage.id]?.status).toBe('completed')
    await expect(workflowEvidence(requirement.taskId, created.taskRoot)).resolves.toMatchObject({
      planApproved: true, planVersion: 2, validationPassed: true,
      finalPublished: true, artifactHashesVerified: true,
      completedOperations: expect.arrayContaining(['enterprise.kpi', 'delivery.package', 'validation.verify', 'delivery.publish']),
    })
    await expect(stat(path.join(created.taskRoot, 'output', 'final', 'v001', 'report.docx'))).resolves.toMatchObject({ size: expect.any(Number) })
    expect(fetchSpy).not.toHaveBeenCalled()
    dispose()
    expect(context.tools.catalog).toEqual([])
    expect(context.tools.guards).toEqual([])
    expect(context.handlers.get('tools/pre-execute')).toEqual([])
    expect(context.handlers.get('tools/result')).toEqual([])
    expect(context.handlers.get('session/event')).toEqual([])
    expect(context.systemPrompt.sections).toEqual([])
  // Three serial Workers plus task, approvals and artifact read-back.
  }, 3 * workerTimeoutSeconds * 1000 + 30_000)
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
