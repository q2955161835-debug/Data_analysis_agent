import { describe, expect, test } from 'vitest'

import { CapabilityRegistry } from '../src/capability-registry.js'
import type { CapabilityDescriptor } from '../src/types.js'


function descriptor(id: string): CapabilityDescriptor {
  return {
    id,
    operations: [`${id}.run`],
    requiredSkills: [],
    accepts: ['application/json'],
    produces: [`application/vnd.da.${id}+json`],
    defaultRisks: ['read'],
  }
}


describe('CapabilityRegistry', () => {
  test('registers, lists deterministically, and disposes only its own entry', () => {
    const registry = new CapabilityRegistry()
    const disposeStatistics = registry.register(descriptor('statistics'))
    registry.register(descriptor('quality'))

    expect(registry.list().map(item => item.id)).toEqual(['quality', 'statistics'])
    expect(registry.get('statistics')).toEqual(descriptor('statistics'))
    disposeStatistics()
    expect(registry.get('statistics')).toBeUndefined()
    expect(registry.list().map(item => item.id)).toEqual(['quality'])
  })

  test('rejects duplicate ids and returns defensive copies', () => {
    const registry = new CapabilityRegistry()
    const source = descriptor('quality')
    registry.register(source)

    expect(() => registry.register(descriptor('quality'))).toThrowError(
      expect.objectContaining({ code: 'CAPABILITY_ID_DUPLICATE' }),
    )
    source.operations.push('quality.mutated')
    const fetched = registry.get('quality')!
    fetched.operations.push('quality.consumer-mutation')
    expect(registry.get('quality')?.operations).toEqual(['quality.run'])
  })
})
