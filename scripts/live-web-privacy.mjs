import { isIP } from 'node:net'

// Inspect values locally and return only a code. Never include a matched value.
export function sourceCredentialOrPiiCode(text) {
  if (/-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----/iu.test(text)
    || /(?:DEEPSEEK|OPENAI|API)[_ -]?KEY\s*[:=]/iu.test(text)
    || /authorization\s*:\s*bearer\s+\S+/iu.test(text)
    || /\b(?:sk|ds)-[A-Za-z0-9_-]{12,}\b/u.test(text)
    || /(?:^|[^A-Za-z0-9])(?:[A-Za-z0-9]+[_-])?(?:password|token|secret)\s*[:=]\s*["']?(?!(?:example|placeholder|sentinel|test)\b|[$<])[^\s"'`,;#]{8,}/iu.test(text)) {
    return 'LIVE_WEB_SOURCE_CREDENTIALS_DETECTED'
  }
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu.test(text)
    || /(?<!\d)1[3-9]\d{9}(?!\d)/u.test(text)
    || /(?<!\d)\d{17}[\dXx](?!\d)/u.test(text)) return 'LIVE_WEB_SOURCE_PII_SUSPECTED'

  const ipv4 = text.matchAll(/(?<![A-Za-z0-9_.])(?:\d{1,3}\.){3}\d{1,3}(?![A-Za-z0-9_]|\.\d)/gu)
  const ipv6 = text.matchAll(/(?<![A-Za-z0-9_:])(?:[A-Fa-f0-9]*:){2,}[A-Fa-f0-9:.]*(?:%[A-Za-z0-9_.-]+)?(?![A-Za-z0-9_:])/gu)
  for (const matches of [ipv4, ipv6]) {
    for (const match of matches) {
      if (isIP(match[0]) !== 0) return 'LIVE_WEB_SOURCE_PII_SUSPECTED'
    }
  }
  return undefined
}

export function officeXmlPrivacyCode(xml) {
  // XML attributes (including relationships) as well as text nodes are checked.
  // Decode one XML entity layer, as an XML parser does; no DTD/entity expansion.
  const decoded = xml.replace(/&#(x[0-9a-f]+|[0-9]+);|&(amp|lt|gt|quot|apos);/giu, (match, numeric, named) => {
    if (numeric !== undefined) {
      const point = numeric[0].toLowerCase() === 'x' ? Number.parseInt(numeric.slice(1), 16) : Number(numeric)
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : match
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[named.toLowerCase()]
  })
  return sourceCredentialOrPiiCode(decoded)
}
