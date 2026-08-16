import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import {
  createHarnessBridge,
  requireHarnessCapabilities,
  type HarnessBridge,
} from '@data-analysis-agent/harness-adapter'
import { DEFAULT_SCHEMA, load, Type } from 'js-yaml'

import { DATA_ANALYSIS_PROMPT_SECTION } from './system-prompt.js'
import type { ProfileSurface } from './manifest.js'


type Disposer = () => void
type UnknownRecord = Record<string, unknown>


export const name = 'data-analysis-profile'
export const inject = ['systemPrompt', 'tools', 'sessions', 'skills', 'approval']


function record(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null ? value as UnknownRecord : undefined
}


function addPromptSection(context: unknown): Disposer {
  const section = record(record(context)?.systemPrompt)?.section
  if (typeof section !== 'function') throw new Error('HARNESS_CAPABILITY_MISSING: systemPrompt.section')
  const value = section.call(record(context)?.systemPrompt, DATA_ANALYSIS_PROMPT_SECTION)
  return typeof value === 'function' ? value as Disposer : () => {}
}


function activateSafetySeams(bridge: HarnessBridge): Disposer[] {
  return [
    bridge.addMonotonicToolGuard(() => ({ kind: 'allow' })),
    bridge.addToolPolicy(async () => ({ kind: 'allow' })),
    bridge.observeToolResult(() => {}),
    bridge.observeSessionEvent(() => {}),
  ]
}


export async function apply(context: unknown): Promise<Disposer> {
  const bridge = createHarnessBridge(context)
  requireHarnessCapabilities(bridge.capabilities, [
    'approvals',
    'monotonicToolGuard',
    'toolsResult',
    'sessionEvents',
    'skills',
  ])
  const disposers = [addPromptSection(context), ...activateSafetySeams(bridge)]
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}


const HARNESS_JS_SCHEMA = DEFAULT_SCHEMA.extend([
  new Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: value => value ?? '',
  }),
])


function patchList(filename: string | URL): UnknownRecord[] {
  const parsed = load(readFileSync(filename, 'utf8'), { schema: HARNESS_JS_SCHEMA })
  if (!Array.isArray(parsed) || parsed.some(entry => record(entry) === undefined)) {
    throw new Error(`HARNESS_PATCH_INVALID: ${String(filename)}`)
  }
  return parsed as UnknownRecord[]
}


export function composeOfflineSurface(surface: ProfileSurface): UnknownRecord[][] {
  const require = createRequire(import.meta.url)
  const surfaceBundle = surface === 'web' ? '@deepseek-ai/dsh-web-app' : '@deepseek-ai/dsh-headless'
  return [
    patchList(require.resolve('@deepseek-ai/dsh-base/cordis.patch.yml')),
    patchList(require.resolve(`${surfaceBundle}/cordis.patch.yml`)),
    patchList(new URL('../cordis.patch.yml', import.meta.url)),
  ]
}


export * from './manifest.js'
export * from './system-prompt.js'
export * from './capabilities.js'
