import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

describe('Harness development entrypoints', () => {
  test.runIf(process.platform === 'win32')('fails closed without DSH_HOME and never echoes the DeepSeek key', () => {
    const secret = 'dev-entrypoint-secret-must-not-appear'
    const completed = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('scripts', 'dev.ps1')],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          DSH_HOME: '',
          DEEPSEEK_API_KEY: secret,
        },
      },
    )
    const output = `${completed.stdout}\n${completed.stderr}`

    expect(completed.status).not.toBe(0)
    expect(output).toContain('DSH_HOME is required')
    expect(output).not.toContain(secret)
  }, 15_000)

  test('keeps the Bash entrypoint aligned with the same prerequisites', () => {
    const source = readFileSync(path.resolve('scripts', 'dev.sh'), 'utf8')

    expect(source).toContain('command -v node')
    expect(source).toContain('corepack pnpm --version')
    expect(source).toContain('DA_PYTHON')
    expect(source).toContain('--profile')
    expect(source).not.toContain('DEEPSEEK_API_KEY')
  })
})
