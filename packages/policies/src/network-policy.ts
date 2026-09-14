import net from 'node:net'


export interface NetworkReviewInput {
  url: string
  redirects?: string[]
  approvedHosts: string[]
  usesLoginState?: boolean
}


export type NetworkReview =
  | { kind: 'allow'; host: string }
  | { kind: 'ask'; host: string; reason: string }
  | { kind: 'deny'; host: string; reason: string }


function normalizeHost(host: string): string {
  return host.replace(/^\[|\]$/gu, '').replace(/\.$/u, '').toLowerCase()
}


function unsafeIpv4(host: string): boolean {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [first, second] = parts as [number, number, number, number]
  return first === 0
    || first === 10
    || first === 127
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || first >= 224
}


function unsafeHost(host: string): boolean {
  const normalized = normalizeHost(host)
  if (normalized === 'localhost' || normalized.endsWith('.localhost') || normalized.endsWith('.local')) return true
  if (normalized === '169.254.169.254' || normalized === 'metadata.google.internal') return true
  const ipVersion = net.isIP(normalized)
  if (ipVersion === 4) return unsafeIpv4(normalized)
  if (ipVersion === 6) {
    return normalized === '::1'
      || normalized === '::'
      || normalized.startsWith('fc')
      || normalized.startsWith('fd')
      || normalized.startsWith('fe8')
      || normalized.startsWith('fe9')
      || normalized.startsWith('fea')
      || normalized.startsWith('feb')
  }
  return normalized.length === 0
}


function parseSafeUrl(value: string): { url?: URL; host: string; reason?: string } {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { host: '', reason: 'POLICY_NETWORK_URL_INVALID' }
  }
  const host = normalizeHost(parsed.hostname)
  if (parsed.protocol !== 'https:') return { host, reason: 'POLICY_NETWORK_SCHEME_DENIED' }
  if (parsed.username !== '' || parsed.password !== '') return { host, reason: 'POLICY_NETWORK_CREDENTIALS_DENIED' }
  if (unsafeHost(host)) return { host, reason: 'POLICY_NETWORK_TARGET_DENIED' }
  return { url: parsed, host }
}


export function reviewNetworkRequest(input: NetworkReviewInput): NetworkReview {
  const initial = parseSafeUrl(input.url)
  if (initial.reason !== undefined) return { kind: 'deny', host: initial.host, reason: initial.reason }
  const approved = new Set(input.approvedHosts.map(normalizeHost))
  if (!approved.has(initial.host)) {
    return { kind: 'ask', host: initial.host, reason: 'POLICY_NETWORK_APPROVAL_REQUIRED' }
  }
  for (const redirectValue of input.redirects ?? []) {
    const redirect = parseSafeUrl(redirectValue)
    if (redirect.reason !== undefined) return { kind: 'deny', host: redirect.host, reason: redirect.reason }
    if (!approved.has(redirect.host)) {
      return { kind: 'ask', host: redirect.host, reason: 'POLICY_REDIRECT_APPROVAL_REQUIRED' }
    }
  }
  if (input.usesLoginState === true) {
    return { kind: 'ask', host: initial.host, reason: 'POLICY_LOGIN_STATE_APPROVAL_REQUIRED' }
  }
  return { kind: 'allow', host: initial.host }
}
