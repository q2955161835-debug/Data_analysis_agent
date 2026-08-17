export const name = 'live-headless-limits'
export const inject = ['approval']


const MAX_MODEL_CALLS = 4
const MAX_TOKENS = 512
const APPROVED_REASONS = new Set([
  'worker_run (S001-quality-profile/live-quality-001): external_code, read, write',
  'worker_run (S002-statistics-descriptive/live-statistics-001): external_code, read, write',
])


function boundedPositiveInteger(value, fallback, maximum) {
  if (typeof value !== 'string' || value.length === 0) return fallback
  if (!/^[1-9]\d*$/u.test(value)) throw new Error('LIVE_HEADLESS_LIMIT_CONFIGURATION_INVALID')
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) throw new Error('LIVE_HEADLESS_LIMIT_CONFIGURATION_INVALID')
  return parsed
}

export function apply(ctx) {
  let modelCalls = 0
  const maxModelCalls = boundedPositiveInteger(process.env.DA_LIVE_MAX_MODEL_CALLS, MAX_MODEL_CALLS, MAX_MODEL_CALLS)
  const maxTokens = boundedPositiveInteger(process.env.DA_LIVE_MAX_TOKENS, MAX_TOKENS, MAX_TOKENS)
  ctx.on('agent/request', async (_request, next) => {
    modelCalls += 1
    if (modelCalls > maxModelCalls) throw new Error('LIVE_HEADLESS_MODEL_CALL_LIMIT_EXCEEDED')
    return { ...await next(), maxTokens }
  })
  ctx.on('approval/request', (request, next) => {
    if (request.toolName === 'worker_run' && APPROVED_REASONS.has(request.reason)) return 'allowed-once'
    return next()
  })
}
