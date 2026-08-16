import { describe, expect, test } from 'vitest'

import { createHarnessBridge } from '../../packages/harness-adapter/src/index.js'
import { createFakeContext } from '../../packages/harness-adapter/tests/fake-context.js'
import { assertTargetSurfaceResolution } from './surface-resolution.js'


describe('compatibility Adapter contract', () => {
  test('resolves the requested Harness surfaces and retains the stable bridge seam', () => {
    assertTargetSurfaceResolution()
    const context = createFakeContext()
    const bridge = createHarnessBridge(context)

    expect(bridge.capabilities).toMatchObject({
      profileBundles: true,
      toolsPreExecute: true,
      toolsResult: true,
      sessionEvents: true,
      approvals: true,
      skills: true,
      monotonicToolGuard: true,
    })
    const dispose = bridge.registerTool({ name: 'compatibility_probe' } as never)
    expect(context.tools.definitions).toHaveLength(1)
    dispose()
    expect(context.tools.definitions).toHaveLength(0)
  })
})
