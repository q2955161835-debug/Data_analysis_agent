import { describe, expect, test } from 'vitest'

import { reviewNetworkRequest } from '../src/network-policy.js'


describe('network policy', () => {
  test.each([
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    'https://user:password@example.com/data',
  ])('denies unsafe network target %s', (url) => {
    expect(reviewNetworkRequest({ url, approvedHosts: [] })).toMatchObject({ kind: 'deny' })
  })

  test('asks for a public host and allows only the exact approved host', () => {
    expect(reviewNetworkRequest({ url: 'https://data.example.com/source', approvedHosts: [] })).toEqual({
      kind: 'ask', host: 'data.example.com', reason: 'POLICY_NETWORK_APPROVAL_REQUIRED',
    })
    expect(reviewNetworkRequest({
      url: 'https://data.example.com/source', approvedHosts: ['data.example.com'],
    })).toEqual({ kind: 'allow', host: 'data.example.com' })
  })

  test('does not let a redirect or login state reuse a narrower approval', () => {
    expect(reviewNetworkRequest({
      url: 'https://data.example.com/source',
      redirects: ['https://cdn.other.example/file'],
      approvedHosts: ['data.example.com'],
    })).toEqual({ kind: 'ask', host: 'cdn.other.example', reason: 'POLICY_REDIRECT_APPROVAL_REQUIRED' })
    expect(reviewNetworkRequest({
      url: 'https://data.example.com/private', approvedHosts: ['data.example.com'], usesLoginState: true,
    })).toEqual({ kind: 'ask', host: 'data.example.com', reason: 'POLICY_LOGIN_STATE_APPROVAL_REQUIRED' })
  })
})
