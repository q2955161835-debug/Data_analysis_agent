import { randomUUID } from 'node:crypto'

import type { ArtifactRecord, WorkflowEvent } from '@data-analysis-agent/contracts'
import type { ApprovalRequest } from '@data-analysis-agent/policies'
import type { WorkflowState } from '@data-analysis-agent/workflow-core'

import { waitForApproval } from './approval-wait.js'
import type { DeliveryPublishRequest } from './delivery-tool.js'
import { DataAnalysisToolError } from './worker-tool.js'


export interface DeliveryLifecycleOptions {
  appendWorkflowEvents(events: readonly WorkflowEvent[]): Promise<void>
  getState(taskId: string): Promise<WorkflowState>
  requestApproval(request: { id: string; summary: string }): Promise<'approved' | 'denied' | 'cancelled'>
  now(): string
}


export class DeliveryLifecycle {
  #started = false

  constructor(
    private readonly options: DeliveryLifecycleOptions,
    private readonly request: DeliveryPublishRequest,
    private readonly signal: AbortSignal,
  ) {}

  private event(type: WorkflowEvent['type'], payload: Record<string, unknown>): WorkflowEvent {
    return {
      schemaVersion: '1.0', eventId: randomUUID(), taskId: this.request.taskId,
      stageId: this.request.stageId, runId: this.request.runId,
      type, occurredAt: this.options.now(), payload,
    }
  }

  async approve(approval: ApprovalRequest, initialState: WorkflowState): Promise<void> {
    if (initialState.approvals[`plan:${initialState.planVersion}`]?.decision !== 'approved') {
      throw new DataAnalysisToolError('DELIVERY_PLAN_APPROVAL_REQUIRED', 'The current plan must be approved')
    }
    if (initialState.stages[this.request.stageId]?.status !== 'pending') {
      throw new DataAnalysisToolError('DELIVERY_STAGE_NOT_PENDING', 'Publication requires a pending delivery stage')
    }
    await this.options.appendWorkflowEvents([
      this.event('stage.started', {}), this.event('tool.requested', { requestId: approval.id }),
    ])
    this.#started = true
    const decision = await waitForApproval(
      () => this.options.requestApproval({
        id: approval.id,
        summary: `${approval.summary}; requestDigest=${approval.requestDigest}\n`
          + this.request.artifacts.map(artifact => `${artifact.path} (${artifact.sha256})`).join('\n'),
      }),
      this.signal,
      () => new DataAnalysisToolError('DELIVERY_CANCELLED', 'Delivery was cancelled'),
    )
    if (decision !== 'approved') {
      await this.options.appendWorkflowEvents([this.event('tool.denied', {
        requestId: approval.id, actor: 'harness-user', requestDigest: approval.requestDigest,
      })])
      throw new DataAnalysisToolError('DELIVERY_APPROVAL_DENIED', 'The official Harness delivery approval was not granted')
    }
    const current = await this.options.getState(this.request.taskId)
    if (current.planVersion !== initialState.planVersion
      || current.approvals[`plan:${current.planVersion}`]?.decision !== 'approved') {
      throw new DataAnalysisToolError('DELIVERY_APPROVAL_STALE', 'The workflow changed during approval')
    }
    await this.options.appendWorkflowEvents([this.event('delivery.approved', {
      requestId: approval.id, actor: 'harness-user', requestDigest: approval.requestDigest,
    })])
  }

  async complete(published: readonly ArtifactRecord[]): Promise<void> {
    if (this.signal.aborted) throw new DataAnalysisToolError('DELIVERY_CANCELLED', 'Delivery was cancelled')
    await this.options.appendWorkflowEvents([
      ...published.map(artifact => this.event('artifact.published', { artifact })),
      this.event('stage.completed', {}),
    ])
  }

  async fail(): Promise<void> {
    if (!this.#started) return
    const stage = (await this.options.getState(this.request.taskId)).stages[this.request.stageId]
    if (stage?.activeRunId !== this.request.runId || !['running', 'awaiting_approval'].includes(stage.status)) return
    if (this.signal.aborted) {
      await this.options.appendWorkflowEvents([this.event('stage.cancelled', { reason: 'Delivery was cancelled' })])
    } else {
      await this.options.appendWorkflowEvents([this.event(stage.status === 'running' ? 'stage.failed' : 'stage.blocked', {
        error: { code: 'DELIVERY_PUBLICATION_FAILED', message: 'Delivery did not complete', retryable: true },
      })])
    }
  }
}
