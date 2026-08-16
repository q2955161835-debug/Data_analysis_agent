import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  CORE_SKILL_NAMES,
  assertSkillInvocation,
  discoverCoreSkills,
} from '../src/catalog.js'


const fixtureRoot = path.resolve('try', 'skills-runtime-catalog')
const skillsRoot = path.join(fixtureRoot, 'skills')
const provenancePath = path.join(fixtureRoot, 'provenance.json')


function skillMarkdown(name: string): string {
  return `---
name: ${name}
description: Use when ${name} is required for an approved analysis stage.
whenToUse: Use when the approved plan selects ${name}.
metadata:
  version: 1.0.0
  source: project
  license: MIT
  requiredTools: []
  riskClasses: [read]
---

# ${name}

BODY_MUST_NOT_APPEAR_IN_CATALOG
`
}


function provenance(names: readonly string[]): object {
  return {
    schemaVersion: '1.0',
    skills: names.map(name => ({
      name, version: '1.0.0', source: 'project', license: 'MIT',
      requiredTools: [], riskClasses: ['read'],
    })),
  }
}


async function createFixture(names: readonly string[] = CORE_SKILL_NAMES): Promise<void> {
  await mkdir(skillsRoot, { recursive: true })
  for (const name of names) {
    const directory = path.join(skillsRoot, name)
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, 'SKILL.md'), skillMarkdown(name), 'utf8')
  }
  await writeFile(provenancePath, JSON.stringify(provenance(names)), 'utf8')
}


beforeEach(async () => {
  await rm(fixtureRoot, { recursive: true, force: true })
})


afterEach(async () => {
  await rm(fixtureRoot, { recursive: true, force: true })
})


describe('core skill catalog', () => {
  test('validates all checked-in core skills against the provenance ledger', async () => {
    const catalog = await discoverCoreSkills({
      root: path.resolve('skills', 'core'),
      provenancePath: path.resolve('skills', 'core', 'provenance.json'),
    })

    expect(catalog.map(skill => skill.name)).toEqual([...CORE_SKILL_NAMES].sort())
    expect(catalog).toHaveLength(13)
    expect(catalog.every(skill => /^[a-f0-9]{64}$/u.test(skill.sha256))).toBe(true)
  })

  test('discovers exactly 13 one-level kebab-case skills without exposing bodies', async () => {
    await createFixture()
    const nested = path.join(skillsRoot, CORE_SKILL_NAMES[0]!, 'nested-skill')
    await mkdir(nested, { recursive: true })
    await writeFile(path.join(nested, 'SKILL.md'), skillMarkdown('nested-skill'), 'utf8')

    const catalog = await discoverCoreSkills({ root: skillsRoot, provenancePath })

    expect(catalog.map(skill => skill.name)).toEqual([...CORE_SKILL_NAMES].sort())
    expect(JSON.stringify(catalog)).not.toContain('BODY_MUST_NOT_APPEAR_IN_CATALOG')
    expect(catalog.every(skill => /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(skill.name))).toBe(true)
  })

  test('rejects invalid directories, duplicate names, and missing frontmatter', async () => {
    await createFixture(['task-workspace'])
    const invalidDirectory = path.join(skillsRoot, 'Not_Valid')
    await mkdir(invalidDirectory, { recursive: true })
    await writeFile(path.join(invalidDirectory, 'SKILL.md'), skillMarkdown('task-workspace'), 'utf8')

    await expect(discoverCoreSkills({
      root: skillsRoot, provenancePath, expectedNames: ['task-workspace'],
    })).rejects.toMatchObject({ code: 'SKILL_NAME_INVALID' })

    await rm(invalidDirectory, { recursive: true, force: true })
    await writeFile(path.join(skillsRoot, 'task-workspace', 'SKILL.md'), '# no frontmatter', 'utf8')
    await expect(discoverCoreSkills({
      root: skillsRoot, provenancePath, expectedNames: ['task-workspace'],
    })).rejects.toMatchObject({ code: 'SKILL_FRONTMATTER_INVALID' })
  })

  test('changes the skill hash when a body or required resource changes', async () => {
    await createFixture(['task-workspace'])
    const options = { root: skillsRoot, provenancePath, expectedNames: ['task-workspace'] }
    const before = await discoverCoreSkills(options)
    const references = path.join(skillsRoot, 'task-workspace', 'references')
    await mkdir(references)
    await writeFile(path.join(references, 'layout.md'), 'layout v1', 'utf8')
    const after = await discoverCoreSkills(options)

    expect(after[0]?.sha256).not.toBe(before[0]?.sha256)
  })

  test('blocks invocation when a declared tool or risk authorization is missing', async () => {
    await createFixture(['task-workspace'])
    const [skill] = await discoverCoreSkills({
      root: skillsRoot, provenancePath, expectedNames: ['task-workspace'],
    })
    if (skill === undefined) throw new Error('fixture skill missing')
    const declared = {
      ...skill,
      requiredTools: ['workspace_create'],
      riskClasses: ['write'] as const,
    }

    expect(() => assertSkillInvocation(declared, {
      availableTools: [], allowedRiskClasses: ['read'],
    })).toThrowError(expect.objectContaining({ code: 'SKILL_DEPENDENCY_MISSING' }))
    expect(() => assertSkillInvocation(declared, {
      availableTools: ['workspace_create'], allowedRiskClasses: ['read'],
    })).toThrowError(expect.objectContaining({ code: 'SKILL_APPROVAL_REQUIRED' }))
    expect(() => assertSkillInvocation(declared, {
      availableTools: ['workspace_create'], allowedRiskClasses: ['read', 'write'],
    })).not.toThrow()
  })
})
