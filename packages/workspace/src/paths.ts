import { realpath } from 'node:fs/promises'
import path from 'node:path'


const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu
const SAFE_SLUG = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u


export function validateTaskDate(value: string): void {
  if (!/^\d{8}$/u.test(value)) throw new Error('TASK_DATE_INVALID: expected YYYYMMDD')
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(4, 6))
  const day = Number(value.slice(6, 8))
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error('TASK_DATE_INVALID: calendar date does not exist')
  }
}


export function validateTaskSlug(value: string): void {
  if (!SAFE_SLUG.test(value) || WINDOWS_RESERVED.test(value) || value.length > 60) {
    throw new Error('TASK_SLUG_INVALID: use letters, numbers, Chinese characters, and single hyphens')
  }
}


export function validateTaskId(value: string): void {
  const separator = value.indexOf('-')
  if (separator !== 8) throw new Error('TASK_ID_INVALID')
  validateTaskDate(value.slice(0, 8))
  validateTaskSlug(value.slice(9))
}


export function resolveWorkspaceRoot(value: string): string {
  if (value.trim().length === 0) throw new Error('WORKSPACE_ROOT_REQUIRED')
  return path.resolve(value)
}


export function containedPath(root: string, ...segments: string[]): string {
  const resolvedRoot = path.resolve(root)
  const candidate = path.resolve(resolvedRoot, ...segments)
  if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error('WORKSPACE_PATH_ESCAPE')
  }
  return candidate
}


export async function assertExistingDirectoryContained(workspaceRoot: string, candidate: string): Promise<void> {
  const realRoot = await realpath(workspaceRoot)
  const realCandidate = await realpath(candidate)
  if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error('WORKSPACE_REPARSE_ESCAPE')
  }
}


export function formatDate(value: string): string {
  validateTaskDate(value)
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
}
