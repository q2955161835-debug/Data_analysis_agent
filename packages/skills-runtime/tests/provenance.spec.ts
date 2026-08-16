import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { loadProvenanceManifest } from '../src/provenance.js'


const fixtureRoot = path.resolve('try', 'skills-runtime-provenance')
const provenancePath = path.join(fixtureRoot, 'provenance.json')


async function writeManifest(skills: unknown[]): Promise<void> {
  await mkdir(fixtureRoot, { recursive: true })
  await writeFile(provenancePath, JSON.stringify({ schemaVersion: '1.0', skills }), 'utf8')
}


beforeEach(async () => rm(fixtureRoot, { recursive: true, force: true }))
afterEach(async () => rm(fixtureRoot, { recursive: true, force: true }))


describe('skill provenance', () => {
  test('requires an exact complete manifest with source and license', async () => {
    const valid = {
      name: 'task-workspace', version: '1.0.0', source: 'project', license: 'MIT',
      requiredTools: [], riskClasses: ['write'],
    }
    await writeManifest([valid])
    await expect(loadProvenanceManifest(provenancePath, ['task-workspace'])).resolves.toHaveLength(1)

    await writeManifest([{ ...valid, license: '' }])
    await expect(loadProvenanceManifest(provenancePath, ['task-workspace']))
      .rejects.toMatchObject({ code: 'SKILL_PROVENANCE_INVALID' })

    await writeManifest([valid, valid])
    await expect(loadProvenanceManifest(provenancePath, ['task-workspace']))
      .rejects.toMatchObject({ code: 'SKILL_PROVENANCE_DUPLICATE' })
  })

  test('requires a source URL for adapted skills and rejects missing names', async () => {
    const adapted = {
      name: 'task-workspace', version: '1.0.0', source: 'adapted', license: 'MIT',
      requiredTools: [], riskClasses: ['write'],
    }
    await writeManifest([adapted])
    await expect(loadProvenanceManifest(provenancePath, ['task-workspace']))
      .rejects.toMatchObject({ code: 'SKILL_PROVENANCE_INVALID' })

    await writeManifest([{ ...adapted, sourceUrl: 'file:///D:/1Folder/data-analysis-workspace' }])
    await expect(loadProvenanceManifest(provenancePath, ['task-workspace', 'requirement-plan']))
      .rejects.toMatchObject({ code: 'SKILL_CATALOG_INCOMPLETE' })
  })
})
