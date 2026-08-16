export class SkillRuntimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'SkillRuntimeError'
  }
}


export function skillError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): never {
  throw new SkillRuntimeError(code, message, details)
}
