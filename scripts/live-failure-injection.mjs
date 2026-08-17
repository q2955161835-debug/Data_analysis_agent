import { pathToFileURL } from 'node:url'


function fail(code) { throw new Error(code) }


export function injectFirstWorkerTimeout(executeWorker) {
  if (typeof executeWorker !== 'function') fail('LIVE_RECOVERY_WORKER_EXECUTOR_INVALID')
  let injected = false
  return async (...args) => {
    if (!injected) {
      injected = true
      return {
        schemaVersion: '1.0',
        status: 'error',
        artifacts: [],
        warnings: [],
        error: {
          code: 'WORKER_TIMEOUT_INJECTED',
          message: 'Controlled first Worker timeout injection',
          retryable: true,
        },
        metrics: { elapsedMs: 0 },
      }
    }
    return executeWorker(...args)
  }
}


export function assertLiveRecoveryGate(environment = process.env) {
  if (environment.DA_RUN_LIVE_RECOVERY !== '1') fail('LIVE_RECOVERY_OPT_IN_REQUIRED')
  if (typeof environment.DSH_HOME !== 'string' || environment.DSH_HOME.length === 0) {
    fail('LIVE_RECOVERY_DSH_HOME_REQUIRED')
  }
}


export function knownLiveRecoveryBlock() {
  fail('LIVE_RECOVERY_PROFILE_COMPOSITION_BLOCKED')
}


export function stableLiveRecoveryFailure(error) {
  const message = error instanceof Error ? error.message : ''
  return /^LIVE_RECOVERY_[A-Z0-9_]+$/u.test(message) ? message : 'LIVE_RECOVERY_FAILED'
}


if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    assertLiveRecoveryGate()
    // Task3/4 has a documented Profile composition blocker. This runner is
    // deliberately non-passing until that actual preflight can be rerun.
    knownLiveRecoveryBlock()
  } catch (error) {
    process.stdout.write(`${stableLiveRecoveryFailure(error)}\n`)
    process.exitCode = 1
  }
}
