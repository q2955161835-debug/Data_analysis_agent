import { describe, expect, test } from 'vitest'

import { ContractValidationError, parseWorkflowEvent, workflowEventSchema } from '../../packages/contracts/src/index.js'


function validEvent() {
  return {
    schemaVersion: '1.0',
    eventId: 'evt-1',
    taskId: '20260816-events',
    runId: 'run-001',
    type: 'stage.retry-requested',
    stageId: 'S001-quality',
    occurredAt: '2026-08-16T01:00:00.000Z',
    payload: { reason: 'synthetic retry' },
  }
}


describe('workflow event contract', () => {
  test('accepts the explicit retry event and publishes a strict schema', () => {
    expect(parseWorkflowEvent(validEvent()).type).toBe('stage.retry-requested')
    expect(workflowEventSchema.additionalProperties).toBe(false)
  })

  test('accepts an explicit user cancellation event', () => {
    expect(parseWorkflowEvent({
      ...validEvent(), eventId: 'evt-cancel', type: 'stage.cancelled', payload: { reason: 'user cancelled' },
    }).type).toBe('stage.cancelled')
  })

  test.each([
    { schemaVersion: '2.0' },
    { type: 'stage.restarted' },
    { occurredAt: '2026-08-16 01:00:00' },
  ])('rejects unsupported or non-canonical event fields: %o', (override) => {
    expect(() => parseWorkflowEvent({ ...validEvent(), ...override })).toThrowError(
      expect.objectContaining<Partial<ContractValidationError>>({ code: 'CONTRACT_SCHEMA_INVALID' }),
    )
  })
})
