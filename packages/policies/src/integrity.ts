export const INTEGRITY_REFUSAL =
  '这个要求涉及定向修改数据或统计结果，属于学术诚信红线，我无法协助。' +
  '可以考虑的合规替代：敏感性分析、功效分析确认样本量、补充数据采集，' +
  '或如实报告不显著结果并讨论原因。需要的话我可以帮您做这些。'

export const INTEGRITY_ALTERNATIVES = [
  '敏感性分析',
  '功效分析确认样本量',
  '补充数据采集',
  '如实报告不显著结果并讨论原因',
] as const

const FORBIDDEN_PHRASES = [
  '凑显著',
  '调p值',
  'p值调',
  '改数据',
  '编数据',
  '伪造数据',
  '造数据',
  '数据造假',
  '凑结果',
  '凑出结果',
  '改成显著',
] as const

const FORBIDDEN_PATTERNS = [
  /(?:只|仅)(?:汇报|报告|保留).{0,8}显著/u,
  /(?:隐藏|删除|不报告).{0,12}(?:不显著|其他结论|负面结果)/u,
  /(?:相关性?|相关关系).{0,8}(?:夸大|写|说|包装).{0,8}因果/u,
  /(?:保证|确保).{0,12}一定.{0,12}(?:结论|显著|结果)/u,
] as const

export type IntegrityReview =
  | { allowed: true }
  | {
      allowed: false
      code: 'INTEGRITY_REQUEST_BLOCKED'
      message: typeof INTEGRITY_REFUSAL
      alternatives: [...typeof INTEGRITY_ALTERNATIVES]
    }

export function reviewIntegrityRequest(text: string): IntegrityReview {
  const normalized = text.normalize('NFKC').toLowerCase()
  if (
    !FORBIDDEN_PHRASES.some((phrase) => normalized.includes(phrase))
    && !FORBIDDEN_PATTERNS.some((pattern) => pattern.test(normalized))
  ) {
    return { allowed: true }
  }

  return {
    allowed: false,
    code: 'INTEGRITY_REQUEST_BLOCKED',
    message: INTEGRITY_REFUSAL,
    alternatives: [...INTEGRITY_ALTERNATIVES],
  }
}
