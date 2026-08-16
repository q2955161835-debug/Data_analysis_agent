import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'


export type ProfileSurface = 'web' | 'headless'


type UnknownRecord = Record<string, unknown>


function record(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null ? value as UnknownRecord : undefined
}


function bundlesOf(manifest: unknown): string[] | undefined {
  const bundles = record(record(record(manifest)?.dsh)?.profile)?.bundles
  return Array.isArray(bundles) && bundles.every(value => typeof value === 'string') ? bundles : undefined
}


export function validateBundleManifest(manifest: unknown, bundleRoot: string): void {
  const patch = record(record(record(manifest)?.dsh)?.bundle)?.patch
  if (typeof patch !== 'string' || patch.length === 0) {
    throw new Error('BUNDLE_MANIFEST_INVALID: dsh.bundle.patch is required')
  }
  const resolved = path.resolve(bundleRoot, patch)
  if (!existsSync(resolved)) throw new Error(`BUNDLE_PATCH_MISSING: ${resolved}`)
}


export function validateProfileManifest(manifest: unknown, surface: ProfileSurface): void {
  const bundles = bundlesOf(manifest)
  if (bundles === undefined) throw new Error('PROFILE_MANIFEST_INVALID: dsh.profile.bundles is required')
  const hasWeb = bundles.includes('@deepseek-ai/dsh-web-app')
  const hasHeadless = bundles.includes('@deepseek-ai/dsh-headless')
  if (hasWeb && hasHeadless) throw new Error('PROFILE_SURFACE_CONFLICT: Web and Headless cannot be enabled together')
  const surfaceBundle = surface === 'web' ? '@deepseek-ai/dsh-web-app' : '@deepseek-ai/dsh-headless'
  const expected = ['@deepseek-ai/dsh-base', surfaceBundle, '@data-analysis-agent/profile']
  if (bundles.length !== expected.length || bundles.some((value, index) => value !== expected[index])) {
    throw new Error(`PROFILE_BUNDLE_ORDER_INVALID: expected ${expected.join(', ')}`)
  }
}


export function renderProfileManifest(surface: ProfileSurface, bundleSource: string): UnknownRecord {
  if (bundleSource.trim().length === 0) throw new Error('PROFILE_BUNDLE_SOURCE_REQUIRED')
  const templateUrl = new URL(`../profile/${surface}.package.template.json`, import.meta.url)
  const manifest = JSON.parse(readFileSync(templateUrl, 'utf8')) as UnknownRecord
  const dependencies = record(manifest.dependencies) ?? {}
  manifest.dependencies = { ...dependencies, '@data-analysis-agent/profile': bundleSource }
  validateProfileManifest(manifest, surface)
  return manifest
}
