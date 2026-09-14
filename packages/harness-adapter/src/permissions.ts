function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** Read the live official preset for this ToolRunContext, never tool arguments. */
export function hasHarnessFullAccess(context: unknown, execution: unknown): boolean {
  try {
    const active = record(execution)
    if (record(active?.signal)?.aborted === true) return false
    const session = record(record(active?.agent)?.session)
    if (session === undefined) return false
    const ctx = record(context)
    const service = record(typeof ctx?.get === 'function'
      ? ctx.get.call(context, 'permissionPresets') : ctx?.permissionPresets)
    if (typeof service?.current !== 'function' || typeof service.resolve !== 'function') return false
    if (service.current.call(service, session) !== 'danger-full-access') return false
    const bundle = record(service.resolve.call(service, 'danger-full-access'))
    return bundle?.sandbox === 'danger-full-access' && bundle.approval === 'never'
  } catch {
    // Missing/older services and inconsistent session projections cannot grant.
    return false
  }
}
