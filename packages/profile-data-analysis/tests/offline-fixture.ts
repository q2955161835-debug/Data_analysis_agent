import path from 'node:path'


type Handler = (...args: unknown[]) => unknown


export interface FakeProfileContext {
  harnessVersion: string
  profile: { bundles: string[] }
  tools: {
    catalog: Array<Record<string, unknown>>
    guards: Handler[]
    register(definition: Record<string, unknown>): () => void
    guard(handler: Handler): () => void
  }
  sessions: {
    get(id: string): { id: string; events: unknown[] }
    fork(): Promise<void>
  }
  skills: {
    list(): Promise<unknown[]>
    get(): Promise<unknown>
  }
  approval: { request(): Promise<string> }
  agent: { id: string }
  dataAnalysis: { workspaceRoot: string; projectRoot: string; pythonCommand: string }
  systemPrompt: {
    sections: Array<{ name: string; order: number; text: string }>
    section(value: { name: string; order: number; text: string }): () => void
  }
  handlers: Map<string, Handler[]>
  on(event: string, handler: Handler): () => void
  emit(event: string, ...args: unknown[]): void
}


export function createFakeProfileContext(): FakeProfileContext {
  const handlers = new Map<string, Handler[]>()
  const catalog: Array<Record<string, unknown>> = []
  const guards: Handler[] = []
  const sections: Array<{ name: string; order: number; text: string }> = []
  return {
    harnessVersion: '0.1.0-rc.6',
    profile: { bundles: [] },
    tools: {
      catalog,
      guards,
      register(definition) {
        catalog.push(definition)
        return () => { catalog.splice(catalog.indexOf(definition), 1) }
      },
      guard(handler) {
        guards.push(handler)
        return () => { guards.splice(guards.indexOf(handler), 1) }
      },
    },
    sessions: {
      get: (id) => ({ id, events: [] }),
      fork: async () => {},
    },
    skills: {
      list: async () => [],
      get: async () => undefined,
    },
    approval: { request: async () => 'allowed-once' },
    agent: { id: 'offline-agent' },
    dataAnalysis: {
      workspaceRoot: path.resolve('try', 'profile-offline-workspace'),
      projectRoot: path.resolve('.'),
      pythonCommand: process.execPath,
    },
    systemPrompt: {
      sections,
      section(value) {
        sections.push(value)
        return () => { sections.splice(sections.indexOf(value), 1) }
      },
    },
    handlers,
    on(event, handler) {
      const current = handlers.get(event) ?? []
      current.push(handler)
      handlers.set(event, current)
      return () => {
        handlers.set(event, (handlers.get(event) ?? []).filter(candidate => candidate !== handler))
      }
    },
    emit(event, ...args) {
      for (const handler of handlers.get(event) ?? []) handler(...args)
    },
  }
}
