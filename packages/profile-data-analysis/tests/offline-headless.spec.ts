import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, test, vi } from 'vitest'

import { apply, composeOfflineSurface } from '../src/index.js'
import { createFakeProfileContext } from './offline-fixture.js'


describe('official Headless surface offline smoke', () => {
  test('composes the same bundle without Web rows or network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'))
    const entries = composeEntries(composeOfflineSurface('headless'))
    const names = entries.map(entry => entry.name)
    expect(names).toContain('@deepseek-ai/dsh-headless')
    expect(names).not.toContain('@deepseek-ai/dsh-web-app')
    expect(names).toContain('@data-analysis-agent/profile')

    const context = createFakeProfileContext()
    await apply(context, context.dataAnalysis)
    expect(context.systemPrompt.sections[0]?.text).toContain('多任务数据分析工作流')
    expect(context.handlers.get('tools/result')).toHaveLength(2)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })
})
