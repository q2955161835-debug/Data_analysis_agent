import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createHarnessBridge } from '@data-analysis-agent/harness-adapter'
import { createFakeContext } from '../../harness-adapter/tests/fake-context.js'
import { createSkillsRuntime } from '../src/loader.js'
import { installSkillsRuntimePlugin } from '../src/harness-plugin.js'


const fixtureRoot = path.resolve('try', 'skills-runtime-loader')
const skillsRoot = path.join(fixtureRoot, 'skills')
const taskRoot = path.join(fixtureRoot, 'task')
const provenancePath = path.join(fixtureRoot, 'provenance.json')
const skillName = 'data-quality-provenance'


async function createFixture(): Promise<void> {
  const skillRoot = path.join(skillsRoot, skillName)
  await mkdir(path.join(skillRoot, 'references'), { recursive: true })
  await writeFile(path.join(skillRoot, 'SKILL.md'), `---
name: ${skillName}
description: Use when source quality, schema, missingness, or hashes must be checked.
whenToUse: Use when an approved quality stage needs provenance evidence.
metadata:
  version: 1.0.0
  source: project
  license: MIT
  requiredTools: []
  riskClasses: [read]
---

Inspect provenance.
`, 'utf8')
  await writeFile(path.join(skillRoot, 'references', 'checks.md'), 'quality checks', 'utf8')
  await writeFile(provenancePath, JSON.stringify({
    schemaVersion: '1.0',
    skills: [{
      name: skillName, version: '1.0.0', source: 'project', license: 'MIT',
      requiredTools: [], riskClasses: ['read'],
    }],
  }), 'utf8')
}


beforeEach(async () => {
  await rm(fixtureRoot, { recursive: true, force: true })
  await createFixture()
})
afterEach(async () => rm(fixtureRoot, { recursive: true, force: true }))


function options() {
  return {
    cwd: fixtureRoot,
    coreRoot: skillsRoot,
    provenancePath,
    expectedNames: [skillName],
    taskRootFor: () => taskRoot,
    availableTools: [],
    allowedRiskClasses: ['read'] as const,
    now: () => '2026-08-16T01:00:00.000Z',
  }
}


describe('skills runtime loader', () => {
  test('lists only summaries and reads the body only after activation', async () => {
    const context = createFakeContext()
    const load = vi.spyOn(context.skills, 'get')
    const runtime = createSkillsRuntime(createHarnessBridge(context), options())

    const summaries = await runtime.catalog()
    expect(summaries).toEqual([expect.objectContaining({ name: skillName })])
    expect(load).not.toHaveBeenCalled()

    const activation = await runtime.activate({
      name: skillName, taskId: 'task-1', stageId: 'stage-1', reason: 'quality evidence required',
    })
    expect(load).toHaveBeenCalledTimes(1)
    expect(activation.skill.sha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(activation.resourceHashes['references/checks.md']).toMatch(/^[a-f0-9]{64}$/u)

    const log = await readFile(path.join(taskRoot, 'work', 'workflow', 'skill-activations.jsonl'), 'utf8')
    expect(log.trim().split('\n')).toHaveLength(1)
    expect(log).toContain('quality evidence required')
  })

  test('blocks missing Harness skill capability and load failures without fallback', async () => {
    const missing = createFakeContext()
    ;(missing as any).skills = {}
    const runtime = createSkillsRuntime(createHarnessBridge(missing), options())
    await expect(runtime.catalog()).rejects.toMatchObject({ code: 'HARNESS_CAPABILITY_MISSING' })

    const context = createFakeContext()
    context.skills.get = async () => undefined
    const failed = createSkillsRuntime(createHarnessBridge(context), options())
    await expect(failed.activate({
      name: skillName, taskId: 'task-1', stageId: 'stage-1', reason: 'required',
    })).rejects.toMatchObject({ code: 'SKILL_LOAD_BLOCKED' })
  })

  test('logs only a hash and safe scope for results of an activated skill', async () => {
    const context = createFakeContext()
    const plugin = installSkillsRuntimePlugin(createHarnessBridge(context), options())
    await plugin.runtime.activate({
      name: skillName, taskId: 'task-1', stageId: 'stage-1', reason: 'quality evidence required',
    })
    const resultHook = context.listeners('tools/result')[0]!
    resultHook(
      { name: 'worker_run', arguments: {
        taskId: 'task-1', stageId: 'stage-1', runId: 'run-1', invokedBySkill: skillName,
      } },
      { isError: false, value: { apiKey: 'must-not-be-logged', rows: 20 } },
    )
    await plugin.flush()

    const log = await readFile(path.join(taskRoot, 'work', 'workflow', 'skill-activations.jsonl'), 'utf8')
    expect(log).toContain('tool-result')
    expect(log).toContain('outputSha256')
    expect(log).not.toContain('must-not-be-logged')
    plugin.dispose()
  })
})
