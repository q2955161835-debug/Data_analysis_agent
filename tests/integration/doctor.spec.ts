import { spawnSync } from 'node:child_process'
import path from 'node:path'

import { describe, expect, test } from 'vitest'


describe('offline doctor', () => {
  test('reports environment capability presence without network or secret values', () => {
    const secret = 'doctor-secret-must-never-appear'
    const completed = spawnSync(process.execPath, [path.resolve('scripts/doctor.mjs'), '--offline', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, DEEPSEEK_API_KEY: secret },
      timeout: 20_000,
    })

    expect(completed.status, completed.stderr).toBe(0)
    expect(completed.stdout).not.toContain(secret)
    const report = JSON.parse(completed.stdout)
    expect(report.mode).toBe('offline')
    expect(report.networkChecks).toBe(0)
    expect(report.credentials.deepseek.configured).toBe(true)
    expect(report.node.version).toMatch(/^v\d+/u)
    expect(report.python.available).toBe(true)
    expect(report.harness.resolvedVersion).toBe('0.1.0-rc.6')
    expect(report.harness.surfaceVersions).toMatchObject({
      '@deepseek-ai/cordis': '4.0.1',
      '@deepseek-ai/dsh-session': '0.1.0-rc.6',
      '@deepseek-ai/dsh-skill': '0.1.0-rc.6',
      '@deepseek-ai/dsh-tools': '0.1.0-rc.6',
      '@deepseek-ai/dsh-user-approval': '0.1.0-rc.6',
    })
    expect(report.adapter.monotonicToolGuard).toBe(true)
    expect(report.workspace.available).toBe(true)
  // Includes a separate Node process and the Python version probe.
  }, 30_000)
})
