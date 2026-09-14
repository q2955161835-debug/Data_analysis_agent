import { AsyncLocalStorage } from 'node:async_hooks'

import {
  detectHarnessCapabilities,
  type HarnessCapabilities,
} from './capabilities.js'
import {
  forkHarnessSession,
  listHarnessSkills,
  loadHarnessSkill,
  observeSessionEvents,
  recoverHarnessSession,
  requestHarnessApproval,
  type ProjectSessionEventSummary,
} from './sessions.js'
import {
  observeProjectToolResult,
  registerMonotonicGuard,
  registerProjectTool,
  registerToolPolicy,
  type ProjectMonotonicToolDecision,
  type ProjectToolCall,
  type ProjectToolDecision,
  type ProjectToolDefinition,
} from './tools.js'


export * from './capabilities.js'
export * from './credentials.js'
export * from './sessions.js'
export * from './tools.js'
export * from './version.js'


export interface HarnessBridge {
  readonly capabilities: HarnessCapabilities
  registerTool(definition: ProjectToolDefinition): () => void
  addMonotonicToolGuard(guard: (call: ProjectToolCall) => ProjectMonotonicToolDecision): () => void
  addToolPolicy(policy: (call: ProjectToolCall) => Promise<ProjectToolDecision>): () => void
  observeToolResult(listener: (call: ProjectToolCall, result: unknown) => void): () => void
  observeSessionEvent(listener: (event: ProjectSessionEventSummary) => void): () => void
  listSkills(cwd: string): Promise<Array<{ name: string; description: string }>>
  loadSkill(name: string, cwd: string): Promise<{ name: string; description: string; content: string }>
  requestApproval(request: { id: string; summary: string }): Promise<'approved' | 'denied' | 'cancelled'>
  forkSession(sourceSessionId: string, boundaryEventId: string, childSessionId: string): Promise<void>
  recoverSession(sessionId: string): Promise<import('./sessions.js').RecoveredHarnessSession>
}


export function createHarnessBridge(context: unknown): HarnessBridge {
  const executionScope = new AsyncLocalStorage<{ execution: unknown }>()
  return {
    capabilities: detectHarnessCapabilities(context),
    registerTool: definition => registerProjectTool(context, definition, executionScope),
    addMonotonicToolGuard: guard => registerMonotonicGuard(context, guard),
    addToolPolicy: policy => registerToolPolicy(context, policy),
    observeToolResult: listener => observeProjectToolResult(context, listener),
    observeSessionEvent: listener => observeSessionEvents(context, listener),
    listSkills: cwd => listHarnessSkills(context, cwd),
    loadSkill: (name, cwd) => loadHarnessSkill(context, name, cwd),
    requestApproval: request => requestHarnessApproval(context, request, executionScope.getStore()),
    forkSession: (source, boundary, child) => forkHarnessSession(context, source, boundary, child),
    recoverSession: sessionId => recoverHarnessSession(context, sessionId),
  }
}
