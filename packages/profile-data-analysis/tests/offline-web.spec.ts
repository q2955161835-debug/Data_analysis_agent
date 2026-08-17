import { readFileSync } from 'node:fs'
import path from 'node:path'

import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, test, vi } from 'vitest'

import { apply, composeOfflineSurface } from '../src/index.js'
import { createFakeProfileContext } from './offline-fixture.js'


describe('official Web surface offline smoke', () => {
  test('composes the bundle and activates its prompt/event seams without network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'))
    const layers = composeOfflineSurface('web')
    const entries = composeEntries(layers)
    const names = entries.map(entry => entry.name)
    expect(names).toContain('@deepseek-ai/dsh-web-app')
    expect(names).toContain('@deepseek-ai/dsh-tools')
    expect(names).toContain('@data-analysis-agent/profile')

    const replay = readFileSync(path.resolve('tests/fixtures/harness/fake-provider.jsonl'), 'utf8').trim()
    expect(JSON.parse(replay)).toHaveProperty('response')
    const context = createFakeProfileContext()
    await apply(context, context.dataAnalysis)
    expect(context.systemPrompt.sections.map(section => section.name)).toContain('data-analysis:workflow')
    expect(context.handlers.get('session/event')).toHaveLength(1)
    context.emit('session/event', { id: 'offline-session' }, { type: 'turn/end' })
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })
})
