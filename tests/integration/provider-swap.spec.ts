import { Context } from '@deepseek-ai/cordis'
import {
  createUserMessage,
  LlmAdapter,
  LlmRuntime,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, test } from 'vitest'


class ReplayAdapter extends LlmAdapter {
  readonly requests: Array<Pick<GenerateOptions, 'provider' | 'model' | 'messages'>> = []

  override async listModels(provider: string) {
    return [{ provider, id: 'replay-analysis-v1', name: 'Offline analysis replay' }]
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push({
      provider: options.provider,
      model: options.model,
      messages: options.messages,
    })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'replayed-result' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'replayed-result' } }
    yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}


async function runProviderNeutralBusinessTurn(llm: LlmRuntime): Promise<string> {
  const text: string[] = []
  for await (const chunk of llm.stream({
    provider: 'deepseek-official',
    model: 'replay-analysis-v1',
    messages: [createUserMessage({
      content: [{ type: 'text', text: 'summarize the offline fixture' }],
      source: { kind: 'user' },
    })],
  })) {
    if (chunk.type === 'text-delta') text.push(chunk.text)
  }
  return text.join('')
}


describe('provider swap integration', () => {
  const fibers: Array<{ dispose(): unknown }> = []

  afterEach(async () => {
    await Promise.all(fibers.splice(0).map(fiber => fiber.dispose()))
  })

  test('runs the business turn through an official LlmAdapter replay without provider-private response fields', async () => {
    const context = new Context()
    const fiber = context.plugin(LlmRuntime)
    fibers.push(fiber)
    await fiber
    const adapter = new ReplayAdapter()
    context.llm.registerAdapter(['deepseek-official'], adapter)

    await expect(runProviderNeutralBusinessTurn(context.llm)).resolves.toBe('replayed-result')
    await expect(context.llm.listModels('deepseek-official')).resolves.toEqual([
      { provider: 'deepseek-official', id: 'replay-analysis-v1', name: 'Offline analysis replay' },
    ])
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]).toMatchObject({
      provider: 'deepseek-official',
      model: 'replay-analysis-v1',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'summarize the offline fixture' }] }],
    })
    expect(Object.keys(adapter.requests[0]!)).toEqual(['provider', 'model', 'messages'])
  })
})
