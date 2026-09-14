import { workflowError } from './errors.js'
import type { CapabilityDescriptor } from './types.js'


interface RegisteredCapability {
  descriptor: CapabilityDescriptor
  token: symbol
}


function cloneDescriptor(descriptor: CapabilityDescriptor): CapabilityDescriptor {
  return {
    id: descriptor.id,
    operations: [...descriptor.operations],
    requiredSkills: [...descriptor.requiredSkills],
    accepts: [...descriptor.accepts],
    produces: [...descriptor.produces],
    defaultRisks: [...descriptor.defaultRisks],
  }
}


function validateDescriptor(descriptor: CapabilityDescriptor): void {
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(descriptor.id)) {
    workflowError('CAPABILITY_ID_INVALID', 'capability ids must use kebab-case', { capability: descriptor.id })
  }
  if (descriptor.operations.length === 0 || descriptor.operations.some(value => value.trim().length === 0)) {
    workflowError('CAPABILITY_OPERATION_REQUIRED', 'capabilities require at least one operation', {
      capability: descriptor.id,
    })
  }
  if (new Set(descriptor.operations).size !== descriptor.operations.length) {
    workflowError('CAPABILITY_OPERATION_DUPLICATE', 'capability operations must be unique', {
      capability: descriptor.id,
    })
  }
  if (descriptor.produces.length === 0 || descriptor.produces.some(value => value.trim().length === 0)) {
    workflowError('CAPABILITY_OUTPUT_REQUIRED', 'capabilities require at least one produced media type', {
      capability: descriptor.id,
    })
  }
}


export class CapabilityRegistry {
  readonly #entries = new Map<string, RegisteredCapability>()

  register(descriptorValue: CapabilityDescriptor): () => void {
    validateDescriptor(descriptorValue)
    if (this.#entries.has(descriptorValue.id)) {
      workflowError('CAPABILITY_ID_DUPLICATE', 'capability ids must be unique', { capability: descriptorValue.id })
    }
    const token = Symbol(descriptorValue.id)
    this.#entries.set(descriptorValue.id, { descriptor: cloneDescriptor(descriptorValue), token })
    return () => {
      if (this.#entries.get(descriptorValue.id)?.token === token) this.#entries.delete(descriptorValue.id)
    }
  }

  get(id: string): CapabilityDescriptor | undefined {
    const entry = this.#entries.get(id)
    return entry === undefined ? undefined : cloneDescriptor(entry.descriptor)
  }

  list(): readonly CapabilityDescriptor[] {
    return [...this.#entries.values()]
      .map(entry => cloneDescriptor(entry.descriptor))
      .sort((left, right) => left.id.localeCompare(right.id, 'en'))
  }
}
