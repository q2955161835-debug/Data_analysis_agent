export const name = 'live-web-limits'


const MAX_MODEL_CALLS = 16
const MAX_TOKENS = 2048


function configuredLimit(value, fallback, maximum) {
  if (typeof value !== 'string' || value.length === 0) return fallback
  if (!/^[1-9]\d*$/u.test(value)) throw new Error('LIVE_WEB_LIMIT_CONFIGURATION_INVALID')
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > maximum) throw new Error('LIVE_WEB_LIMIT_CONFIGURATION_INVALID')
  return parsed
}


export function apply(ctx) {
  let modelCalls = 0
  const maxModelCalls = configuredLimit(process.env.DA_LIVE_MAX_MODEL_CALLS, MAX_MODEL_CALLS, MAX_MODEL_CALLS)
  const maxTokens = configuredLimit(process.env.DA_LIVE_MAX_TOKENS, MAX_TOKENS, MAX_TOKENS)
  ctx.on('agent/request', async (_request, next) => {
    modelCalls += 1
    if (modelCalls > maxModelCalls) throw new Error('LIVE_WEB_MODEL_CALL_LIMIT_EXCEEDED')
    return { ...await next(), maxTokens }
  })
}
