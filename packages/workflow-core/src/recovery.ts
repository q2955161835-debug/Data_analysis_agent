import type { WorkflowPlan } from '@data-analysis-agent/contracts'

import { workflowError } from './errors.js'
import { validatePlan } from './plan-validator.js'
import { nextRunnableStages } from './router.js'
import type { WorkflowStageState, WorkflowState } from './state.js'


export interface ResumeDecision {
  kind: 'resume-stage' | 'replan' | 'await-approval' | 'blocked' | 'complete'
  stageId?: string
  reason: string
}


function decision(
  kind: ResumeDecision['kind'],
  reason: string,
  stageId?: string,
): ResumeDecision {
  return { kind, ...(stageId === undefined ? {} : { stageId }), reason }
}


function stageState(state: WorkflowState, stageId: string): WorkflowStageState {
  const stage = state.stages[stageId]
  if (stage === undefined) {
    workflowError('WORKFLOW_STATE_STAGE_MISSING', 'workflow state is missing a planned stage', { stageId })
  }
  return stage
}


function runningDecision(
  state: WorkflowState,
  plan: WorkflowPlan,
  stageId: string,
  stage: WorkflowStageState,
): ResumeDecision {
  const spec = plan.stages.find(candidate => candidate.id === stageId)!
  const published = new Set(state.artifacts.map(artifact => artifact.path))
  const publishedOutputs = spec.outputs.filter(output => published.has(output.path)).length
  if (stage.lastEventType === 'artifact.published') {
    if (spec.outputs.length > 0 && publishedOutputs === spec.outputs.length) {
      return decision('resume-stage', 'FINALIZE_PUBLISHED_OUTPUTS', stageId)
    }
    return decision('blocked', 'PARTIAL_OUTPUT_REQUIRES_VERIFICATION', stageId)
  }
  if (stage.lastEventType === 'tool.approved') {
    return decision('await-approval', 'RECOVERY_SIDE_EFFECT_UNCERTAIN', stageId)
  }
  if (stage.lastEventType === 'stage.started') {
    return decision('resume-stage', 'RESUME_BEFORE_TOOL', stageId)
  }
  return decision('await-approval', 'RECOVERY_STATE_UNCERTAIN', stageId)
}


export function decideResume(state: WorkflowState, plan: WorkflowPlan): ResumeDecision {
  validatePlan(plan)
  if (state.taskId !== plan.taskId || state.planVersion !== plan.planVersion) {
    workflowError('WORKFLOW_STATE_PLAN_MISMATCH', 'workflow state does not match the selected plan')
  }
  const ordered = plan.stages.map(stage => [stage.id, stageState(state, stage.id)] as const)
  if (state.approvals[`plan:${plan.planVersion}`]?.decision !== 'approved') {
    return decision('await-approval', 'PLAN_APPROVAL_REQUIRED')
  }
  if (ordered.every(([, stage]) => stage.status === 'completed')) {
    return decision('complete', 'WORKFLOW_COMPLETE')
  }

  const awaiting = ordered.find(([, stage]) => stage.status === 'awaiting_approval')
  if (awaiting !== undefined) return decision('await-approval', 'APPROVAL_PENDING', awaiting[0])

  const running = ordered.find(([, stage]) => stage.status === 'running')
  if (running !== undefined) return runningDecision(state, plan, running[0], running[1])

  const failed = ordered.find(([, stage]) => stage.status === 'failed')
  if (failed !== undefined) {
    return failed[1].lastError?.retryable === true
      ? decision('await-approval', 'EXPLICIT_RETRY_REQUIRED', failed[0])
      : decision('replan', 'NON_RETRYABLE_FAILURE', failed[0])
  }

  const cancelled = ordered.find(([, stage]) => stage.status === 'cancelled')
  if (cancelled !== undefined) {
    return decision('await-approval', 'CANCELLED_RESUME_REQUIRED', cancelled[0])
  }

  const blocked = ordered.find(([, stage]) => stage.status === 'blocked')
  if (blocked !== undefined) return decision('blocked', 'BLOCKING_CONDITION_REMAINS', blocked[0])

  const runnable = nextRunnableStages(plan, state)[0]
  if (runnable !== undefined) return decision('resume-stage', 'RESUME_PENDING_STAGE', runnable.id)
  return decision('blocked', 'WORKFLOW_DEPENDENCY_BLOCKED')
}
