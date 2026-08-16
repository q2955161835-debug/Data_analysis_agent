import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'

import { describe, expect, test } from 'vitest'


describe('profile installer dry run', () => {
  test('renders an explicit target list without writing DSH_HOME or leaking secrets', () => {
    const home = path.resolve('try', `profile-dry-run-${randomUUID()}`)
    const secret = 'profile-installer-secret'
    const result = spawnSync(process.execPath, [
      path.resolve('scripts/profile-install.mjs'),
      '--surface', 'web',
      '--profile', 'data-analysis',
      '--bundle-source', '0.1.0',
      '--dry-run',
    ], {
      encoding: 'utf8',
      env: { ...process.env, DSH_HOME: home, DEEPSEEK_API_KEY: secret },
    })

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain(secret)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({ surface: 'web', profile: 'data-analysis', dryRun: true })
    expect(report.targetFiles).toHaveLength(3)
    expect(report.targetFiles.every((target: string) => target.startsWith(home))).toBe(true)
    expect(existsSync(home)).toBe(false)
  })

  test('requires an explicit Harness home and a distributable bundle source', () => {
    const script = path.resolve('scripts/profile-install.mjs')
    const withoutHome = spawnSync(process.execPath, [
      script, '--surface', 'web', '--profile', 'data-analysis', '--bundle-source', '0.1.0', '--dry-run',
    ], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } })
    expect(withoutHome.status).toBe(2)
    expect(withoutHome.stderr).toContain('DSH_HOME_REQUIRED')

    const workspaceSource = spawnSync(process.execPath, [
      script, '--surface', 'headless', '--profile', 'data-analysis', '--bundle-source', 'workspace:*', '--dry-run',
    ], { encoding: 'utf8', env: { ...process.env, DSH_HOME: path.resolve('try', 'unused-profile-home') } })
    expect(workspaceSource.status).toBe(2)
    expect(workspaceSource.stderr).toContain('BUNDLE_SOURCE_NOT_DISTRIBUTABLE')
  })
})
