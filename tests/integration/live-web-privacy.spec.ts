import { describe, expect, it } from 'vitest'
import { officeXmlPrivacyCode, sourceCredentialOrPiiCode } from '../../scripts/live-web-privacy.mjs'

describe('archive network identifier preflight', () => {
  it.each([
    'address,score\n192.0.2.12,4', 'input/198.51.100.42.csv', 'IP=203.0.113.10',
    'http://[2001:db8::1]:8080/', '2001:db8:1234:5678:90ab:cdef:0123:4567',
    '::ffff:192.0.2.1', '::1', 'fe80::1234%eth0',
  ])('rejects IP text with a value-free code: case %#', text => {
    expect(sourceCredentialOrPiiCode(text)).toBe('LIVE_WEB_SOURCE_PII_SUSPECTED')
  })
  it.each([
    'v10.23.0.1 release; version 1.2.3; 2026-09-08 12:23:45',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:t>score=3</w:t></w:document>',
    'urn:schemas-microsoft-com:office:office', '999.512.333.2', 'a:b:c',
  ])('allows ordinary versions, XML namespaces and non-address text: case %#', text => {
    expect(officeXmlPrivacyCode(text)).toBeUndefined()
  })
  it('checks entity-encoded values in Office cells and external relationships', () => {
    expect(officeXmlPrivacyCode('<t>192&#46;0&#x2e;2.12</t>')).toBe('LIVE_WEB_SOURCE_PII_SUSPECTED')
    expect(officeXmlPrivacyCode('<Relationship Target="http://[2001&#58;db8::1]/"/>')).toBe('LIVE_WEB_SOURCE_PII_SUSPECTED')
    expect(officeXmlPrivacyCode('<t>contact&#64;example.test</t>')).toBe('LIVE_WEB_SOURCE_PII_SUSPECTED')
    expect(officeXmlPrivacyCode('<t>&#99999999;</t>')).toBeUndefined()
  })
})
