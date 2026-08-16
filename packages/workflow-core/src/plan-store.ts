import { randomUUID } from 'node:crypto'
import {
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import type { WorkflowPlan } from '@data-analysis-agent/contracts'

import { WorkflowCoreError, workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'


interface StoredPlan {
  schemaVersion: '1.0'
  taskId: string
  planVersion: number
  reason: string
  appendedAt: string
  plan: WorkflowPlan
}


function contained(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(`${realRoot}${path.sep}`)
}


function versionFilename(planVersion: number): string {
  return `plan-v${String(planVersion).padStart(3, '0')}.json`
}


async function readStoredPlan(filename: string): Promise<StoredPlan> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(filename, 'utf8'))
  } catch (error) {
    workflowError('PLAN_STORE_CORRUPT', 'stored plan is not valid JSON', {
      filename,
      cause: error instanceof Error ? error.message : String(error),
    })
  }
  if (typeof parsed !== 'object' || parsed === null || !('plan' in parsed)) {
    workflowError('PLAN_STORE_CORRUPT', 'stored plan envelope is invalid', { filename })
  }
  const stored = parsed as StoredPlan
  validatePlan(stored.plan)
  if (
    stored.schemaVersion !== '1.0'
    || stored.taskId !== stored.plan.taskId
    || stored.planVersion !== stored.plan.planVersion
    || typeof stored.reason !== 'string'
    || typeof stored.appendedAt !== 'string'
  ) {
    workflowError('PLAN_STORE_CORRUPT', 'stored plan envelope does not match its plan', { filename })
  }
  return stored
}


export class PlanStore {
  readonly #taskRoot: string

  constructor(taskRoot: string) {
    if (taskRoot.trim().length === 0) workflowError('PLAN_STORE_TASK_ROOT_REQUIRED', 'task root is required')
    this.#taskRoot = path.resolve(taskRoot)
  }

  async #planRoot(): Promise<string> {
    const realTaskRoot = await realpath(this.#taskRoot).catch(() => {
      workflowError('PLAN_STORE_TASK_ROOT_MISSING', 'task root must already exist', { taskRoot: this.#taskRoot })
    })
    const workRoot = path.join(this.#taskRoot, 'work')
    const realWorkRoot = await realpath(workRoot).catch(() => {
      workflowError('PLAN_STORE_WORK_ROOT_MISSING', 'task work directory must already exist', { workRoot })
    })
    if (!contained(realTaskRoot, realWorkRoot)) {
      workflowError('PLAN_STORE_REPARSE_ESCAPE', 'task work directory resolves outside the task root', { workRoot })
    }
    const planRoot = path.join(workRoot, 'workflow', 'plans')
    await mkdir(planRoot, { recursive: true })
    const realPlanRoot = await realpath(planRoot)
    if (!contained(realTaskRoot, realPlanRoot)) {
      workflowError('PLAN_STORE_REPARSE_ESCAPE', 'plan directory resolves outside the task root', { planRoot })
    }
    return planRoot
  }

  async #storedHistory(taskId: string): Promise<StoredPlan[]> {
    const planRoot = await this.#planRoot()
    const entries = (await readdir(planRoot))
      .filter(name => /^plan-v\d{3,}\.json$/u.test(name))
      .sort()
    const stored = await Promise.all(entries.map(name => readStoredPlan(path.join(planRoot, name))))
    for (const [index, item] of stored.entries()) {
      const expectedVersion = index + 1
      if (item.taskId !== taskId) {
        workflowError('PLAN_TASK_ID_MISMATCH', 'stored task id does not match the requested task', {
          expected: taskId,
          actual: item.taskId,
        })
      }
      if (item.planVersion !== expectedVersion || entries[index] !== versionFilename(expectedVersion)) {
        workflowError('PLAN_STORE_VERSION_GAP', 'plan history must be contiguous and filename-aligned', {
          expectedVersion,
          actualVersion: item.planVersion,
        })
      }
    }
    return stored
  }

  async append(plan: WorkflowPlan, reason: string): Promise<void> {
    validatePlan(plan)
    if (reason.trim().length === 0) workflowError('PLAN_REASON_REQUIRED', 'append reason is required')
    const planRoot = await this.#planRoot()
    const lockPath = path.join(planRoot, '.append.lock')
    let lockHandle
    try {
      lockHandle = await open(lockPath, 'wx')
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'EEXIST') {
        workflowError('PLAN_APPEND_CONFLICT', 'another plan append is already in progress')
      }
      throw error
    }

    try {
      const history = await this.#storedHistory(plan.taskId)
      const expectedVersion = history.length + 1
      if (plan.planVersion !== expectedVersion) {
        workflowError('PLAN_VERSION_CONFLICT', 'planVersion must append exactly one version', {
          expectedVersion,
          actualVersion: plan.planVersion,
        })
      }

      const stored: StoredPlan = {
        schemaVersion: '1.0',
        taskId: plan.taskId,
        planVersion: plan.planVersion,
        reason: reason.trim(),
        appendedAt: new Date().toISOString(),
        plan,
      }
      const content = `${JSON.stringify(stored, null, 2)}\n`
      const versionPath = path.join(planRoot, versionFilename(plan.planVersion))
      const versionTemporary = `${versionPath}.${randomUUID()}.tmp`
      const currentPath = path.join(planRoot, 'current.json')
      const currentTemporary = `${currentPath}.${randomUUID()}.tmp`
      let versionPublished = false
      try {
        await writeFile(versionTemporary, content, { encoding: 'utf8', flag: 'wx' })
        await rename(versionTemporary, versionPath)
        versionPublished = true
        await writeFile(currentTemporary, content, { encoding: 'utf8', flag: 'wx' })
        await rename(currentTemporary, currentPath)
      } catch (error) {
        if (versionPublished) await rm(versionPath, { force: true })
        if (error instanceof WorkflowCoreError) throw error
        workflowError('PLAN_STORE_WRITE_FAILED', 'plan append could not be published atomically', {
          cause: error instanceof Error ? error.message : String(error),
        })
      } finally {
        await rm(versionTemporary, { force: true })
        await rm(currentTemporary, { force: true })
      }
    } finally {
      await lockHandle.close()
      await rm(lockPath, { force: true })
    }
  }

  async latest(taskId: string): Promise<WorkflowPlan | undefined> {
    const history = await this.#storedHistory(taskId)
    if (history.length === 0) return undefined
    const planRoot = await this.#planRoot()
    const current = await readStoredPlan(path.join(planRoot, 'current.json')).catch((error: unknown) => {
      if (error instanceof WorkflowCoreError) throw error
      workflowError('PLAN_CURRENT_MISSING', 'current plan pointer is missing or unreadable')
    })
    const latest = history.at(-1)!
    if (current.taskId !== taskId) {
      workflowError('PLAN_TASK_ID_MISMATCH', 'current plan task id does not match the requested task')
    }
    if (current.planVersion !== latest.planVersion) {
      workflowError('PLAN_CURRENT_STALE', 'current plan pointer does not reference the latest version')
    }
    return current.plan
  }

  async history(taskId: string): Promise<readonly WorkflowPlan[]> {
    return (await this.#storedHistory(taskId)).map(item => item.plan)
  }
}
