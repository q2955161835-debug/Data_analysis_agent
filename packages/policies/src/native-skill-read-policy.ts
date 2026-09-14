import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { ProjectMonotonicToolDecision, ProjectToolCall } from '@data-analysis-agent/harness-adapter'

// Core Skills already expose their reference paths to the model. Permit only
// their Markdown references, never arbitrary files next to the installation.
export function evaluateNativeSkillRead(call: ProjectToolCall, coreRoot?: string,
  approvedNames: readonly string[] = []): ProjectMonotonicToolDecision | undefined {
  if (call.toolName !== 'read' || coreRoot === undefined) return undefined
  const target = (call.args as Record<string, unknown> | undefined)?.file_path
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) return undefined
  const root = path.resolve(coreRoot)
  const absolute = path.resolve(target)
  const parts = path.relative(root, absolute).split(path.sep)
  if (!approvedNames.includes(parts[0] ?? '') || parts[1] !== 'references'
    || parts.length < 3 || path.extname(absolute).toLowerCase() !== '.md') return undefined
  try {
    let current = root
    for (const part of parts) {
      current = path.join(current, part)
      if (lstatSync(current).isSymbolicLink()) return { kind: 'deny', reason: 'POLICY_PATH_ESCAPE' }
    }
    const relative = path.relative(realpathSync(root), realpathSync(absolute))
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
      || !lstatSync(absolute).isFile()) return { kind: 'deny', reason: 'POLICY_PATH_ESCAPE' }
    return { kind: 'allow' }
  } catch { return { kind: 'deny', reason: 'POLICY_NATIVE_PATH_UNAVAILABLE' } }
}
