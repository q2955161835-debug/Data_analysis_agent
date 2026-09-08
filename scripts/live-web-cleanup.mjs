const blocked = code => ({ outcome: 'blocked', code })

export function safeWebRunLimits(options) {
  return {
    browser: options.browser, surfaceSmoke: options.surfaceSmoke,
    maxModelCalls: options.maxModelCalls, maxTokens: options.maxTokens, timeoutMs: options.timeoutMs,
  }
}

// Stopping the owned runtime first releases Windows directory watchers and
// prevents late session writes. Memoization also makes success/catch/finally
// share the same verified outcome without repeating filesystem mutations.
export function createWebRunFinalizer({ stopRuntime, cleanupSessions, removeData, removeProfile }) {
  let completion
  return () => completion ??= (async () => {
    try { await stopRuntime() } catch {
      return {
        runtimeCleanup: blocked('LIVE_WEB_OWNED_PROCESS_CLEANUP_FAILED'),
        sessionCleanup: blocked('LIVE_WEB_SESSION_CLEANUP_BLOCKED'),
        runDataCleanup: blocked('LIVE_WEB_RUN_DATA_CLEANUP_BLOCKED'),
        profileCleanup: blocked('LIVE_WEB_PROFILE_CLEANUP_BLOCKED'),
      }
    }
    let sessionCleanup
    try { sessionCleanup = await cleanupSessions() }
    catch { sessionCleanup = blocked('LIVE_WEB_SESSION_CLEANUP_BLOCKED') }
    let runDataCleanup = { outcome: 'removed' }
    try { await removeData() }
    catch { runDataCleanup = blocked('LIVE_WEB_RUN_DATA_CLEANUP_FAILED') }
    let profileCleanup = { outcome: 'removed' }
    try { await removeProfile() }
    catch { profileCleanup = blocked('LIVE_WEB_PROFILE_CLEANUP_FAILED') }
    return { runtimeCleanup: { outcome: 'stopped' }, sessionCleanup, runDataCleanup, profileCleanup }
  })()
}

export function assertWebRunCleanup(result) {
  const accepted = { runtimeCleanup: ['stopped'], sessionCleanup: ['removed', 'not-required'],
    runDataCleanup: ['removed'], profileCleanup: ['removed'] }
  for (const [key, outcomes] of Object.entries(accepted)) {
    if (!outcomes.includes(result?.[key]?.outcome)) {
      throw new Error(result?.[key]?.code ?? 'LIVE_WEB_CLEANUP_EVIDENCE_MISSING')
    }
  }
}
