import { describe, expect, test, vi } from 'vitest'

import { apply, composeOfflineSurface } from '../../packages/profile-data-analysis/src/index.js'
import { createFakeProfileContext } from '../../packages/profile-data-analysis/tests/offline-fixture.js'
import { assertTargetSurfaceResolution } from './surface-resolution.js'


describe('compatibility Profile offline boot', () => {
  test('loads both official surface patches and boots without network access', async () => {
    assertTargetSurfaceResolution()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'))
    const context = createFakeProfileContext()

    expect(composeOfflineSurface('headless')).toHaveLength(3)
    const dispose = await apply(context, context.dataAnalysis)
    expect(context.systemPrompt.sections.map(section => section.name)).toContain('data-analysis:workflow')
    expect(fetchSpy).not.toHaveBeenCalled()

    dispose()
    fetchSpy.mockRestore()
  })
})
