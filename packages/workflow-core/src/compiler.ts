import type {
  ArtifactRef,
  StageSpec,
  WorkflowPlan,
} from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'
import { CapabilityRegistry } from './capability-registry.js'
import type { CapabilityDescriptor, RequirementSpec } from './types.js'


interface RouteState {
  mediaType: string
  originMediaType: string
  steps: CapabilityDescriptor[]
}


function routeKey(route: RouteState): string {
  return route.steps.map(step => step.id).join('\u0000')
}


function compareRoutes(left: RouteState, right: RouteState): number {
  return left.steps.length - right.steps.length
    || routeKey(left).localeCompare(routeKey(right), 'en')
    || left.originMediaType.localeCompare(right.originMediaType, 'en')
    || left.mediaType.localeCompare(right.mediaType, 'en')
}


function validateCapabilities(capabilities: readonly CapabilityDescriptor[]): CapabilityDescriptor[] {
  const registry = new CapabilityRegistry()
  for (const capability of capabilities) registry.register(capability)
  return [...registry.list()]
}


function findRoute(
  targetMediaType: string,
  inputMediaTypes: readonly string[],
  capabilities: readonly CapabilityDescriptor[],
): RouteState {
  const queue: RouteState[] = [
    ...new Set(inputMediaTypes),
    '__source__',
  ].sort().map(mediaType => ({ mediaType, originMediaType: mediaType, steps: [] }))
  const visited = new Set<string>()

  while (queue.length > 0) {
    queue.sort(compareRoutes)
    const current = queue.shift()!
    if (current.steps.length > 0 && current.mediaType === targetMediaType) return current
    if (visited.has(current.mediaType)) continue
    visited.add(current.mediaType)

    for (const capability of capabilities) {
      if (current.steps.some(step => step.id === capability.id)) continue
      const acceptsCurrent = capability.accepts.length === 0
        ? current.mediaType === '__source__'
        : capability.accepts.includes(current.mediaType)
      if (!acceptsCurrent) continue
      for (const produced of [...capability.produces].sort()) {
        queue.push({
          mediaType: produced,
          originMediaType: current.originMediaType,
          steps: [...current.steps, capability],
        })
      }
    }
  }

  workflowError('PLAN_OUTPUT_UNREACHABLE', 'no capability route can produce a requested output', {
    mediaType: targetMediaType,
  })
}


function intermediatePath(capabilityId: string, index: number, mediaType: string): string {
  const mediaSlug = mediaType
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, 72) || 'artifact'
  return `work/workflow/artifacts/${capabilityId}/${String(index + 1).padStart(3, '0')}-${mediaSlug}`
}


function topologicalCapabilities(
  selected: ReadonlyMap<string, CapabilityDescriptor>,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
): CapabilityDescriptor[] {
  const remaining = new Set(selected.keys())
  const ordered: CapabilityDescriptor[] = []
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter(id => [...(dependencies.get(id) ?? [])].every(dependency => !remaining.has(dependency)))
      .sort((left, right) => left.localeCompare(right, 'en'))
    if (ready.length === 0) {
      workflowError('PLAN_DEPENDENCY_CYCLE', 'selected capability routes form a dependency cycle')
    }
    for (const id of ready) {
      ordered.push(selected.get(id)!)
      remaining.delete(id)
    }
  }
  return ordered
}


export function compilePlan(
  requirement: RequirementSpec,
  capabilities: readonly CapabilityDescriptor[],
): WorkflowPlan {
  if (requirement.taskId.trim().length === 0) workflowError('REQUIREMENT_TASK_ID_REQUIRED', 'taskId is required')
  if (requirement.objective.trim().length === 0) workflowError('REQUIREMENT_OBJECTIVE_REQUIRED', 'objective is required')
  if (requirement.requestedOutputs.length === 0) {
    workflowError('REQUIREMENT_OUTPUT_REQUIRED', 'at least one requested output is required')
  }

  const sortedCapabilities = validateCapabilities(capabilities)
  const inputMediaTypes = requirement.availableInputs.flatMap(input => input.mediaType === undefined ? [] : [input.mediaType])
  const selected = new Map<string, CapabilityDescriptor>()
  const dependencies = new Map<string, Set<string>>()
  const finalMediaByCapability = new Map<string, Set<string>>()
  const availableMediaTypes = new Set(inputMediaTypes)
  const producerByMediaType = new Map<string, string>()

  const requestedOutputs = [...requirement.requestedOutputs]
    .map(output => ({
      output,
      initialRouteLength: findRoute(output.mediaType, inputMediaTypes, sortedCapabilities).steps.length,
    }))
    .sort((left, right) => left.initialRouteLength - right.initialRouteLength
      || left.output.path.localeCompare(right.output.path, 'en')
      || left.output.mediaType.localeCompare(right.output.mediaType, 'en'))

  for (const { output: requestedOutput } of requestedOutputs) {
    const existingProducer = producerByMediaType.get(requestedOutput.mediaType)
    const route = existingProducer === undefined
      ? findRoute(requestedOutput.mediaType, [...availableMediaTypes], sortedCapabilities)
      : undefined
    const routeSteps = route?.steps ?? []
    for (const capability of routeSteps) {
      selected.set(capability.id, capability)
      if (!dependencies.has(capability.id)) dependencies.set(capability.id, new Set())
    }
    if (route !== undefined && routeSteps.length > 0) {
      const originProducer = producerByMediaType.get(route.originMediaType)
      if (originProducer !== undefined && originProducer !== routeSteps[0]!.id) {
        dependencies.get(routeSteps[0]!.id)!.add(originProducer)
      }
    }
    for (let index = 1; index < routeSteps.length; index += 1) {
      dependencies.get(routeSteps[index]!.id)!.add(routeSteps[index - 1]!.id)
    }
    for (const capability of routeSteps) {
      for (const mediaType of capability.produces) {
        availableMediaTypes.add(mediaType)
        if (!producerByMediaType.has(mediaType)) producerByMediaType.set(mediaType, capability.id)
      }
    }
    const finalCapabilityId = existingProducer ?? routeSteps.at(-1)?.id
    if (finalCapabilityId === undefined) {
      workflowError('PLAN_OUTPUT_UNREACHABLE', 'no selected capability can materialize a requested output', {
        mediaType: requestedOutput.mediaType,
      })
    }
    const finalMedia = finalMediaByCapability.get(finalCapabilityId) ?? new Set<string>()
    finalMedia.add(requestedOutput.mediaType)
    finalMediaByCapability.set(finalCapabilityId, finalMedia)
  }

  const orderedCapabilities = topologicalCapabilities(selected, dependencies)
  const stageIdByCapability = new Map(
    orderedCapabilities.map((capability, index) => [capability.id, `S${String(index + 1).padStart(3, '0')}-${capability.id}`]),
  )
  const outputsByCapability = new Map<string, Array<{ path: string; mediaType: string }>>()

  for (const capability of orderedCapabilities) {
    const outputs: Array<{ path: string; mediaType: string }> = []
    for (const [index, mediaType] of [...new Set(capability.produces)].sort().entries()) {
      const requested = requirement.requestedOutputs
        .filter(output => output.mediaType === mediaType && finalMediaByCapability.get(capability.id)?.has(mediaType))
        .sort((left, right) => left.path.localeCompare(right.path, 'en'))
      if (requested.length > 0) outputs.push(...requested)
      else outputs.push({ path: intermediatePath(capability.id, index, mediaType), mediaType })
    }
    outputsByCapability.set(capability.id, outputs)
  }

  const stages: StageSpec[] = orderedCapabilities.map(capability => {
    const dependencyCapabilities = [...(dependencies.get(capability.id) ?? [])]
      .sort((left, right) => left.localeCompare(right, 'en'))
    const generatedInputs = dependencyCapabilities.flatMap(dependency =>
      (outputsByCapability.get(dependency) ?? []).filter(output => capability.accepts.includes(output.mediaType)),
    )
    const availableInputs: ArtifactRef[] = requirement.availableInputs.filter(input =>
      input.mediaType !== undefined && capability.accepts.includes(input.mediaType),
    )
    const outputs = outputsByCapability.get(capability.id) ?? []
    const producesRequestedOutput = outputs.some(output => requirement.requestedOutputs.some(
      requested => requested.path === output.path && requested.mediaType === output.mediaType,
    ))

    return {
      id: stageIdByCapability.get(capability.id)!,
      capability: capability.id,
      operation: [...capability.operations].sort().find(operation => /\.(?:profile|descriptive|panel|kpi)$/u.test(operation))
        ?? [...capability.operations].sort()[0]!,
      dependsOn: dependencyCapabilities.map(dependency => stageIdByCapability.get(dependency)!),
      skills: [...new Set(capability.requiredSkills)].sort(),
      inputs: [...availableInputs, ...generatedInputs],
      outputs,
      risks: [...new Set(capability.defaultRisks)].sort(),
      acceptance: producesRequestedOutput ? [...requirement.acceptance] : [],
    }
  })

  const plan: WorkflowPlan = {
    schemaVersion: '1.0',
    taskId: requirement.taskId,
    planVersion: 1,
    stages,
  }
  validatePlan(plan, sortedCapabilities)
  return plan
}
