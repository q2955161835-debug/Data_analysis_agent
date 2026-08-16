import path from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  ADAPTER_HARNESS_DEPENDENCIES,
  runtimeManifest,
} from '../../scripts/compat-install.mjs'


describe('compat runtime manifest', () => {
  test('pins every credential-probe Harness dependency to the target channel version', () => {
    expect([...ADAPTER_HARNESS_DEPENDENCIES].sort()).toEqual([
      '@deepseek-ai/dsh-anonymous-user-id',
      '@deepseek-ai/dsh-credentials',
      '@deepseek-ai/dsh-invariants',
      '@deepseek-ai/dsh-launch-environment',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-llm-deepseek',
      '@deepseek-ai/dsh-settings',
      '@deepseek-ai/dsh-timeout',
    ])
    const targetVersion = '0.1.0-rc.2'
    const manifest = runtimeManifest(
      targetVersion,
      [],
      process.cwd(),
      path.resolve('try', 'compat', 'manifest-test', 'artifacts'),
    )

    for (const packageName of ADAPTER_HARNESS_DEPENDENCIES) {
      expect(manifest.dependencies[packageName]).toBe(targetVersion)
    }
  })
})
