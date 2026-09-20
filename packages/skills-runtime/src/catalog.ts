import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

import type { RiskClass } from '@data-analysis-agent/policies'

import { skillError } from './errors.js'
import { loadProvenanceManifest, type SkillSource } from './provenance.js'


export const CORE_SKILL_NAMES = [
  'task-workspace',
  'requirement-plan',
  'adaptive-analysis-workflow',
  'data-analysis-customer-service',
  'reference-paper-distillation',
  'data-quality-provenance',
  'workspace-scraping',
  'web-scraping',
  'statistical-analysis',
  'econometrics-analysis',
  'enterprise-analysis',
  'deliverable-production',
  'anti-defensive-writing',
  'delivery-validation',
] as const


export interface CoreSkillRecord {
  name: string
  version: string
  path: string
  sha256: string
  source: SkillSource
  sourceUrl?: string
  license: string
  requiredTools: string[]
  riskClasses: RiskClass[]
}


export interface CoreSkillSummary extends CoreSkillRecord {
  description: string
  whenToUse: string
}


export interface SkillDirectoryHash {
  sha256: string
  resourceHashes: Record<string, string>
}


interface Frontmatter {
  name: string
  description: string
  whenToUse: string
  version: string
  source: SkillSource
  license: string
  requiredTools: string[]
  riskClasses: RiskClass[]
}


function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}


function scalar(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) return trimmed.slice(1, -1)
  return trimmed
}


function inlineArray(value: string, key: string): string[] {
  const normalized = value.trim()
  if (!normalized.startsWith('[') || !normalized.endsWith(']')) {
    skillError('SKILL_FRONTMATTER_INVALID', `${key} must be an inline array`)
  }
  const body = normalized.slice(1, -1).trim()
  return body === '' ? [] : body.split(',').map(item => scalar(item))
}


function parseFrontmatter(content: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content)
  if (match?.[1] === undefined || match[1].length > 4096) {
    skillError('SKILL_FRONTMATTER_INVALID', 'SKILL.md requires bounded YAML frontmatter')
  }
  const top: Record<string, string> = {}
  const metadata: Record<string, string> = {}
  let inMetadata = false
  for (const line of match[1].split(/\r?\n/u)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    if (line === 'metadata:') {
      inMetadata = true
      continue
    }
    const nested = /^( {2})([A-Za-z][A-Za-z0-9]*):\s*(.*)$/u.exec(line)
    const plain = /^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/u.exec(line)
    if (inMetadata && nested !== null) metadata[nested[2]!] = nested[3]!
    else if (plain !== null) {
      inMetadata = false
      top[plain[1]!] = plain[2]!
    } else {
      skillError('SKILL_FRONTMATTER_INVALID', `unsupported frontmatter line: ${line}`)
    }
  }
  const name = scalar(top.name ?? '')
  const description = scalar(top.description ?? '')
  const whenToUse = scalar(top.whenToUse ?? '')
  const version = scalar(metadata.version ?? '')
  const source = scalar(metadata.source ?? '')
  const license = scalar(metadata.license ?? '')
  const requiredTools = inlineArray(metadata.requiredTools ?? '', 'requiredTools')
  const riskClasses = inlineArray(metadata.riskClasses ?? '', 'riskClasses')
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)
    || !description.startsWith('Use when ')
    || !whenToUse.startsWith('Use when ')
    || !/^\d+\.\d+\.\d+$/u.test(version)
    || (source !== 'project' && source !== 'adapted')
    || license === ''
  ) {
    skillError('SKILL_FRONTMATTER_INVALID', 'SKILL.md frontmatter is missing a required field')
  }
  return {
    name,
    description,
    whenToUse,
    version,
    source,
    license,
    requiredTools,
    riskClasses: riskClasses as RiskClass[],
  }
}


async function filesBelow(directory: string, relative = ''): Promise<string[]> {
  const entries = await readdir(path.join(directory, relative), { withFileTypes: true })
  const result: string[] = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const child = path.join(relative, entry.name)
    const details = await lstat(path.join(directory, child))
    if (details.isSymbolicLink()) {
      skillError('SKILL_RESOURCE_SYMLINK_DENIED', 'skill resources cannot be symbolic links', { path: child })
    }
    if (entry.isDirectory()) result.push(...await filesBelow(directory, child))
    else if (entry.isFile()) result.push(child.replaceAll('\\', '/'))
  }
  return result
}


export async function hashSkillDirectory(skillRoot: string): Promise<SkillDirectoryHash> {
  const resources: Record<string, string> = {}
  for (const relative of await filesBelow(skillRoot)) {
    resources[relative] = sha256(await readFile(path.join(skillRoot, relative)))
  }
  const aggregate = Object.entries(resources)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([relative, hash]) => `${relative}\0${hash}`)
    .join('\0')
  const { ['SKILL.md']: _skillFile, ...resourceHashes } = resources
  return { sha256: sha256(aggregate), resourceHashes }
}


function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
}


export async function discoverCoreSkills(options: {
  root: string
  provenancePath: string
  expectedNames?: readonly string[]
}): Promise<CoreSkillSummary[]> {
  const expectedNames = options.expectedNames ?? CORE_SKILL_NAMES
  const provenance = await loadProvenanceManifest(options.provenancePath, expectedNames)
  const provenanceByName = new Map(provenance.map(entry => [entry.name, entry]))
  const directories = (await readdir(options.root, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
  for (const directory of directories) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(directory)) {
      skillError('SKILL_NAME_INVALID', `skill directory ${directory} is not kebab-case`)
    }
  }
  if (!sameStrings(directories, expectedNames)) {
    skillError('SKILL_CATALOG_INCOMPLETE', 'core skill directories must match the expected names', {
      expected: [...expectedNames].sort(), actual: directories,
    })
  }
  const seen = new Set<string>()
  const result: CoreSkillSummary[] = []
  for (const directory of directories) {
    let content: string
    try {
      content = await readFile(path.join(options.root, directory, 'SKILL.md'), 'utf8')
    } catch (error) {
      skillError('SKILL_FRONTMATTER_INVALID', `skill ${directory} has no readable SKILL.md`, {
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    const frontmatter = parseFrontmatter(content)
    if (seen.has(frontmatter.name)) skillError('SKILL_NAME_DUPLICATE', `duplicate skill name ${frontmatter.name}`)
    seen.add(frontmatter.name)
    if (frontmatter.name !== directory) {
      skillError('SKILL_NAME_MISMATCH', `skill ${frontmatter.name} must match directory ${directory}`)
    }
    const source = provenanceByName.get(directory)
    if (source === undefined) skillError('SKILL_CATALOG_INCOMPLETE', `skill ${directory} has no provenance`)
    if (
      source.version !== frontmatter.version
      || source.source !== frontmatter.source
      || source.license !== frontmatter.license
      || !sameStrings(source.requiredTools, frontmatter.requiredTools)
      || !sameStrings(source.riskClasses, frontmatter.riskClasses)
    ) {
      skillError('SKILL_PROVENANCE_MISMATCH', `skill ${directory} frontmatter differs from provenance`)
    }
    const hashed = await hashSkillDirectory(path.join(options.root, directory))
    result.push({
      name: directory,
      version: source.version,
      path: path.join(options.root, directory, 'SKILL.md'),
      sha256: hashed.sha256,
      source: source.source,
      ...(source.sourceUrl === undefined ? {} : { sourceUrl: source.sourceUrl }),
      license: source.license,
      requiredTools: [...source.requiredTools],
      riskClasses: [...source.riskClasses],
      description: frontmatter.description,
      whenToUse: frontmatter.whenToUse,
    })
  }
  return result.sort((left, right) => left.name.localeCompare(right.name))
}


export function assertSkillInvocation(
  skill: Pick<CoreSkillRecord, 'name' | 'requiredTools' | 'riskClasses'>,
  context: { availableTools: readonly string[]; allowedRiskClasses: readonly RiskClass[] },
): void {
  const missingTools = skill.requiredTools.filter(tool => !context.availableTools.includes(tool))
  if (missingTools.length > 0) {
    skillError('SKILL_DEPENDENCY_MISSING', `skill ${skill.name} requires unavailable tools`, { missingTools })
  }
  const missingRisks = skill.riskClasses.filter(risk => !context.allowedRiskClasses.includes(risk))
  if (missingRisks.length > 0) {
    skillError('SKILL_APPROVAL_REQUIRED', `skill ${skill.name} requires unapproved risk classes`, { missingRisks })
  }
}
