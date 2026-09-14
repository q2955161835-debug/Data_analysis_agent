import { createHash, randomUUID } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { assertRelativeArtifactPath, type ArtifactRef, type WorkflowEvent, type WorkflowPlan } from '@data-analysis-agent/contracts'
import type { HarnessBridge } from '@data-analysis-agent/harness-adapter'
import {
  assertExistingDirectoryContained,
  containedPath,
  createTask,
  rebuildTaskIndex,
  validateTaskId,
} from '@data-analysis-agent/workspace'

import { EventStore } from './event-store.js'
import { workflowError } from './errors.js'
import { PlanStore } from './plan-store.js'
import { project } from './projector.js'


export interface ForkWorkflowOptions {
  bridge: Pick<HarnessBridge, 'forkSession'>
  workspaceRoot: string
  sourceTaskId: string
  sourceSessionId: string
  boundaryEventId: string
  /** Harness session event id or sequence; independent of the workflow event id. */
  sessionBoundaryEventId: string
  childTaskId: string
  readonlyEvidence?: ArtifactRef[]
  createSessionId?(): string
  createEventId?(): string
  now?(): string
}


export interface ForkWorkflowResult {
  childSessionId: string
  childTaskId: string
  childTaskRoot: string
  readonlyEvidence: ArtifactRef[]
}


async function copyReadonlyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = path.join(source, entry.name)
    const destinationPath = path.join(destination, entry.name)
    const details = await lstat(sourcePath)
    if (details.isSymbolicLink()) {
      workflowError('FORK_INPUT_SYMLINK_DENIED', 'forked inputs cannot contain symbolic links', {
        path: sourcePath,
      })
    }
    if (entry.isDirectory()) {
      await copyReadonlyTree(sourcePath, destinationPath)
    } else if (entry.isFile()) {
      await copyFile(sourcePath, destinationPath)
      await chmod(destinationPath, 0o444)
    } else {
      workflowError('FORK_INPUT_TYPE_DENIED', 'forked inputs must contain only regular files and directories', {
        path: sourcePath,
      })
    }
  }
}


function evidenceDestination(index: number, evidence: ArtifactRef): ArtifactRef {
  const extension = path.extname(evidence.path)
  const safeExtension = /^\.[A-Za-z0-9]{1,16}$/u.test(extension) ? extension : '.bin'
  return {
    ...evidence,
    path: `input/evidence/${String(index + 1).padStart(3, '0')}${safeExtension}`,
  }
}


async function copyReadonlyEvidence(
  sourceTaskRoot: string,
  childTaskRoot: string,
  evidence: ArtifactRef[],
): Promise<ArtifactRef[]> {
  if (!Array.isArray(evidence)) workflowError('FORK_EVIDENCE_INVALID', 'fork evidence must be an array')
  if (evidence.length === 0) return []
  const childEvidenceRoot = containedPath(childTaskRoot, 'input', 'evidence')
  await mkdir(childEvidenceRoot, { recursive: true })
  const copied: ArtifactRef[] = []
  for (const [index, reference] of evidence.entries()) {
    assertRelativeArtifactPath(reference.path)
    const sourcePath = containedPath(sourceTaskRoot, reference.path)
    const details = await lstat(sourcePath).catch(() => undefined)
    if (details === undefined || !details.isFile() || details.isSymbolicLink()) {
      workflowError('FORK_EVIDENCE_UNAVAILABLE', 'fork evidence must be an existing regular file', {
        path: reference.path,
      })
    }
    const childReference = evidenceDestination(index, reference)
    const destinationPath = containedPath(childTaskRoot, childReference.path)
    const contents = await readFile(sourcePath)
    const digest = createHash('sha256').update(contents).digest('hex')
    if (typeof reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(reference.sha256) || digest !== reference.sha256) {
      workflowError('FORK_EVIDENCE_DIGEST_MISMATCH', 'fork evidence bytes do not match the recorded digest', {
        path: reference.path,
      })
    }
    await writeFile(destinationPath, contents, { flag: 'wx' })
    await chmod(destinationPath, 0o444)
    copied.push(childReference)
  }
  return copied
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}


async function verifyReadonlyEvidence(
  sourceTaskRoot: string,
  sourceTaskId: string,
  boundaryEventId: string,
  plans: readonly WorkflowPlan[],
  evidence: ArtifactRef[],
): Promise<WorkflowPlan[]> {
  const events = []
  for await (const event of new EventStore(sourceTaskRoot).read(sourceTaskId)) events.push(event)
  const boundaryIndex = events.findIndex(event => event.eventId === boundaryEventId)
  if (boundaryIndex < 0) {
    workflowError('FORK_EVIDENCE_BOUNDARY_INVALID', 'fork evidence requires a durable workflow boundary event')
  }
  let state
  try {
    state = project(events.slice(0, boundaryIndex + 1))
  } catch {
    workflowError('FORK_EVIDENCE_BOUNDARY_INVALID', 'fork evidence boundary cannot be projected safely')
  }
  const plan = plans.find(candidate => candidate.planVersion === state.planVersion)
  if (plan === undefined) {
    workflowError('FORK_EVIDENCE_BOUNDARY_INVALID', 'fork evidence boundary has no matching source plan')
  }
  for (const reference of evidence) {
    assertRelativeArtifactPath(reference.path)
    if (typeof reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(reference.sha256)) {
      workflowError('FORK_EVIDENCE_DIGEST_MISMATCH', 'fork evidence requires a recorded sha256 digest', { path: reference.path })
    }
    const artifactEvent = events.slice(0, boundaryIndex + 1).find((event) => {
      if (event.type !== 'artifact.published' || event.stageId === undefined) return false
      const artifact = record(record(event.payload)?.artifact)
      if (artifact?.path !== reference.path || artifact.sha256 !== reference.sha256) return false
      if (reference.mediaType !== undefined && artifact.mediaType !== reference.mediaType) return false
      if (!artifact.path.startsWith(`work/stages/${event.stageId}/runs/${event.runId}/`)) return false
      const stage = state.stages[event.stageId]
      const stagePlan = plan.stages.find(candidate => candidate.id === event.stageId)
      return stage?.status === 'completed'
        && stage.completedRunId === event.runId
        && stagePlan?.capability === 'quality'
    })
    if (artifactEvent === undefined) {
      workflowError('FORK_EVIDENCE_BOUNDARY_INVALID', 'fork evidence must be a published artifact from a completed quality stage before the boundary', {
        path: reference.path,
      })
    }
  }
  return plans.filter(candidate => candidate.planVersion <= state.planVersion)
}


function childPlan(source: WorkflowPlan, childTaskId: string): WorkflowPlan {
  return {
    ...source,
    taskId: childTaskId,
    stages: source.stages.map(stage => ({
      ...stage,
      dependsOn: [...stage.dependsOn],
      skills: [...stage.skills],
      inputs: stage.inputs.map(input => ({ ...input })),
      outputs: stage.outputs.map(output => ({ ...output })),
      risks: [...stage.risks],
      acceptance: stage.acceptance.map(check => ({ ...check })),
    })),
  }
}


function safeGeneratedId(value: string, field: string): void {
  if (!/^[A-Za-z0-9._:-]{1,128}$/u.test(value)) {
    workflowError('FORK_IDENTIFIER_INVALID', `${field} is not a safe Harness identifier`)
  }
}


export async function forkWorkflow(options: ForkWorkflowOptions): Promise<ForkWorkflowResult> {
  validateTaskId(options.sourceTaskId)
  validateTaskId(options.childTaskId)
  if (options.sourceTaskId === options.childTaskId) {
    workflowError('FORK_TASK_ID_REUSED', 'fork requires a new child taskId')
  }
  safeGeneratedId(options.sourceSessionId, 'sourceSessionId')
  safeGeneratedId(options.boundaryEventId, 'boundaryEventId')
  safeGeneratedId(options.sessionBoundaryEventId, 'sessionBoundaryEventId')
  const childSessionId = options.createSessionId?.() ?? `session-${randomUUID()}`
  const eventId = options.createEventId?.() ?? `fork-${randomUUID()}`
  safeGeneratedId(childSessionId, 'childSessionId')
  safeGeneratedId(eventId, 'eventId')

  const sourceTaskRoot = containedPath(options.workspaceRoot, 'tasks', options.sourceTaskId)
  await assertExistingDirectoryContained(options.workspaceRoot, sourceTaskRoot)
  const sourceInput = containedPath(sourceTaskRoot, 'input')
  await assertExistingDirectoryContained(sourceTaskRoot, sourceInput)
  const history = await new PlanStore(sourceTaskRoot).history(options.sourceTaskId)
  if (history.length === 0) workflowError('FORK_PLAN_HISTORY_REQUIRED', 'source task has no plan history')
  const requestedEvidence = options.readonlyEvidence ?? []
  const boundaryHistory = await verifyReadonlyEvidence(
    sourceTaskRoot,
    options.sourceTaskId,
    options.boundaryEventId,
    history,
    requestedEvidence,
  )

  let childTaskRoot: string | undefined
  try {
    const separator = options.childTaskId.indexOf('-')
    const created = await createTask({
      workspaceRoot: options.workspaceRoot,
      date: options.childTaskId.slice(0, separator),
      slug: options.childTaskId.slice(separator + 1),
      title: `Fork of ${options.sourceTaskId}`,
    })
    childTaskRoot = created.taskRoot
    await copyReadonlyTree(sourceInput, containedPath(childTaskRoot, 'input'))
    const readonlyEvidence = await copyReadonlyEvidence(
      sourceTaskRoot,
      childTaskRoot,
      requestedEvidence,
    )

    const childPlans = boundaryHistory.map(plan => childPlan(plan, options.childTaskId))
    const childPlanStore = new PlanStore(childTaskRoot)
    for (const plan of childPlans) {
      await childPlanStore.append(plan, `Forked from ${options.sourceTaskId} plan v${plan.planVersion}`)
    }
    const proposed: WorkflowEvent = {
      schemaVersion: '1.0',
      eventId,
      taskId: options.childTaskId,
      runId: `fork-${childSessionId}`,
      type: 'plan.proposed',
      occurredAt: options.now?.() ?? new Date().toISOString(),
      payload: { plan: childPlans.at(-1)!, fork: {
        sourceTaskId: options.sourceTaskId,
        sourceSessionId: options.sourceSessionId,
        boundaryEventId: options.boundaryEventId,
        sessionBoundaryEventId: options.sessionBoundaryEventId,
      } },
    }
    await new EventStore(childTaskRoot).append(proposed)
    await options.bridge.forkSession(
      options.sourceSessionId,
      options.sessionBoundaryEventId,
      childSessionId,
    )
    return { childSessionId, childTaskId: options.childTaskId, childTaskRoot, readonlyEvidence }
  } catch (error) {
    if (childTaskRoot !== undefined) {
      await rm(childTaskRoot, { recursive: true, force: true })
      await rebuildTaskIndex(options.workspaceRoot)
    }
    throw error
  }
}
