import { readFile } from 'node:fs/promises'

import type { RiskClass } from '@data-analysis-agent/policies'

import { skillError } from './errors.js'


export type SkillSource = 'project' | 'adapted'


export interface SkillProvenanceEntry {
  name: string
  version: string
  source: SkillSource
  sourceUrl?: string
  license: string
  requiredTools: string[]
  riskClasses: RiskClass[]
}


interface ProvenanceManifest {
  schemaVersion: '1.0'
  skills: SkillProvenanceEntry[]
}


const RISK_CLASSES = new Set<RiskClass>([
  'read', 'network', 'write', 'destructive', 'external_code',
])


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


function stringArray(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    skillError('SKILL_PROVENANCE_INVALID', `${key} must be a string array`)
  }
  return [...value]
}


function parseEntry(value: unknown): SkillProvenanceEntry {
  const source = record(value)
  if (source === undefined) skillError('SKILL_PROVENANCE_INVALID', 'skill provenance entry must be an object')
  const name = source.name
  const version = source.version
  const origin = source.source
  const license = source.license
  if (
    typeof name !== 'string'
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)
    || typeof version !== 'string'
    || !/^\d+\.\d+\.\d+$/u.test(version)
    || (origin !== 'project' && origin !== 'adapted')
    || typeof license !== 'string'
    || license.trim() === ''
  ) {
    skillError('SKILL_PROVENANCE_INVALID', 'skill provenance requires name, version, source, and license')
  }
  const sourceUrl = source.sourceUrl
  if (origin === 'adapted' && (typeof sourceUrl !== 'string' || sourceUrl.trim() === '')) {
    skillError('SKILL_PROVENANCE_INVALID', `adapted skill ${name} requires sourceUrl`)
  }
  if (sourceUrl !== undefined && typeof sourceUrl !== 'string') {
    skillError('SKILL_PROVENANCE_INVALID', `skill ${name} sourceUrl must be a string`)
  }
  const requiredTools = stringArray(source.requiredTools, 'requiredTools')
  if (!requiredTools.every(tool => /^[a-z][a-z0-9_]*$/u.test(tool))) {
    skillError('SKILL_PROVENANCE_INVALID', `skill ${name} has an invalid required tool`)
  }
  const riskClasses = stringArray(source.riskClasses, 'riskClasses')
  if (!riskClasses.every(risk => RISK_CLASSES.has(risk as RiskClass))) {
    skillError('SKILL_PROVENANCE_INVALID', `skill ${name} has an invalid risk class`)
  }
  return {
    name,
    version,
    source: origin,
    ...(sourceUrl === undefined ? {} : { sourceUrl }),
    license,
    requiredTools: [...new Set(requiredTools)].sort(),
    riskClasses: [...new Set(riskClasses)].sort() as RiskClass[],
  }
}


export async function loadProvenanceManifest(
  provenancePath: string,
  expectedNames: readonly string[],
): Promise<SkillProvenanceEntry[]> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(provenancePath, 'utf8')) as unknown
  } catch (error) {
    skillError('SKILL_PROVENANCE_INVALID', 'skill provenance manifest cannot be read', {
      cause: error instanceof Error ? error.message : String(error),
    })
  }
  const manifest = record(value)
  if (manifest?.schemaVersion !== '1.0' || !Array.isArray(manifest.skills)) {
    skillError('SKILL_PROVENANCE_INVALID', 'skill provenance manifest schema is invalid')
  }
  const entries = manifest.skills.map(parseEntry)
  const names = entries.map(entry => entry.name)
  if (new Set(names).size !== names.length) {
    skillError('SKILL_PROVENANCE_DUPLICATE', 'skill provenance names must be unique')
  }
  const actual = [...names].sort()
  const expected = [...expectedNames].sort()
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    skillError('SKILL_CATALOG_INCOMPLETE', 'skill provenance must match the expected core skill names', {
      expected,
      actual,
    })
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name))
}
