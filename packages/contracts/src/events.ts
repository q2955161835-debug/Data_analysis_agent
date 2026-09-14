export type WorkflowEventType =
  | 'plan.proposed'
  | 'plan.approved'
  | 'plan.revised'
  | 'stage.started'
  | 'stage.completed'
  | 'stage.blocked'
  | 'stage.failed'
  | 'stage.cancelled'
  | 'stage.retry-requested'
  | 'tool.requested'
  | 'tool.approved'
  | 'tool.denied'
  | 'artifact.published'
  | 'delivery.approved'

export interface WorkflowEvent<T = Record<string, unknown>> {
  schemaVersion: '1.0'
  eventId: string
  taskId: string
  runId: string
  stageId?: string
  type: WorkflowEventType
  occurredAt: string
  payload: T
}
