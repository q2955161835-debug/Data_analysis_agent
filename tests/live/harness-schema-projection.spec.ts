import { assertObjectJsonSchema, assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { parseWorkerResponse } from '../../packages/contracts/src/index.js'
import { createHarnessBridge } from '../../packages/harness-adapter/src/index.js'
import { installDataAnalysisTools } from '../../packages/tools/src/index.js'

import { describe, expect, test } from 'vitest'


describe('DeepSeek Harness schema boundary', () => {
  test('registers every project Tool with the RC.6 enforced JSON Schema subset', () => {
    const definitions: Array<Record<string, unknown>> = []
    const context = {
      tools: {
        register(definition: Record<string, unknown>) {
          definitions.push(definition)
          return () => {}
        },
      },
    }
    const dispose = installDataAnalysisTools(createHarnessBridge(context), {
      executeWorker: async () => ({ schemaVersion: '1.0', status: 'ok', artifacts: [], warnings: [], metrics: { elapsedMs: 0 } }),
      taskRootFor: () => 'D:\\workspace\\tasks\\task-1',
      getState: async () => ({ taskId: 'task-1', planVersion: 1, stages: {}, approvals: {}, artifacts: [] }),
    })

    expect(definitions.map(definition => definition.name)).toEqual(['workflow_plan', 'worker_run', 'scraping_run', 'delivery_publish'])
    for (const definition of definitions) {
      assertObjectJsonSchema(definition.parameters)
      assertSupportedJsonSchema((definition.output as { schema: unknown }).schema)
    }
    const workerOutput = definitions.find(definition => definition.name === 'worker_run')!.output as { schema: any }
    const nullableResponse = {
      schemaVersion: '1.0', status: 'error', artifacts: [], warnings: [], error: null,
      metrics: { elapsedMs: 0, rowsRead: null, rowsWritten: null },
    }
    expect(validateJsonSchemaValue(workerOutput.schema, nullableResponse)).toEqual([])
    expect(parseWorkerResponse(nullableResponse)).toEqual(nullableResponse)
    expect(() => parseWorkerResponse({
      ...nullableResponse,
      metrics: { elapsedMs: 0, rowsRead: -1, rowsWritten: null },
    })).toThrow()
    dispose()
  })
})
