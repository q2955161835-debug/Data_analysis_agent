export const name = 'live-headless-limits'
export const inject = ['approval']


const MAX_MODEL_CALLS = 4
const MAX_TOKENS = 1024
const APPROVED_REASON_PREFIXES = [
  'worker_run (S001-quality-profile/live-quality-001): external_code, read, write; argsDigest=',
  'worker_run (S002-statistics-descriptive/live-statistics-001): external_code, read, write; argsDigest=',
]


function boundedPositiveInteger(value, fallback, maximum) {
  if (typeof value !== 'string' || value.length === 0) return fallback
  if (!/^[1-9]\d*$/u.test(value)) throw new Error('LIVE_HEADLESS_LIMIT_CONFIGURATION_INVALID')
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) throw new Error('LIVE_HEADLESS_LIMIT_CONFIGURATION_INVALID')
  return parsed
}


function configuredWorkerDigests() {
  const values = [process.env.DA_LIVE_WORKER_CALL_DIGEST_1, process.env.DA_LIVE_WORKER_CALL_DIGEST_2]
  if (values.some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) || new Set(values).size !== 2) {
    throw new Error('LIVE_HEADLESS_WORKER_DIGEST_CONFIGURATION_INVALID')
  }
  return new Set(values.map((digest, index) => `${APPROVED_REASON_PREFIXES[index]}${digest}`))
}


export function apply(ctx) {
  let modelCalls = 0
  const maxModelCalls = boundedPositiveInteger(process.env.DA_LIVE_MAX_MODEL_CALLS, MAX_MODEL_CALLS, MAX_MODEL_CALLS)
  const maxTokens = boundedPositiveInteger(process.env.DA_LIVE_MAX_TOKENS, MAX_TOKENS, MAX_TOKENS)
  const remainingWorkerApprovalReasons = configuredWorkerDigests()
  ctx.on('agent/request', async (_request, next) => {
    modelCalls += 1
    if (modelCalls > maxModelCalls) throw new Error('LIVE_HEADLESS_MODEL_CALL_LIMIT_EXCEEDED')
    return { ...await next(), maxTokens, reasoningEffort: 'off' }
  })
  ctx.on('approval/request', (request, next) => {
    if (request.toolName === 'worker_run' && remainingWorkerApprovalReasons.delete(request.reason)) return 'allowed-once'
    return next()
  })
}
