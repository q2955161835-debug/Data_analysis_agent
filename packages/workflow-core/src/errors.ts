export class WorkflowCoreError extends Error {
  readonly code: string
  readonly details: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(`${code}: ${message}`)
    this.name = 'WorkflowCoreError'
    this.code = code
    this.details = details
  }
}


export function workflowError(
  code: string,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): never {
  throw new WorkflowCoreError(code, message, details)
}
