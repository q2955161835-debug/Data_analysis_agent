import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, test } from 'vitest'

import {
  renderProfileManifest,
  validateBundleManifest,
  validateProfileManifest,
} from '../src/manifest.js'


const packageRoot = path.resolve('packages', 'profile-data-analysis')


function readJson(relativePath: string): unknown {
  return JSON.parse(readFileSync(path.join(packageRoot, relativePath), 'utf8'))
}


describe('Data Analysis profile manifests', () => {
  test('bundle declares an existing patch', () => {
    expect(() => validateBundleManifest(readJson('package.json'), packageRoot)).not.toThrow()
  })

  test.each(['web', 'headless'] as const)('%s profile has one ordered surface bundle', (surface) => {
    const manifest = readJson(`profile/${surface}.package.template.json`)
    expect(() => validateProfileManifest(manifest, surface)).not.toThrow()
    expect(renderProfileManifest(surface, '0.1.0')).toMatchObject({
      dependencies: { '@data-analysis-agent/profile': '0.1.0' },
    })
  })

  test('rejects wrong order, missing profile declaration, dual surfaces, and missing patch', () => {
    const valid = renderProfileManifest('web', 'workspace:*')
    expect(() => validateProfileManifest({ ...valid, dsh: undefined }, 'web')).toThrow(/PROFILE_MANIFEST_INVALID/u)
    expect(() => validateProfileManifest({
      ...valid,
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-base', '@data-analysis-agent/profile'] } },
    }, 'web')).toThrow(/PROFILE_BUNDLE_ORDER_INVALID/u)
    expect(() => validateProfileManifest({
      ...valid,
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-headless', '@data-analysis-agent/profile'] } },
    }, 'web')).toThrow(/PROFILE_SURFACE_CONFLICT/u)
    expect(() => validateBundleManifest({ dsh: { bundle: { patch: './missing.yml' } } }, packageRoot))
      .toThrow(/BUNDLE_PATCH_MISSING/u)
  })
})
