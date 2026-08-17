import { describe, expect, test } from 'vitest'

import {
  HarnessCapabilityError,
  classifyHarnessVersion,
  detectHarnessCapabilities,
  requireHarnessCapabilities,
} from '../src/index.js'
import { createFakeContext } from './fake-context.js'


describe('harness capability detection', () => {
  test('detects the complete public surface and ignores unknown upstream fields', () => {
    const context = Object.assign(createFakeContext(), { futureCapability: { enabled: true } })

    expect(detectHarnessCapabilities(context)).toEqual({
      version: '0.1.0-rc.6',
      profileBundles: true,
      toolsPreExecute: true,
      toolsResult: true,
      sessionEvents: true,
      sessionFork: true,
      approvals: true,
      skills: true,
      monotonicToolGuard: true,
      sandbox: true,
      structuredWorkflow: true,
    })
  })

  test('fails closed with a stable error when a required capability is missing', () => {
    const context = createFakeContext() as any
    delete context.approval
    const capabilities = detectHarnessCapabilities(context)

    expect(() => requireHarnessCapabilities(capabilities, ['approvals', 'skills'])).toThrowError(
      expect.objectContaining<Partial<HarnessCapabilityError>>({
        code: 'HARNESS_CAPABILITY_MISSING',
        missing: ['approvals'],
      }),
    )
  })

  test('does not read optional Cordis services that the calling plugin did not inject', () => {
    const source = Object.assign(createFakeContext(), {
      fiber: { inject: { tools: {}, sessions: {}, skills: {}, approval: {} } },
    }) as Record<string, unknown>
    const injected = new Set(['tools', 'sessions', 'skills', 'approval', 'on', 'fiber'])
    const context = new Proxy(source, {
      get(target, property, receiver) {
        if (typeof property === 'string' && !injected.has(property)) {
          throw new Error(`cannot get property "${property}" without inject`)
        }
        return Reflect.get(target, property, receiver)
      },
    })

    expect(detectHarnessCapabilities(context)).toEqual({
      version: 'unknown',
      profileBundles: false,
      toolsPreExecute: true,
      toolsResult: true,
      sessionEvents: true,
      sessionFork: true,
      approvals: true,
      skills: true,
      monotonicToolGuard: true,
      sandbox: false,
      structuredWorkflow: false,
    })
  })
})


describe('harness version classification', () => {
  test.each([
    ['0.1.0-rc.6', 'current-0.1'],
    ['0.1.0-rc.2', 'current-0.1'],
    ['0.0.1-rc.5', 'legacy-0.0'],
    ['future-build', 'unknown'],
  ])('classifies %s as %s', (version, expected) => {
    expect(classifyHarnessVersion(version).generation).toBe(expected)
  })
})
