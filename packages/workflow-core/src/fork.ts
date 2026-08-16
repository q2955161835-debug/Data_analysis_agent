import { randomUUID } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

import type { WorkflowEvent, WorkflowPlan } from '@data-analysis-agent/contracts'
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


export interface ForkWorkflowOptions {
  bridge: Pick<HarnessBridge, 'forkSession'>
  workspaceRoot: string
  sourceTaskId: string
  sourceSessionId: string
  boundaryEventId: string
  childTaskId: string
  createSessionId?(): string
  createEventId?(): string
  now?(): string
}


export interface ForkWorkflowResult {
  childSessionId: string
  childTaskId: string
  childTaskRoot: string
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

    const childPlans = history.map(plan => childPlan(plan, options.childTaskId))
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
      payload: { plan: childPlans.at(-1)! },
    }
    await new EventStore(childTaskRoot).append(proposed)
    await options.bridge.forkSession(
      options.sourceSessionId,
      options.boundaryEventId,
      childSessionId,
    )
    return { childSessionId, childTaskId: options.childTaskId, childTaskRoot }
  } catch (error) {
    if (childTaskRoot !== undefined) {
      await rm(childTaskRoot, { recursive: true, force: true })
      await rebuildTaskIndex(options.workspaceRoot)
    }
    throw error
  }
}
