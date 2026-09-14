import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import {
  createHarnessBridge,
  requireHarnessCapabilities,
} from '@data-analysis-agent/harness-adapter'
import { installWorkspaceHarnessPolicyPlugin, type RiskClass } from '@data-analysis-agent/policies'
import { CORE_SKILL_NAMES, installSkillsRuntimePlugin } from '@data-analysis-agent/skills-runtime'
import { createSubprocessWorkerExecutor, installDataAnalysisTools } from '@data-analysis-agent/tools'
import { EventStore, project, type WorkflowState } from '@data-analysis-agent/workflow-core'
import { containedPath, validateTaskId } from '@data-analysis-agent/workspace'
import { DEFAULT_SCHEMA, load, Type } from 'js-yaml'

import { DATA_ANALYSIS_PROMPT_SECTION } from './system-prompt.js'
import type { ProfileSurface } from './manifest.js'


type Disposer = () => void
type UnknownRecord = Record<string, unknown>


export const name = 'data-analysis-profile'
export const inject = ['systemPrompt', 'tools', 'sessions', 'skills', 'approval']


export interface ProfileRuntimeConfiguration {
  workspaceRoot: string
  projectRoot: string
  pythonCommand: string
}


function record(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null ? value as UnknownRecord : undefined
}


function addPromptSection(context: unknown): Disposer {
  const section = record(record(context)?.systemPrompt)?.section
  if (typeof section !== 'function') throw new Error('HARNESS_CAPABILITY_MISSING: systemPrompt.section')
  const value = section.call(record(context)?.systemPrompt, DATA_ANALYSIS_PROMPT_SECTION)
  return typeof value === 'function' ? value as Disposer : () => {}
}


function configuredString(source: UnknownRecord | undefined, key: string, environment: string | undefined): string | undefined {
  const configured = source?.[key]
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  return environment?.trim() === '' ? undefined : environment?.trim()
}


function runtimeConfiguration(configuration: unknown): ProfileRuntimeConfiguration {
  const configured = record(configuration)
  const workspaceRootValue = configuredString(configured, 'workspaceRoot', process.env.DA_WORKSPACE_ROOT)
  if (workspaceRootValue === undefined || !path.isAbsolute(workspaceRootValue)) {
    throw new Error('PROFILE_WORKSPACE_ROOT_REQUIRED: configure an absolute DA_WORKSPACE_ROOT')
  }
  const projectRootValue = configuredString(configured, 'projectRoot', process.env.DA_PROJECT_ROOT) ?? process.cwd()
  if (!path.isAbsolute(projectRootValue)) {
    throw new Error('PROFILE_PROJECT_ROOT_INVALID: DA_PROJECT_ROOT must be absolute')
  }
  const projectRoot = path.resolve(projectRootValue)
  const defaultPython = path.join(
    projectRoot,
    '.venv',
    process.platform === 'win32' ? path.join('Scripts', 'python.exe') : path.join('bin', 'python'),
  )
  const pythonCommand = configuredString(configured, 'pythonCommand', process.env.DA_PYTHON)
    ?? (existsSync(defaultPython) ? defaultPython : process.platform === 'win32' ? 'python' : 'python3')
  return {
    workspaceRoot: path.resolve(workspaceRootValue),
    projectRoot,
    pythonCommand,
  }
}


function taskBoundary(configuration: ProfileRuntimeConfiguration): (taskId: string) => string {
  return (taskId) => {
    try { validateTaskId(taskId) }
    catch { throw new Error('PROFILE_TASK_ID_INVALID') }
    return containedPath(configuration.workspaceRoot, 'tasks', taskId)
  }
}


async function workflowState(taskRootFor: (taskId: string) => string, taskId: string): Promise<WorkflowState> {
  const events = []
  for await (const event of new EventStore(taskRootFor(taskId)).read(taskId)) events.push(event)
  return project(events)
}


export async function apply(context: unknown, configuration: unknown = {}): Promise<Disposer> {
  const bridge = createHarnessBridge(context)
  requireHarnessCapabilities(bridge.capabilities, [
    'approvals',
    'monotonicToolGuard',
    'toolsResult',
    'sessionEvents',
    'skills',
  ])
  const runtime = runtimeConfiguration(configuration)
  const taskRootFor = taskBoundary(runtime)
  const getState = (taskId: string) => workflowState(taskRootFor, taskId)
  const executeWorker = createSubprocessWorkerExecutor({
    command: runtime.pythonCommand,
    pythonModuleRoot: path.join(runtime.projectRoot, 'python'),
    taskRootFor,
  })
  const disposers: Disposer[] = []
  try {
    disposers.push(addPromptSection(context))
    disposers.push(installWorkspaceHarnessPolicyPlugin(bridge, {
      workspaceRoot: runtime.workspaceRoot, readOnlySkillNames: CORE_SKILL_NAMES, taskRootFor, getState,
      readOnlySkillsRoot: path.join(runtime.projectRoot, 'skills', 'core'),
    }))
    const installedSkills = installSkillsRuntimePlugin(bridge, {
      cwd: runtime.projectRoot,
      coreRoot: path.join(runtime.projectRoot, 'skills', 'core'),
      provenancePath: path.join(runtime.projectRoot, 'skills', 'core', 'provenance.json'),
      taskRootFor,
      availableTools: [
        'worker_run', 'scraping_run', 'delivery_publish',
        'workspace_create', 'workflow_plan', 'artifact_read',
      ],
      allowedRiskClasses: ['read', 'network', 'write', 'destructive', 'external_code'] satisfies RiskClass[],
    })
    disposers.push(() => installedSkills.dispose())
    disposers.push(installDataAnalysisTools(bridge, {
      executeWorker,
      taskRootFor,
      getState,
      // Recheck against the log under its append lock: a policy decision may
      // become stale before execution, and invalid retries must never persist.
      appendWorkflowEvent: event => new EventStore(taskRootFor(event.taskId))
        .appendBatch([event], { validateProjection: true }),
    }))
    // Task 10 consumes the same stable event seam for pause/resume and fork orchestration.
    disposers.push(bridge.observeSessionEvent(() => {}))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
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
export * from './operation-catalog.js'
