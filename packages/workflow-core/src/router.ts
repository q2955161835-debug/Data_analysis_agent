import type { StageSpec, WorkflowPlan } from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'
import type { WorkflowState } from './state.js'


function stageOrder(left: StageSpec, right: StageSpec): number {
  return left.capability.localeCompare(right.capability, 'en') || left.id.localeCompare(right.id, 'en')
}


function mutates(stage: StageSpec): boolean {
  return stage.risks.includes('write') || stage.risks.includes('destructive')
}


export function nextRunnableStages(plan: WorkflowPlan, state: WorkflowState): StageSpec[] {
  validatePlan(plan)
  if (plan.taskId !== state.taskId || plan.planVersion !== state.planVersion) {
    workflowError('WORKFLOW_STATE_PLAN_MISMATCH', 'workflow state does not match the selected plan', {
      planTaskId: plan.taskId,
      stateTaskId: state.taskId,
      planVersion: plan.planVersion,
      statePlanVersion: state.planVersion,
    })
  }
  if (state.approvals[`plan:${plan.planVersion}`]?.decision !== 'approved') return []

  for (const stage of plan.stages) {
    if (state.stages[stage.id] === undefined) {
      workflowError('WORKFLOW_STATE_STAGE_MISSING', 'workflow state is missing a planned stage', { stageId: stage.id })
    }
  }

  const ready = plan.stages.filter(stage =>
    state.stages[stage.id]!.status === 'pending'
    && stage.dependsOn.every(dependency => state.stages[dependency]?.status === 'completed'),
  ).sort(stageOrder)
  const readOnly = ready.filter(stage => !mutates(stage))
  const firstMutating = ready.find(mutates)
  return [...readOnly, ...(firstMutating === undefined ? [] : [firstMutating])].sort(stageOrder)
}
