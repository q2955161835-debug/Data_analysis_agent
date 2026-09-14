import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { ProjectMonotonicToolDecision, ProjectToolCall } from '@data-analysis-agent/harness-adapter'

const NATIVE_READ_TOOLS = new Set(['read', 'glob', 'grep'])
const deny = (reason: string): ProjectMonotonicToolDecision => ({ kind: 'deny', reason })

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

// Native file tools have no taskId field. Their explicit absolute target is the
// task boundary; do not guess a current task or change the official arguments.
export function evaluateNativeTaskRead(call: ProjectToolCall, workspaceRoot?: string): ProjectMonotonicToolDecision | undefined {
  if (!NATIVE_READ_TOOLS.has(call.toolName)) return undefined
  if (workspaceRoot === undefined) return deny('POLICY_TASK_ID_REQUIRED')
  const args = call.args as Record<string, unknown> | undefined
  const target = call.toolName === 'read' ? args?.file_path : args?.path
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) {
    return deny('POLICY_NATIVE_ABSOLUTE_TASK_PATH_REQUIRED')
  }
  const tasksRoot = path.resolve(workspaceRoot, 'tasks')
  const absolute = path.resolve(target)
  const parts = path.relative(tasksRoot, absolute).split(path.sep)
  const taskId = parts[0] ?? ''
  if (!inside(tasksRoot, absolute) || !/^\d{8}-[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(taskId)
    || parts.length < 2 || !['input', 'doc', 'work', 'output'].includes(parts[1] ?? '')) return deny('POLICY_PATH_ESCAPE')
  if (call.taskId !== '' && call.taskId !== taskId) return deny('POLICY_TASK_ID_CHANGED')
  if (call.toolName === 'glob') {
    const pattern = args?.pattern
    if (typeof pattern !== 'string' || path.isAbsolute(pattern) || pattern.includes('\0')
      || pattern.replaceAll('\\', '/').split('/').includes('..') || /^[a-z]:/iu.test(pattern)) return deny('POLICY_PATH_ESCAPE')
  }
  try {
    // Reject links in every path component and in a recursive search subtree.
    // A lexical path inside a task must not expose another task through a link.
    const realWorkspace = realpathSync(workspaceRoot)
    if (!inside(realWorkspace, realpathSync(absolute))) return deny('POLICY_PATH_ESCAPE')
    let current = path.resolve(workspaceRoot)
    for (const part of path.relative(current, absolute).split(path.sep)) {
      current = path.join(current, part)
      if (lstatSync(current).isSymbolicLink()) return deny('POLICY_PATH_ESCAPE')
    }
    if (call.toolName !== 'read') {
      const pending = [absolute]
      let entries = 0
      while (pending.length > 0) {
        const candidate = pending.pop()!
        const stat = lstatSync(candidate)
        if (stat.isSymbolicLink()) return deny('POLICY_PATH_ESCAPE')
        if (++entries > 10_000) return deny('POLICY_NATIVE_SEARCH_BUDGET_EXCEEDED')
        if (stat.isDirectory()) pending.push(...readdirSync(candidate).map(name => path.join(candidate, name)))
      }
    }
    return { kind: 'allow' }
  } catch {
    return deny('POLICY_NATIVE_PATH_UNAVAILABLE')
  }
}
