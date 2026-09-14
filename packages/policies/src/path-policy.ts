import path from 'node:path'

import type {
  ProjectMonotonicToolDecision,
  ProjectToolCall,
} from '@data-analysis-agent/harness-adapter'


export interface TaskBoundary {
  taskId: string
  taskRoot: string
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


export function equivalentTaskPath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left)
  const normalizedRight = path.resolve(right)
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}


function isCredentialKey(key: string): boolean {
  return /(?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|passwd|secret|cookie|authorization)/iu.test(key)
}


function containsCredential(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.some(item => containsCredential(item, seen))
  return Object.entries(value as Record<string, unknown>).some(([key, child]) =>
    (isCredentialKey(key) && child !== undefined && child !== null && child !== '')
    || containsCredential(child, seen),
  )
}


function requestsIrreversibleDelete(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.some(item => requestsIrreversibleDelete(item, seen))
  return Object.entries(value as Record<string, unknown>).some(([key, child]) =>
    (/(?:permanentdelete|forcedelete|purge|irreversible)/iu.test(key) && child === true)
    || requestsIrreversibleDelete(child, seen),
  )
}


function isPathKey(key: string): boolean {
  return /(?:path|paths|dir|directory|root)$/iu.test(key) && !/^taskroot$/iu.test(key)
}


function collectPaths(value: unknown, result: string[] = [], seen = new Set<object>()): string[] {
  if (typeof value !== 'object' || value === null) return result
  if (seen.has(value)) return result
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, result, seen)
    return result
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isPathKey(key)) {
      if (typeof child === 'string') result.push(child)
      if (Array.isArray(child)) {
        for (const item of child) if (typeof item === 'string') result.push(item)
      }
    }
    collectPaths(child, result, seen)
  }
  return result
}


function isSafeRelativePath(value: string): boolean {
  const normalized = value.replaceAll('\\', '/')
  if (normalized.length === 0 || normalized.includes('\0')) return false
  if (path.isAbsolute(value) || /^[a-z]:\//iu.test(normalized) || normalized.startsWith('//')) return false
  const parts = normalized.split('/').filter(part => part !== '' && part !== '.')
  return parts.every(part => part !== '..' && part.length <= 200 && part === part.trim()
    && !/[<>:"|?*\u0000-\u001f]/u.test(part) && !/[. ]$/u.test(part)
    && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(part))
}


export function evaluateMonotonicBoundary(
  call: ProjectToolCall,
  boundary: TaskBoundary,
): ProjectMonotonicToolDecision {
  const args = record(call.args)
  if (call.taskId !== boundary.taskId || (args?.taskId !== undefined && args.taskId !== boundary.taskId)) {
    return { kind: 'deny', reason: 'POLICY_TASK_ID_CHANGED' }
  }
  if (typeof args?.taskRoot === 'string' && !equivalentTaskPath(args.taskRoot, boundary.taskRoot)) {
    return { kind: 'deny', reason: 'POLICY_TASK_ROOT_CHANGED' }
  }
  if (containsCredential(call.args)) {
    return { kind: 'deny', reason: 'POLICY_CREDENTIAL_IN_ARGUMENTS' }
  }
  if (requestsIrreversibleDelete(call.args)) {
    return { kind: 'deny', reason: 'POLICY_IRREVERSIBLE_DELETE_DENIED' }
  }
  if (collectPaths(call.args).some(candidate => !isSafeRelativePath(candidate))) {
    return { kind: 'deny', reason: 'POLICY_PATH_ESCAPE' }
  }
  return { kind: 'allow' }
}


export function affectedPaths(args: unknown): string[] {
  return [...new Set(collectPaths(args))].sort()
}
