export interface FakeContext {
  harnessVersion: string
  profile: { bundles: string[] }
  tools: {
    definitions: unknown[]
    guards: Array<(execution: unknown) => string | undefined>
    register(definition: unknown): () => void
    guard(guard: (execution: unknown) => string | undefined): () => void
  }
  sessions: {
    source: { events: Array<{ seq: number; data?: Record<string, unknown>; eventId?: string }> }
    forks: unknown[][]
    get(id: string): unknown
    fork(...args: unknown[]): unknown
  }
  skills: {
    lastOptions?: unknown
    list(options: unknown): Promise<Array<{ name: string; description: string }>>
    get(name: string, options: unknown): Promise<{ name: string; description: string; content: string } | undefined>
  }
  approval: { outcome: string; requests: unknown[]; request(value: unknown): Promise<string> }
  sandbox: Record<string, never>
  workflows: Record<string, never>
  agent: { session: Record<string, never> }
  on(name: string, listener: (...args: any[]) => unknown): () => void
  listeners(name: string): Array<(...args: any[]) => unknown>
}


export function createFakeContext(): FakeContext {
  const eventListeners = new Map<string, Array<(...args: any[]) => unknown>>()
  const definitions: unknown[] = []
  const guards: Array<(execution: unknown) => string | undefined> = []
  const source = { events: [{ seq: 7, data: { eventId: 'evt-7' } }] }
  const context: FakeContext = {
    harnessVersion: '0.1.0-rc.6',
    profile: { bundles: ['@deepseek-ai/dsh-base'] },
    tools: {
      definitions,
      guards,
      register(definition) {
        definitions.push(definition)
        return () => {
          const index = definitions.indexOf(definition)
          if (index >= 0) definitions.splice(index, 1)
        }
      },
      guard(guard) {
        guards.push(guard)
        return () => {
          const index = guards.indexOf(guard)
          if (index >= 0) guards.splice(index, 1)
        }
      },
    },
    sessions: {
      source,
      forks: [],
      get(id) {
        return id === 'source' ? source : undefined
      },
      fork(...args) {
        this.forks.push(args)
        return { id: args[2] }
      },
    },
    skills: {
      async list(options) {
        this.lastOptions = options
        return [{ name: 'data-quality-provenance', description: 'Profile data quality' }]
      },
      async get(name, options) {
        this.lastOptions = options
        return name === 'data-quality-provenance'
          ? { name, description: 'Profile data quality', content: 'Inspect provenance.' }
          : undefined
      },
    },
    approval: {
      outcome: 'allowed-once',
      requests: [],
      async request(value) {
        this.requests.push(value)
        return this.outcome
      },
    },
    sandbox: {},
    workflows: {},
    agent: { session: {} },
    on(name, listener) {
      const listeners = eventListeners.get(name) ?? []
      listeners.push(listener)
      eventListeners.set(name, listeners)
      return () => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
    listeners(name) {
      return eventListeners.get(name) ?? []
    },
  }
  return context
}
