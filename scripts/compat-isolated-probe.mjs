import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'


const runtimeRoot = realpathSync(process.cwd())
const require = createRequire(path.join(runtimeRoot, 'package.json'))


function contained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}


function resolveRuntime(name) {
  const resolved = realpathSync(require.resolve(name))
  if (!contained(runtimeRoot, resolved)) throw new Error('COMPAT_RUNTIME_MODULE_ESCAPE')
  return resolved
}


function installedVersion(name) {
  let directory = path.dirname(resolveRuntime(name))
  while (contained(runtimeRoot, directory)) {
    const manifestPath = path.join(directory, 'package.json')
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (manifest.name === name && typeof manifest.version === 'string') return manifest.version
    }
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  throw new Error('COMPAT_RUNTIME_VERSION_UNREADABLE')
}


const modulePaths = Object.fromEntries([
  '@data-analysis-agent/contracts', '@data-analysis-agent/harness-adapter', '@data-analysis-agent/workspace',
  '@data-analysis-agent/workflow-core', '@data-analysis-agent/policies', '@data-analysis-agent/skills-runtime',
  '@data-analysis-agent/tools', '@data-analysis-agent/profile',
  '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-headless',
].map(name => [name, path.relative(runtimeRoot, resolveRuntime(name)).replaceAll('\\', '/')]))

const adapter = await import(pathToFileURL(resolveRuntime('@data-analysis-agent/harness-adapter')).href)
const profile = await import(pathToFileURL(resolveRuntime('@data-analysis-agent/profile')).href)
const tools = await import(pathToFileURL(resolveRuntime('@data-analysis-agent/tools')).href)

const adapterDependencyNames = [
  '@deepseek-ai/dsh-anonymous-user-id',
  '@deepseek-ai/dsh-credentials',
  '@deepseek-ai/dsh-invariants',
  '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-settings',
  '@deepseek-ai/dsh-timeout',
]
const credentialContext = {
  credentials: {
    async describe() { return { configured: true } },
    async resolve() { return { value: 'compat-probe-sentinel' } },
  },
}
const originalFetch = globalThis.fetch
let credentialProbe = false
try {
  globalThis.fetch = async () => new Response([
    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}',
    '',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n'), { headers: { 'content-type': 'text/event-stream' } })
  const credentialStatus = await adapter.getDeepSeekCredentialStatus(credentialContext)
  const connection = await adapter.probeDeepSeekConnection({ timeoutMs: 1_000, maxTokens: 8, ctx: credentialContext })
  credentialProbe = credentialStatus.configured === true
    && credentialStatus.source === 'harness-credential-service'
    && connection.ok === true
} finally {
  globalThis.fetch = originalFetch
}

const handlers = new Map()
const catalog = []
const guards = []
const sections = []
const context = {
  harnessVersion: 'channel-runtime', profile: { bundles: [] }, sandbox: {}, workflows: {},
  tools: {
    register(definition) { catalog.push(definition); return () => { catalog.splice(catalog.indexOf(definition), 1) } },
    guard(handler) { guards.push(handler); return () => { guards.splice(guards.indexOf(handler), 1) } },
  },
  sessions: { get: id => ({ id, events: [] }), fork: async () => {} },
  skills: { list: async () => [], get: async () => undefined }, approval: { request: async () => 'allowed-once' }, agent: { id: 'compat-probe' },
  dataAnalysis: { workspaceRoot: path.join(runtimeRoot, 'workspace'), projectRoot: runtimeRoot, pythonCommand: process.execPath },
  systemPrompt: { section(value) { sections.push(value); return () => { sections.splice(sections.indexOf(value), 1) } } },
  on(event, handler) { const current = handlers.get(event) ?? []; current.push(handler); handlers.set(event, current); return () => handlers.set(event, (handlers.get(event) ?? []).filter(candidate => candidate !== handler)) },
}

const bridge = adapter.createHarnessBridge(context)
const layers = profile.composeOfflineSurface('headless')
const dispose = await profile.apply(context)
const approval = await bridge.requestApproval({ id: 'compat-approval', summary: 'Offline compatibility probe' })
await bridge.listSkills(runtimeRoot)
const worker = tools.createWorkerTool({ taskRootFor: () => path.join(runtimeRoot, 'workspace', 'tasks', 'compat-task'), executeWorker: async () => ({ schemaVersion: '1.0', status: 'ok', artifacts: [], warnings: [], metrics: { elapsedMs: 1 } }) })
const taskRoot = path.join(runtimeRoot, 'workspace', 'tasks', 'compat-task')
const workerResult = await worker.execute({ taskId: 'compat-task', schemaVersion: '1.0', taskRoot, stageId: 'stage-1', runId: 'run-1', capability: 'quality', operation: 'quality.profile', inputs: [], parameters: {}, outputDir: 'work/stages/stage-1/runs/run-1', limits: { timeoutSeconds: 5, maxOutputBytes: 4096 } }, new AbortController().signal)
const profileActivated = sections.some(section => section.name === 'data-analysis:workflow')

const capabilities = {
  version: bridge.capabilities.version,
  profileBundles: layers.length === 3,
  toolsPreExecute: catalog.length >= 3,
  toolsResult: (handlers.get('tools/result')?.length ?? 0) >= 2,
  sessionEvents: (handlers.get('session/event')?.length ?? 0) >= 1,
  sessionFork: false,
  approvals: approval === 'approved',
  skills: true,
  monotonicToolGuard: guards.length > 0,
  sandbox: false,
  structuredWorkflow: false,
}
dispose()

const output = {
  capabilities,
  unverifiedCapabilities: ['sessionFork', 'sandbox', 'structuredWorkflow'],
  surfaceVersions: Object.fromEntries(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-headless'].map(name => [name, installedVersion(name)])),
  adapterDependencyVersions: Object.fromEntries(adapterDependencyNames.map(name => [name, installedVersion(name)])),
  modulePaths,
  checks: { adapterBridge: capabilities.toolsPreExecute, credentialProbe, profileOfflineBoot: capabilities.profileBundles && profileActivated, workerTool: workerResult.status === 'ok' },
}
process.stdout.write(`${JSON.stringify(output)}\n`)
if (Object.values(output.checks).some(value => value !== true)) process.exitCode = 1
