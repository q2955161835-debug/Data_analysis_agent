import path from 'node:path'

import type { WorkflowPlan } from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import type { CapabilityDescriptor } from './types.js'


const SAFE_STAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u


function assertSafeRelativePath(value: string): void {
  const normalized = value.trim()
  const segments = normalized.split(/[\\/]/u)
  if (
    normalized.length === 0
    || path.posix.isAbsolute(normalized)
    || path.win32.isAbsolute(normalized)
    || segments.includes('..')
    || segments.some(segment => segment.length === 0)
  ) {
    workflowError('PLAN_OUTPUT_PATH_INVALID', 'output paths must be safe task-relative paths', { path: value })
  }
}


function capabilityMap(capabilities: readonly CapabilityDescriptor[]): Map<string, CapabilityDescriptor> {
  const result = new Map<string, CapabilityDescriptor>()
  for (const capability of capabilities) {
    if (result.has(capability.id)) {
      workflowError('CAPABILITY_ID_DUPLICATE', 'capability ids must be unique', { capability: capability.id })
    }
    result.set(capability.id, capability)
  }
  return result
}


export function validatePlan(
  plan: WorkflowPlan,
  capabilities: readonly CapabilityDescriptor[] = [],
): void {
  if (plan.schemaVersion !== '1.0') {
    workflowError('PLAN_SCHEMA_UNSUPPORTED', 'only WorkflowPlan schema 1.0 is supported')
  }
  if (plan.taskId.trim().length === 0) workflowError('PLAN_TASK_ID_REQUIRED', 'taskId is required')
  if (!Number.isSafeInteger(plan.planVersion) || plan.planVersion < 1) {
    workflowError('PLAN_VERSION_INVALID', 'planVersion must be a positive safe integer')
  }

  const knownCapabilities = capabilityMap(capabilities)
  const enforceCapabilities = capabilities.length > 0
  const stages = new Map<string, WorkflowPlan['stages'][number]>()
  const outputPaths = new Set<string>()

  for (const stage of plan.stages) {
    if (!SAFE_STAGE_ID.test(stage.id)) {
      workflowError('PLAN_STAGE_ID_INVALID', 'stage ids must be stable filesystem-safe identifiers', { stageId: stage.id })
    }
    if (stages.has(stage.id)) {
      workflowError('PLAN_STAGE_ID_DUPLICATE', 'stage ids must be unique', { stageId: stage.id })
    }
    stages.set(stage.id, stage)

    if (enforceCapabilities) {
      const capability = knownCapabilities.get(stage.capability)
      if (capability === undefined) {
        workflowError('PLAN_CAPABILITY_UNKNOWN', 'stage references an unknown capability', {
          stageId: stage.id,
          capability: stage.capability,
        })
      }
      if (!capability.operations.includes(stage.operation)) {
        workflowError('PLAN_OPERATION_UNKNOWN', 'stage references an unknown capability operation', {
          stageId: stage.id,
          operation: stage.operation,
        })
      }
    }

    for (const output of stage.outputs) {
      assertSafeRelativePath(output.path)
      const canonical = output.path.replaceAll('\\', '/').toLowerCase()
      if (outputPaths.has(canonical)) {
        workflowError('PLAN_OUTPUT_PATH_DUPLICATE', 'output paths must be unique across all stages', {
          path: output.path,
        })
      }
      outputPaths.add(canonical)
      if (output.mediaType.trim().length === 0) {
        workflowError('PLAN_OUTPUT_MEDIA_TYPE_REQUIRED', 'each output requires a media type', { path: output.path })
      }
    }
  }

  for (const stage of plan.stages) {
    const dependencyIds = new Set<string>()
    for (const dependency of stage.dependsOn) {
      if (!stages.has(dependency)) {
        workflowError('PLAN_DEPENDENCY_UNKNOWN', 'stage dependency does not exist', {
          stageId: stage.id,
          dependency,
        })
      }
      if (dependencyIds.has(dependency)) {
        workflowError('PLAN_DEPENDENCY_DUPLICATE', 'stage dependencies must be unique', {
          stageId: stage.id,
          dependency,
        })
      }
      dependencyIds.add(dependency)
    }
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (stageId: string): void => {
    if (visited.has(stageId)) return
    if (visiting.has(stageId)) {
      workflowError('PLAN_DEPENDENCY_CYCLE', 'workflow stage dependencies must be acyclic', { stageId })
    }
    visiting.add(stageId)
    for (const dependency of stages.get(stageId)!.dependsOn) visit(dependency)
    visiting.delete(stageId)
    visited.add(stageId)
  }
  for (const stageId of [...stages.keys()].sort()) visit(stageId)
}
