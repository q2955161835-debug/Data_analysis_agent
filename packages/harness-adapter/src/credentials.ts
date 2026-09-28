import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  DeepSeekAdapter,
  catalogModelInfo,
  PUBLIC_BASE_URL,
  resolveAdapterOptions,
} from '@deepseek-ai/dsh-llm-deepseek'


const DEEPSEEK_PROVIDER = 'deepseek-official'
const DEEPSEEK_KEY_REF = credentialRef('DEEPSEEK_API_KEY')
const MAX_PROBE_TIMEOUT_MS = 30_000
const MAX_PROBE_TOKENS = 8


export interface CredentialStatus {
  provider: 'deepseek'
  configured: boolean
  source: 'harness-credential-service' | 'environment' | 'none'
}


export interface DeepSeekProbeOptions {
  timeoutMs: number
  maxTokens: number
  ctx?: unknown
}


export interface DeepSeekProbeResult {
  ok: boolean
  model?: string
  latencyMs?: number
}


interface CredentialDescription {
  configured: boolean
}


interface ResolvedCredential {
  value: string
}


interface CredentialService {
  describe?(ref: typeof DEEPSEEK_KEY_REF): Promise<CredentialDescription>
  resolve?(ref: typeof DEEPSEEK_KEY_REF): Promise<ResolvedCredential | undefined>
}


interface CredentialContext {
  credentials?: CredentialService
}


function credentialsOf(ctx: unknown): CredentialService | undefined {
  if (typeof ctx !== 'object' || ctx === null) return undefined
  const credentials = (ctx as CredentialContext).credentials
  return typeof credentials === 'object' && credentials !== null ? credentials : undefined
}


function bounded(value: number, maximum: number): number {
  if (!Number.isFinite(value)) return maximum
  return Math.min(maximum, Math.max(1, Math.floor(value)))
}


async function resolveDeepSeekKey(ctx: unknown): Promise<string | undefined> {
  const credentials = credentialsOf(ctx)
  if (credentials !== undefined) {
    const hit = await credentials.resolve?.(DEEPSEEK_KEY_REF)
    return hit?.value
  }
  const value = process.env.DEEPSEEK_API_KEY?.trim()
  return value === undefined || value.length === 0 ? undefined : value
}


export async function getDeepSeekCredentialStatus(ctx?: unknown): Promise<CredentialStatus> {
  const credentials = credentialsOf(ctx)
  if (credentials !== undefined) {
    try {
      const description = await credentials.describe?.(DEEPSEEK_KEY_REF)
      return {
        provider: 'deepseek',
        configured: description?.configured === true,
        source: description?.configured === true ? 'harness-credential-service' : 'none',
      }
    } catch {
      return { provider: 'deepseek', configured: false, source: 'none' }
    }
  }

  return process.env.DEEPSEEK_API_KEY?.trim()
    ? { provider: 'deepseek', configured: true, source: 'environment' }
    : { provider: 'deepseek', configured: false, source: 'none' }
}


export async function probeDeepSeekConnection(opts: DeepSeekProbeOptions): Promise<DeepSeekProbeResult> {
  const timeoutMs = bounded(opts.timeoutMs, MAX_PROBE_TIMEOUT_MS)
  const maxTokens = bounded(opts.maxTokens, MAX_PROBE_TOKENS)
  const connection = resolveAdapterOptions({
    baseURL: process.env.DEEPSEEK_BASE_URL?.trim() || PUBLIC_BASE_URL,
    maxTokens,
    streamIdleTimeoutMs: timeoutMs,
    thinking: 'disabled',
  })
  const adapterConfiguration = {
    options: () => connection,
    resolveAuth: async () => {
      const key = await resolveDeepSeekKey(opts.ctx)
      if (key === undefined) throw new Error('MISSING_CREDENTIAL')
      return { headers: { 'x-api-key': key } }
    },
    discoverModels: async (provider: string) => connection.models.map(model => catalogModelInfo(provider, model)),
    resolveUserId: () => 'data-analysis-preflight' as never,
    // Newer Harness adapters require the same empty extension hook used by
    // their official plugin when no request-extension service is registered.
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  }
  const adapter = new DeepSeekAdapter(adapterConfiguration)

  try {
    const models = await adapter.listModels(DEEPSEEK_PROVIDER)
    const model = models.find(candidate => candidate.id === 'deepseek-flash')?.id ?? models[0]?.id
    if (model === undefined) return { ok: false }

    const startedAt = performance.now()
    const signal = AbortSignal.timeout(timeoutMs)
    for await (const chunk of adapter.stream({
      provider: DEEPSEEK_PROVIDER,
      model,
      messages: [createUserMessage({
        content: [{ type: 'text', text: 'ok' }],
        source: { kind: 'user' },
      })],
      maxTokens,
      signal,
    })) {
      if (chunk.type !== 'finish') continue
      if (chunk.reason.kind !== 'stop' && chunk.reason.kind !== 'max-tokens') return { ok: false }
      return { ok: true, model, latencyMs: Math.round(performance.now() - startedAt) }
    }
  } catch {
    // Provider errors are intentionally reduced to a stable failed probe result.
  }
  return { ok: false }
}
