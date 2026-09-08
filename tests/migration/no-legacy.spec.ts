import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const fromRoot = (...parts: string[]) => resolve(repoRoot, ...parts)

interface LegacyMapItem {
  source: string
  target: string | null
  disposition: 'migrate' | 'replace-by-harness' | 'delete-product-scope'
  preservingTests: string[]
}

const legacyMap = JSON.parse(
  readFileSync(fromRoot('try', 'migration', 'legacy-test-map.json'), 'utf8'),
) as { schemaVersion: string; items: LegacyMapItem[] }

describe('legacy removal', () => {
  it.each([
    'apps/web',
    'server',
    'infra/web.Dockerfile',
    'infra/server.Dockerfile',
    'infra/docker-compose.yml',
    'sandbox/runner.py',
    '.dockerignore',
  ])('removes the cancelled Web SaaS path: %s', (path) => {
    expect(existsSync(fromRoot(path))).toBe(false)
  })

  it('keeps every migration-map source removed and every preserving test present', () => {
    expect(legacyMap.schemaVersion).toBe('1.0')
    expect(legacyMap.items.length).toBeGreaterThan(0)

    for (const item of legacyMap.items) {
      expect(existsSync(fromRoot(item.source)), `${item.source} still exists`).toBe(false)
      expect(item.preservingTests.length, `${item.source} has no preserving test`).toBeGreaterThan(0)
      for (const testPath of item.preservingTests) {
        expect(existsSync(fromRoot(testPath)), `${testPath} is missing`).toBe(true)
      }
      if (item.disposition === 'migrate') {
        expect(item.target, `${item.source} has no migration target`).not.toBeNull()
        expect(existsSync(fromRoot(item.target!)), `${item.target} is missing`).toBe(true)
      }
    }
  })

  it('exposes only the Harness-era environment-variable ledger', () => {
    const configuredKeys = readFileSync(fromRoot('.env.example'), 'utf8')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
      .map((line) => line.slice(0, line.indexOf('=')))

    expect(configuredKeys).toEqual([
      'DA_HARNESS_PROFILE',
      'DA_HARNESS_COMPAT_CHANNEL',
      'DA_WORKSPACE_ROOT',
      'DA_PROJECT_ROOT',
      'DA_PYTHON',
      'DA_WORKER_TIMEOUT_SEC',
      'DA_WORKER_MAX_OUTPUT_BYTES',
      'DSH_HOME',
      'DEEPSEEK_API_KEY',
      'DEEPSEEK_BASE_URL',
      'DA_RUN_LIVE_HEADLESS',
      'DA_HEADLESS_WORKFLOW_SPEC',
      'DA_LIVE_MAX_MODEL_CALLS',
      'DA_LIVE_MAX_TOKENS',
      'DA_LIVE_WORKER_CALL_DIGEST_1',
      'DA_LIVE_WORKER_CALL_DIGEST_2',
      'DA_RUN_LIVE_WEB',
      'DA_LIVE_WEB_URL',
      'DA_LIVE_WEB_CHANNEL',
      'DA_LIVE_WEB_PLAYWRIGHT_TIMEOUT_MS',
      'DA_LIVE_WEB_TASK_ID',
      'DA_LIVE_WEB_TASK_ROOT',
      'DA_LIVE_WEB_MODEL',
      'DA_LIVE_WEB_EVIDENCE_FILE',
      'DA_LIVE_WEB_DEADLINE',
      'DA_LIVE_WEB_MODE',
      'DA_RUN_LIVE_RECOVERY',
      'DA_RECOVERY_CONTROL_ROOT',
      'DA_RECOVERY_PHASE',
      'DSH_TELEMETRY_DISABLED',
    ])
  })

  it('keeps active entrypoints free of the cancelled stack', () => {
    const activeEntrypoints = [
      'README.md',
      'package.json',
      'scripts/dev.ps1',
      'scripts/dev.sh',
    ]
      .map((path) => readFileSync(fromRoot(path), 'utf8'))
      .join('\n')

    expect(activeEntrypoints).not.toMatch(/FastAPI|Next\.js|Uvicorn|uvicorn|Docker Compose|NEXT_PUBLIC_|DATABASE_URL|JWT_SECRET/u)
    expect(activeEntrypoints).toContain('DeepSeek Harness')
    expect(activeEntrypoints).toContain('--profile')
  })
})
