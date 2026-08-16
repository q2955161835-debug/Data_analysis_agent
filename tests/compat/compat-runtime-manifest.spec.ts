import path from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  ADAPTER_HARNESS_DEPENDENCIES,
  runtimeManifest,
} from '../../scripts/compat-install.mjs'


describe('compat runtime manifest', () => {
  test('pins every credential-probe Harness dependency to the target channel version', () => {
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
