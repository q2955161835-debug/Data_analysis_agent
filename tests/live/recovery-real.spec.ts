import { spawnSync } from 'node:child_process'
import path from 'node:path'

import { describe, expect, test } from 'vitest'


const runner = path.resolve('scripts', 'live-failure-injection.mjs')


function runRecoveryGate(environment: Record<string, string | undefined>) {
  return spawnSync(process.execPath, [runner], {
    cwd: process.cwd(),
    env: { ...process.env, DA_RUN_LIVE_RECOVERY: '', DSH_HOME: '', ...environment },
    encoding: 'utf8',
    windowsHide: true,
  })
}


describe('real recovery gate', () => {
  test('fails closed without an explicit recovery opt-in', () => {
    const result = runRecoveryGate({})

    expect(result.status).toBe(1)
    expect(result.stdout.trim()).toBe('LIVE_RECOVERY_OPT_IN_REQUIRED')
  })

  test('reports the known Profile composition blocker instead of treating offline injection as live recovery', () => {
    const result = runRecoveryGate({
      DA_RUN_LIVE_RECOVERY: '1',
      DSH_HOME: 'D:\\synthetic-harness-home',
    })

    expect(result.status).toBe(1)
    expect(result.stdout.trim()).toBe('LIVE_RECOVERY_PROFILE_COMPOSITION_BLOCKED')
    expect(result.stdout).not.toContain('PASSED')
  })
})
