import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'

import { describe, expect, test, vi } from 'vitest'

import { apply } from '../src/index.js'
import { createFakeProfileContext } from './offline-fixture.js'


describe('Data Analysis Profile runtime assembly', () => {
  test('lets official read/glob inspect task input before any workflow events exist', async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'da-profile-native-'))
    const context = createFakeProfileContext()
    const input = path.join(workspaceRoot, 'tasks/20260908-native/input')
    await mkdir(input, { recursive: true })
    await writeFile(path.join(input, 'request.txt'), 'Analyze actual data.')
    const dispose = await apply(context, { ...context.dataAnalysis, workspaceRoot })
    try {
      const policy = context.handlers.get('tools/pre-execute')![0]!
      const guard = context.tools.guards[0]!
      for (const execution of [
        { name: 'read', arguments: { file_path: path.join(input, 'request.txt') } },
        { name: 'glob', arguments: { path: input, pattern: '**/*' } },
        { name: 'skill', arguments: { name: 'data-quality-provenance' } },
        { name: 'ask_user_question', arguments: { questions: [{ id: 'scope', question: '分析范围？' }] } },
      ]) {
        expect(guard(execution)).toBeUndefined()
        await expect(policy(execution, async () => ({ kind: 'ran' }))).resolves.toEqual({ kind: 'ran' })
      }
      for (const arguments_ of [{ name: '../../private' }, { name: 'unknown-skill' }, { name: 'data-quality-provenance', path: input }]) {
        await expect(policy({ name: 'skill', arguments: arguments_ }, async () => ({ kind: 'ran' })))
          .resolves.toEqual({ kind: 'deny', reason: 'POLICY_SKILL_NOT_APPROVED' })
      }
      await expect(policy({ name: 'pwsh', arguments: { command: 'Get-ChildItem', workdir: input } }, async () => ({ kind: 'ran' })))
        .resolves.toEqual({ kind: 'deny', reason: 'POLICY_UNTRUSTED_TOOL_DENIED' })
    } finally {
      dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  test('registers the built-in core Skills directory with the official Harness registry', async () => {
    const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

    expect(patch).toContain('data-analysis-core-skills')
    expect(patch).toContain("providerName: 'data-analysis-core'")
    expect(patch).toContain('includeDefaultRoots: false')
    expect(patch).toContain("process.env.DA_PROJECT_ROOT")
    expect(patch).toContain("'skills', 'core'")
  })

  test('mounts real guards, policy, tools, workflow state, and runtime observers', async () => {
    const context = createFakeProfileContext()
    const dispose = await apply(context, context.dataAnalysis)

    expect(context.tools.catalog.map(tool => tool.name)).toEqual([
      'workflow_plan', 'worker_run', 'scraping_run', 'delivery_publish',
    ])
    expect(context.tools.guards).toHaveLength(1)
    expect(context.handlers.get('tools/pre-execute')).toHaveLength(1)
    expect(context.handlers.get('tools/result')?.length).toBeGreaterThanOrEqual(2)
    expect(context.handlers.get('session/event')).toHaveLength(1)

    const taskId = '20260816-offline'
    const execution = {
      name: 'worker_run',
      arguments: {
        taskId,
        taskRoot: path.join(context.dataAnalysis.workspaceRoot, 'tasks', taskId),
        stageId: 'stage-1',
        runId: 'run-1',
      },
    }
    const policy = context.handlers.get('tools/pre-execute')?.[0]
    await expect(policy?.({
      name: 'workflow_plan',
      arguments: { taskId, taskRoot: execution.arguments.taskRoot, plan: { planVersion: 1 } },
    }, async () => ({ kind: 'ran' }))).resolves.toEqual({ kind: 'ran' })
    await expect(policy?.(execution, async () => ({ kind: 'ran' }))).resolves.toEqual({
      kind: 'deny', reason: 'POLICY_WORKFLOW_STATE_UNAVAILABLE',
    })

    dispose()
    expect(context.tools.catalog).toEqual([])
    expect(context.tools.guards).toEqual([])
    expect(context.handlers.get('tools/pre-execute')).toEqual([])
    expect(context.handlers.get('tools/result')).toEqual([])
    expect(context.handlers.get('session/event')).toEqual([])
    expect(context.systemPrompt.sections).toEqual([])
  })

  test('fails closed when no explicit workspace root is configured', async () => {
    vi.stubEnv('DA_WORKSPACE_ROOT', '')
    const context = createFakeProfileContext()
    context.dataAnalysis.workspaceRoot = ''
    await expect(apply(context, context.dataAnalysis)).rejects.toThrow('PROFILE_WORKSPACE_ROOT_REQUIRED')
    vi.unstubAllEnvs()
  })

  test('uses its plugin config without reading an undeclared dataAnalysis Cordis service', async () => {
    const source = Object.assign(createFakeProfileContext(), {
      fiber: { inject: { systemPrompt: {}, tools: {}, sessions: {}, skills: {}, approval: {} } },
    }) as Record<string, unknown>
    const injected = new Set(['fiber', 'systemPrompt', 'tools', 'sessions', 'skills', 'approval', 'on'])
    const context = new Proxy(source, {
      get(target, property, receiver) {
        if (typeof property === 'string' && !injected.has(property)) {
          throw new Error(`cannot get property "${property}" without inject`)
        }
        return Reflect.get(target, property, receiver)
      },
    })
    const configuration = (source.dataAnalysis as Record<string, unknown>)

    const dispose = await apply(context, configuration)

    dispose()
  })

})
