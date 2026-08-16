import { createHash } from 'node:crypto'
import { mkdir, appendFile } from 'node:fs/promises'
import path from 'node:path'

import {
  requireHarnessCapabilities,
  type HarnessBridge,
  type ProjectToolCall,
} from '@data-analysis-agent/harness-adapter'
import type { RiskClass } from '@data-analysis-agent/policies'

import {
  assertSkillInvocation,
  discoverCoreSkills,
  hashSkillDirectory,
  type CoreSkillRecord,
  type CoreSkillSummary,
} from './catalog.js'
import { SkillRuntimeError, skillError } from './errors.js'


export interface SkillActivation {
  kind: 'activation'
  skill: CoreSkillRecord
  taskId: string
  stageId: string
  reason: string
  activatedAt: string
  contentSha256: string
  resourceHashes: Record<string, string>
}


export interface SkillToolResultAudit {
  kind: 'tool-result'
  skillName: string
  taskId: string
  stageId: string
  runId?: string
  toolName: string
  ok: boolean
  outputSha256: string
  observedAt: string
}


export interface SkillActivationInput {
  name: string
  taskId: string
  stageId: string
  reason: string
}


export interface SkillsRuntimeOptions {
  cwd: string
  coreRoot: string
  provenancePath: string
  expectedNames?: readonly string[]
  taskRootFor(taskId: string): string
  availableTools: readonly string[]
  allowedRiskClasses: readonly RiskClass[]
  now?: () => string
}


export interface SkillsRuntime {
  catalog(): Promise<CoreSkillSummary[]>
  activate(input: SkillActivationInput): Promise<SkillActivation>
  recordToolResult(call: ProjectToolCall, result: unknown): Promise<void>
  flush(): Promise<void>
}


function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}


function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}


function safeResultHash(result: unknown): string {
  try {
    return sha256(JSON.stringify(result) ?? 'null')
  } catch {
    return sha256('[unserializable]')
  }
}


function validateActivationInput(input: SkillActivationInput): void {
  if (
    !/^[A-Za-z0-9._:-]{1,128}$/u.test(input.taskId)
    || !/^[A-Za-z0-9._:-]{1,128}$/u.test(input.stageId)
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(input.name)
    || input.reason.trim() === ''
    || input.reason.length > 500
  ) {
    skillError('SKILL_ACTIVATION_INVALID', 'skill activation requires a safe task, stage, name, and reason')
  }
}


export function createSkillsRuntime(
  bridge: HarnessBridge,
  options: SkillsRuntimeOptions,
): SkillsRuntime {
  const active = new Set<string>()
  let pending = Promise.resolve()
  const now = options.now ?? (() => new Date().toISOString())

  const appendAudit = async (taskId: string, value: SkillActivation | SkillToolResultAudit): Promise<void> => {
    const workflowRoot = path.join(path.resolve(options.taskRootFor(taskId)), 'work', 'workflow')
    await mkdir(workflowRoot, { recursive: true })
    await appendFile(path.join(workflowRoot, 'skill-activations.jsonl'), `${JSON.stringify(value)}\n`, 'utf8')
  }

  const queueAudit = (taskId: string, value: SkillActivation | SkillToolResultAudit): Promise<void> => {
    pending = pending.then(() => appendAudit(taskId, value))
    return pending
  }

  const catalog = async (): Promise<CoreSkillSummary[]> => {
    requireHarnessCapabilities(bridge.capabilities, ['skills'])
    const local = await discoverCoreSkills({
      root: options.coreRoot,
      provenancePath: options.provenancePath,
      ...(options.expectedNames === undefined ? {} : { expectedNames: options.expectedNames }),
    })
    const registered = await bridge.listSkills(options.cwd)
    const registeredNames = new Set(registered.map(skill => skill.name))
    const missing = local.filter(skill => !registeredNames.has(skill.name)).map(skill => skill.name)
    if (missing.length > 0) {
      skillError('SKILL_REGISTRY_INCOMPLETE', 'Harness registry is missing required core skills', { missing })
    }
    return local
  }

  return {
    catalog,
    async activate(input) {
      validateActivationInput(input)
      const skills = await catalog()
      const skill = skills.find(candidate => candidate.name === input.name)
      if (skill === undefined) skillError('SKILL_LOAD_BLOCKED', `skill ${input.name} is not in the core catalog`)
      assertSkillInvocation(skill, {
        availableTools: options.availableTools,
        allowedRiskClasses: options.allowedRiskClasses,
      })
      let loaded: Awaited<ReturnType<HarnessBridge['loadSkill']>>
      try {
        loaded = await bridge.loadSkill(input.name, options.cwd)
      } catch (error) {
        if (error instanceof SkillRuntimeError) throw error
        skillError('SKILL_LOAD_BLOCKED', `Harness could not load required skill ${input.name}`, {
          cause: error instanceof Error ? error.message : String(error),
        })
      }
      if (loaded.name !== input.name) {
        skillError('SKILL_LOAD_BLOCKED', `Harness returned a different skill for ${input.name}`)
      }
      const resources = await hashSkillDirectory(path.dirname(skill.path))
      const activation: SkillActivation = {
        kind: 'activation',
        skill: {
          name: skill.name,
          version: skill.version,
          path: skill.path,
          sha256: resources.sha256,
          source: skill.source,
          ...(skill.sourceUrl === undefined ? {} : { sourceUrl: skill.sourceUrl }),
          license: skill.license,
          requiredTools: [...skill.requiredTools],
          riskClasses: [...skill.riskClasses],
        },
        taskId: input.taskId,
        stageId: input.stageId,
        reason: input.reason.trim(),
        activatedAt: now(),
        contentSha256: sha256(loaded.content),
        resourceHashes: resources.resourceHashes,
      }
      active.add(`${input.taskId}\0${input.stageId}\0${input.name}`)
      await queueAudit(input.taskId, activation)
      return activation
    },
    async recordToolResult(call, result) {
      const args = record(call.args)
      const skillName = typeof args?.invokedBySkill === 'string' ? args.invokedBySkill : undefined
      if (skillName === undefined || call.stageId === undefined) return
      if (!active.has(`${call.taskId}\0${call.stageId}\0${skillName}`)) return
      await queueAudit(call.taskId, {
        kind: 'tool-result',
        skillName,
        taskId: call.taskId,
        stageId: call.stageId,
        ...(call.runId === undefined ? {} : { runId: call.runId }),
        toolName: call.toolName,
        ok: record(result)?.isError !== true,
        outputSha256: safeResultHash(result),
        observedAt: now(),
      })
    },
    async flush() {
      await pending
    },
  }
}
