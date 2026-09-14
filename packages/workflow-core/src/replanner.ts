import { isDeepStrictEqual } from 'node:util'

import {
  assertRelativeArtifactPath,
  type ArtifactRef,
  type StageSpec,
  type WorkflowPlan,
} from '@data-analysis-agent/contracts'

import type { CapabilityRegistry } from './capability-registry.js'
import { workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'
import type { CapabilityDescriptor, ReplanRequest } from './types.js'


function sameJson(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(left, right)
}


function cloneStage(stage: StageSpec): StageSpec {
  return {
    ...stage,
    dependsOn: [...stage.dependsOn],
    skills: [...stage.skills],
    inputs: stage.inputs.map(input => ({ ...input })),
    outputs: stage.outputs.map(output => ({ ...output })),
    risks: [...stage.risks],
    acceptance: stage.acceptance.map(check => ({ ...check })),
  }
}


function normalizeArtifactRef(artifact: ArtifactRef): ArtifactRef {
  return {
    path: artifact.path,
    ...(artifact.sha256 === undefined ? {} : { sha256: artifact.sha256 }),
    ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
  }
}


export function assertReplanSafety(
  previous: WorkflowPlan,
  revised: WorkflowPlan,
  completedStageIds: readonly string[],
): void {
  validatePlan(previous)
  validatePlan(revised)
  if (previous.taskId !== revised.taskId || revised.planVersion !== previous.planVersion + 1) {
    workflowError('REPLAN_VERSION_INVALID', 'replan must advance one version for the same task')
  }
  const completed = new Set(completedStageIds)
  const previousIds = new Set(previous.stages.map(stage => stage.id))
  if (completed.size !== completedStageIds.length || [...completed].some(id => !previousIds.has(id))) {
    workflowError('REPLAN_COMPLETED_STAGE_INVALID', 'completed stage ids must be unique members of the prior plan')
  }
  const revisedById = new Map(revised.stages.map(stage => [stage.id, stage]))
  for (const priorStage of previous.stages) {
    const nextStage = revisedById.get(priorStage.id)
    if (nextStage === undefined) {
      workflowError('REPLAN_HISTORY_REMOVED', 'replan cannot remove an existing stage', { stageId: priorStage.id })
    }
    if (!sameJson(priorStage.outputs, nextStage.outputs)) {
      workflowError('REPLAN_OUTPUT_MUTATED', 'replan cannot rewrite historical output declarations', {
        stageId: priorStage.id,
      })
    }
    if (priorStage.risks.some(risk => !nextStage.risks.includes(risk))) {
      workflowError('REPLAN_RISK_DOWNGRADED', 'replan cannot lower an existing risk classification', {
        stageId: priorStage.id,
      })
    }
    if (completed.has(priorStage.id) && !sameJson(priorStage, nextStage)) {
      workflowError('REPLAN_COMPLETED_STAGE_MUTATED', 'replan cannot mutate a completed stage', {
        stageId: priorStage.id,
      })
    }
  }
}


function nextStageNumber(stages: readonly StageSpec[]): number {
  return Math.max(0, ...stages.map(stage => /^S(\d+)-/u.exec(stage.id)).flatMap(match => match?.[1] === undefined ? [] : [Number(match[1])])) + 1
}


function artifactPath(stageId: string, index: number, mediaType: string): string {
  const slug = mediaType.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 72) || 'artifact'
  return `work/workflow/artifacts/${stageId}/${String(index + 1).padStart(3, '0')}-${slug}`
}


function selectOperation(descriptor: CapabilityDescriptor, reason: ReplanRequest['reason']): string {
  const sorted = [...descriptor.operations].sort()
  if (reason === 'failed-assumption') {
    return sorted.find(operation => /diagnostic|validate|repair|clean|panel|kpi/iu.test(operation)) ?? sorted[0]!
  }
  return sorted.find(operation => /\.(?:profile|descriptive|panel|kpi)$/u.test(operation)) ?? sorted[0]!
}


export function revisePlan(request: ReplanRequest, registry: CapabilityRegistry): WorkflowPlan {
  validatePlan(request.current)
  const completed = new Set(request.completedStageIds)
  if (completed.size !== request.completedStageIds.length || [...completed].some(
    stageId => !request.current.stages.some(stage => stage.id === stageId),
  )) {
    workflowError('REPLAN_COMPLETED_STAGE_INVALID', 'completed stage ids must be unique members of the prior plan')
  }
  if (request.evidence.length === 0) workflowError('REPLAN_EVIDENCE_REQUIRED', 'replanning requires explicit evidence')

  const stages = request.current.stages.map(cloneStage)
  let sequence = nextStageNumber(stages)
  const selectedEvidence = [...request.evidence].sort((left, right) => left.path.localeCompare(right.path, 'en'))
  const inserted: Array<{ stage: StageSpec; descriptor: CapabilityDescriptor }> = []
  let reusedExisting = false

  for (const evidence of selectedEvidence) {
    assertRelativeArtifactPath(evidence.path)
    if (evidence.mediaType === undefined) {
      workflowError('REPLAN_EVIDENCE_MEDIA_TYPE_REQUIRED', 'replan evidence requires a media type', {
        path: evidence.path,
      })
    }
    const evidenceRef = normalizeArtifactRef(evidence)
    const descriptor = registry.list().find(capability => capability.accepts.includes(evidence.mediaType!))
    if (descriptor === undefined) {
      workflowError('REPLAN_ROUTE_UNAVAILABLE', 'no capability accepts the supplied evidence', {
        path: evidence.path,
        mediaType: evidence.mediaType,
      })
    }
    const reusable = request.reason === 'failed-assumption'
      ? stages.find(stage =>
          stage.capability === descriptor.id
          && !completed.has(stage.id)
          && stage.outputs.every(output => descriptor.produces.includes(output.mediaType)),
        )
      : undefined
    if (reusable !== undefined) {
      reusable.operation = selectOperation(descriptor, request.reason)
      const existingInput = reusable.inputs.findIndex(input => input.path === evidence.path)
      if (existingInput >= 0) reusable.inputs[existingInput] = evidenceRef
      else reusable.inputs.push(evidenceRef)
      const producerDependencies = stages
        .filter(stage => stage.id !== reusable.id && stage.outputs.some(output => output.path === evidence.path))
        .map(stage => stage.id)
      reusable.dependsOn = [...new Set([...reusable.dependsOn, ...producerDependencies])].sort()
      reusable.skills = [...new Set([...reusable.skills, ...descriptor.requiredSkills])].sort()
      reusable.risks = [...new Set([...reusable.risks, ...descriptor.defaultRisks])].sort()
      reusedExisting = true
      continue
    }
    const alreadyInserted = inserted.find(item => item.descriptor.id === descriptor.id)
    if (alreadyInserted !== undefined) {
      if (!alreadyInserted.stage.inputs.some(input => input.path === evidence.path)) {
        alreadyInserted.stage.inputs.push(evidenceRef)
      }
      const additionalDependencies = stages
        .filter(stage => stage.outputs.some(output => output.path === evidence.path))
        .map(stage => stage.id)
      alreadyInserted.stage.dependsOn = [
        ...new Set([...alreadyInserted.stage.dependsOn, ...additionalDependencies]),
      ].sort()
      continue
    }

    const stageId = `S${String(sequence).padStart(3, '0')}-${descriptor.id}`
    sequence += 1
    const producerDependencies = stages
      .filter(stage => stage.outputs.some(output => output.path === evidence.path))
      .map(stage => stage.id)
      .sort()
    const outputs = [...new Set(descriptor.produces)].sort().map((mediaType, index) => ({
      path: artifactPath(stageId, index, mediaType),
      mediaType,
    }))
    const stage: StageSpec = {
      id: stageId,
      capability: descriptor.id,
      operation: selectOperation(descriptor, request.reason),
      dependsOn: producerDependencies,
      skills: [...new Set(descriptor.requiredSkills)].sort(),
      inputs: [evidenceRef],
      outputs,
      risks: [...new Set(descriptor.defaultRisks)].sort(),
      acceptance: [],
    }
    stages.push(stage)
    inserted.push({ stage, descriptor })
  }

  if (inserted.length === 0 && !reusedExisting) {
    workflowError('REPLAN_NO_CHANGE', 'evidence did not produce a new capability stage or safe retry revision')
  }

  for (const { stage: insertedStage, descriptor } of inserted) {
    for (const existing of stages) {
      if (existing.id === insertedStage.id || completed.has(existing.id)) continue
      const existingDescriptor = registry.get(existing.capability)
      if (existingDescriptor === undefined) continue
      const compatibleOutputs = insertedStage.outputs.filter(output => existingDescriptor.accepts.includes(output.mediaType))
      if (compatibleOutputs.length === 0) continue
      existing.dependsOn = [...new Set([...existing.dependsOn, insertedStage.id])].sort()
      existing.inputs = [
        ...existing.inputs,
        ...compatibleOutputs.filter(output => !existing.inputs.some(input => input.path === output.path)),
      ]
    }
    if (!descriptor.produces.some(mediaType => insertedStage.outputs.some(output => output.mediaType === mediaType))) {
      workflowError('REPLAN_OUTPUT_INVALID', 'inserted stage does not materialize its capability outputs')
    }
  }

  const revised: WorkflowPlan = {
    schemaVersion: '1.0',
    taskId: request.current.taskId,
    planVersion: request.current.planVersion + 1,
    stages,
  }
  assertReplanSafety(request.current, revised, request.completedStageIds)
  return revised
}
