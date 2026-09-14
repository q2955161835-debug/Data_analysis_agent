import type {
  ArtifactRef,
  StageSpec,
  WorkflowPlan,
} from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'
import type { OperationRouteDescriptor, RequirementSpec } from './types.js'


interface RouteState {
  mediaType: string
  originMediaType: string
  steps: OperationRouteDescriptor[]
}


function operationKey(operation: OperationRouteDescriptor): string {
  return `${operation.capability}/${operation.operation}`
}


function operationSlug(operation: OperationRouteDescriptor): string {
  return `${operation.capability}-${operation.operation}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
}


function routeKey(route: RouteState): string {
  return route.steps.map(operationKey).join('\u0000')
}


function compareRoutes(left: RouteState, right: RouteState): number {
  return left.steps.length - right.steps.length
    || routeKey(left).localeCompare(routeKey(right), 'en')
    || left.originMediaType.localeCompare(right.originMediaType, 'en')
    || left.mediaType.localeCompare(right.mediaType, 'en')
}


function validateValues(values: readonly string[], code: string, key: string): void {
  if (values.length === 0 || values.some(value => value.trim().length === 0)) {
    workflowError(code, `${key} must contain non-empty values`)
  }
  if (new Set(values).size !== values.length) workflowError(code, `${key} values must be unique`)
}


function validateOperations(operations: readonly OperationRouteDescriptor[]): OperationRouteDescriptor[] {
  const seen = new Set<string>()
  const validated: OperationRouteDescriptor[] = []
  for (const operation of operations) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(operation.capability)) {
      workflowError('OPERATION_CAPABILITY_INVALID', 'operation capability must use kebab-case', {
        capability: operation.capability,
      })
    }
    if (!/^[a-z0-9][a-z0-9.-]*$/u.test(operation.operation)) {
      workflowError('OPERATION_NAME_INVALID', 'operation name must be stable and lowercase', {
        operation: operation.operation,
      })
    }
    const key = operationKey(operation)
    if (seen.has(key)) workflowError('OPERATION_KEY_DUPLICATE', 'operation keys must be unique', { key })
    seen.add(key)
    validateValues(operation.produces, 'OPERATION_OUTPUT_REQUIRED', 'produces')
    if (operation.accepts.some(value => value.trim().length === 0) || new Set(operation.accepts).size !== operation.accepts.length) {
      workflowError('OPERATION_INPUT_INVALID', 'accepts values must be non-empty and unique', { key })
    }
    if (operation.requiredSkills.some(value => value.trim().length === 0)
      || new Set(operation.requiredSkills).size !== operation.requiredSkills.length) {
      workflowError('OPERATION_SKILLS_INVALID', 'requiredSkills values must be non-empty and unique', { key })
    }
    if (new Set(operation.defaultRisks).size !== operation.defaultRisks.length) {
      workflowError('OPERATION_RISKS_INVALID', 'defaultRisks values must be unique', { key })
    }
    validated.push({
      ...operation,
      requiredSkills: [...operation.requiredSkills],
      accepts: [...operation.accepts],
      produces: [...operation.produces],
      defaultRisks: [...operation.defaultRisks],
    })
  }
  return validated.sort((left, right) => operationKey(left).localeCompare(operationKey(right), 'en'))
}


function findRoute(
  targetMediaType: string,
  inputMediaTypes: readonly string[],
  operations: readonly OperationRouteDescriptor[],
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

    for (const operation of operations) {
      if (current.steps.some(step => operationKey(step) === operationKey(operation))) continue
      const acceptsCurrent = operation.accepts.length === 0
        ? current.mediaType === '__source__'
        : operation.accepts.includes(current.mediaType)
      if (!acceptsCurrent) continue
      for (const produced of [...operation.produces].sort()) {
        queue.push({
          mediaType: produced,
          originMediaType: current.originMediaType,
          steps: [...current.steps, operation],
        })
      }
    }
  }

  workflowError('PLAN_OUTPUT_UNREACHABLE', 'no executable operation route can produce a requested output', {
    mediaType: targetMediaType,
  })
}


function intermediatePath(operation: OperationRouteDescriptor, index: number, mediaType: string): string {
  const mediaSlug = mediaType
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, 72) || 'artifact'
  return `work/workflow/artifacts/${operationSlug(operation)}/${String(index + 1).padStart(3, '0')}-${mediaSlug}`
}


function topologicalOperations(
  selected: ReadonlyMap<string, OperationRouteDescriptor>,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
): OperationRouteDescriptor[] {
  const remaining = new Set(selected.keys())
  const ordered: OperationRouteDescriptor[] = []
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter(key => [...(dependencies.get(key) ?? [])].every(dependency => !remaining.has(dependency)))
      .sort((left, right) => left.localeCompare(right, 'en'))
    if (ready.length === 0) workflowError('PLAN_DEPENDENCY_CYCLE', 'operation routes form a dependency cycle')
    for (const key of ready) {
      ordered.push(selected.get(key)!)
      remaining.delete(key)
    }
  }
  return ordered
}


export function compileOperationPlan(
  requirement: RequirementSpec,
  operations: readonly OperationRouteDescriptor[],
): WorkflowPlan {
  if (requirement.taskId.trim().length === 0) workflowError('REQUIREMENT_TASK_ID_REQUIRED', 'taskId is required')
  if (requirement.objective.trim().length === 0) workflowError('REQUIREMENT_OBJECTIVE_REQUIRED', 'objective is required')
  if (requirement.requestedOutputs.length === 0) {
    workflowError('REQUIREMENT_OUTPUT_REQUIRED', 'at least one requested output is required')
  }

  const sortedOperations = validateOperations(operations)
  const inputMediaTypes = requirement.availableInputs.flatMap(input => input.mediaType === undefined ? [] : [input.mediaType])
  const selected = new Map<string, OperationRouteDescriptor>()
  const dependencies = new Map<string, Set<string>>()
  const finalMediaByOperation = new Map<string, Set<string>>()
  const availableMediaTypes = new Set(inputMediaTypes)
  const producerByMediaType = new Map<string, string>()

  const requestedOutputs = [...requirement.requestedOutputs]
    .map(output => ({
      output,
      initialRouteLength: findRoute(output.mediaType, inputMediaTypes, sortedOperations).steps.length,
    }))
    .sort((left, right) => left.initialRouteLength - right.initialRouteLength
      || left.output.path.localeCompare(right.output.path, 'en')
      || left.output.mediaType.localeCompare(right.output.mediaType, 'en'))

  for (const { output: requestedOutput } of requestedOutputs) {
    const existingProducer = producerByMediaType.get(requestedOutput.mediaType)
    const route = existingProducer === undefined
      ? findRoute(requestedOutput.mediaType, [...availableMediaTypes], sortedOperations)
      : undefined
    const routeSteps = route?.steps ?? []
    for (const operation of routeSteps) {
      const key = operationKey(operation)
      selected.set(key, operation)
      if (!dependencies.has(key)) dependencies.set(key, new Set())
    }
    if (route !== undefined && routeSteps.length > 0) {
      const originProducer = producerByMediaType.get(route.originMediaType)
      const firstKey = operationKey(routeSteps[0]!)
      if (originProducer !== undefined && originProducer !== firstKey) dependencies.get(firstKey)!.add(originProducer)
    }
    for (let index = 1; index < routeSteps.length; index += 1) {
      dependencies.get(operationKey(routeSteps[index]!))!.add(operationKey(routeSteps[index - 1]!))
    }
    for (const operation of routeSteps) {
      const key = operationKey(operation)
      for (const mediaType of operation.produces) {
        availableMediaTypes.add(mediaType)
        if (!producerByMediaType.has(mediaType)) producerByMediaType.set(mediaType, key)
      }
    }
    const finalOperationKey = existingProducer
      ?? (routeSteps.at(-1) === undefined ? undefined : operationKey(routeSteps.at(-1)!))
    if (finalOperationKey === undefined) {
      workflowError('PLAN_OUTPUT_UNREACHABLE', 'no selected operation can materialize a requested output', {
        mediaType: requestedOutput.mediaType,
      })
    }
    const finalMedia = finalMediaByOperation.get(finalOperationKey) ?? new Set<string>()
    finalMedia.add(requestedOutput.mediaType)
    finalMediaByOperation.set(finalOperationKey, finalMedia)
  }

  const orderedOperations = topologicalOperations(selected, dependencies)
  const stageIdByOperation = new Map(
    orderedOperations.map((operation, index) => [
      operationKey(operation),
      `S${String(index + 1).padStart(3, '0')}-${operationSlug(operation)}`,
    ]),
  )
  const outputsByOperation = new Map<string, Array<{ path: string; mediaType: string }>>()

  for (const operation of orderedOperations) {
    const key = operationKey(operation)
    const outputs: Array<{ path: string; mediaType: string }> = []
    for (const [index, mediaType] of [...new Set(operation.produces)].sort().entries()) {
      const requested = requirement.requestedOutputs
        .filter(output => output.mediaType === mediaType && finalMediaByOperation.get(key)?.has(mediaType))
        .sort((left, right) => left.path.localeCompare(right.path, 'en'))
      if (requested.length > 0) outputs.push(...requested)
      else outputs.push({ path: intermediatePath(operation, index, mediaType), mediaType })
    }
    outputsByOperation.set(key, outputs)
  }

  const stages: StageSpec[] = orderedOperations.map(operation => {
    const key = operationKey(operation)
    const dependencyOperations = [...(dependencies.get(key) ?? [])].sort((left, right) => left.localeCompare(right, 'en'))
    const generatedInputs = dependencyOperations.flatMap(dependency =>
      (outputsByOperation.get(dependency) ?? []).filter(output => operation.accepts.includes(output.mediaType)),
    )
    const availableInputs: ArtifactRef[] = requirement.availableInputs.filter(input =>
      input.mediaType !== undefined && operation.accepts.includes(input.mediaType),
    )
    const outputs = outputsByOperation.get(key) ?? []
    const producesRequestedOutput = outputs.some(output => requirement.requestedOutputs.some(
      requested => requested.path === output.path && requested.mediaType === output.mediaType,
    ))
    return {
      id: stageIdByOperation.get(key)!,
      capability: operation.capability,
      operation: operation.operation,
      dependsOn: dependencyOperations.map(dependency => stageIdByOperation.get(dependency)!),
      skills: [...new Set(operation.requiredSkills)].sort(),
      inputs: [...availableInputs, ...generatedInputs],
      outputs,
      risks: [...new Set(operation.defaultRisks)].sort(),
      acceptance: producesRequestedOutput ? [...requirement.acceptance] : [],
    }
  })

  const plan: WorkflowPlan = {
    schemaVersion: '1.0',
    taskId: requirement.taskId,
    planVersion: 1,
    stages,
  }
  validatePlan(plan)
  return plan
}
