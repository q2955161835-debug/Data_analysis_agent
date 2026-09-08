import { expect, test } from 'vitest'
import { createHarnessBridge } from '../src/index.js'

test('routes overlapping tool approvals to their own official agent, callId and cancellation signal', async () => {
  const tools: any[] = []
  const requests: any[] = []
  const context = {
    tools: { register: (tool: unknown) => { tools.push(tool); return () => {} } },
    approval: { request: async (request: unknown) => { requests.push(request); return 'allowed-once' } },
  }
  const bridge = createHarnessBridge(context)
  let unblock!: () => void
  const waiting = new Promise<void>(resolve => { unblock = resolve })
  bridge.registerTool({ name: 'workflow_plan', description: 'Plan approval', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    execute: async args => {
      if (args === 'first') await waiting
      return bridge.requestApproval({ id: String(args), summary: String(args) })
    },
  })
  const first = { agent: { id: 'agent-1' }, name: 'workflow_plan', callId: 'call-1', signal: new AbortController().signal }
  const second = { agent: { id: 'agent-2' }, name: 'workflow_plan', callId: 'call-2', signal: new AbortController().signal }
  const pending = tools[0].execute('first', first)
  await expect(tools[0].execute('second', second)).resolves.toBe('approved')
  unblock()
  await expect(pending).resolves.toBe('approved')
  expect(requests).toEqual([
    { agent: second.agent, toolName: 'workflow_plan', callId: second.callId, signal: second.signal, reason: 'second' },
    { agent: first.agent, toolName: 'workflow_plan', callId: first.callId, signal: first.signal, reason: 'first' },
  ])
  expect(requests[0].agent).toBe(second.agent)
  expect(requests[1].signal).toBe(first.signal)
  await expect(bridge.requestApproval({ id: 'outside', summary: 'outside' })).rejects.toThrow('agent-scoped')
})

test('a tool missing its official agent cannot inherit an unrelated context agent', async () => {
  let registered: any
  const context = { agent: { id: 'unrelated' }, tools: { register: (tool: unknown) => { registered = tool } },
    approval: { request: () => { throw new Error('must not be called') } } }
  const bridge = createHarnessBridge(context)
  bridge.registerTool({ name: 'delivery_publish', description: 'Delivery approval', inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    execute: () => bridge.requestApproval({ id: 'missing', summary: 'missing' }),
  })
  await expect(registered.execute({}, { name: 'delivery_publish', signal: new AbortController().signal })).rejects.toThrow('agent-scoped')
  for (const malformed of [null, undefined, 0, 'missing']) {
    await expect(registered.execute({}, malformed)).rejects.toThrow('agent-scoped')
  }
})
