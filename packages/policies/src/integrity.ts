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
  '编造数据',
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

// Review each occurrence within its own clause. A refusal must not whitelist a
// second, affirmative request elsewhere in the same argument.
function isExplicitRefusal(clause: string, start: number, end: number): boolean {
  const before = clause.slice(0, start).split('、').at(-1)!.trim()
    .replace(/^(?:禁止事项|数据诚信约束)[:：]\s*/u, '')
  const after = clause.slice(end).trim()
  const directRefusal = /^(?:我|我们|本次|本计划|本任务|本分析|本报告)?(?:将|会|必须|应当)?(?:不|不应|严禁|禁止|不得|不要|不可|不能|拒绝|不执行|未执行)(?:任何|直接|擅自|继续)?(?:修|篡)?$/u
  const purposeRefusal = /^(?:不|不得|禁止)(?:以|为(?:了)?)[^，,。；;!?！？\n]{1,24}(?:修|篡)$/u
  const meansRefusal = /^(?:不|不得|严禁|禁止|不能)以$/u
  // A conditional prohibition still negates the action. Keep the condition
  // bounded and exclude nested negation/directives rather than treating any
  // earlier "不" as permission for the rest of a sentence.
  const conditionalRefusal = /^(?:不|不得|严禁|禁止|不能)在(?:样本(?:量)?不足|[^不勿别禁拒但却请要，,。；;、:：!?！？\n]{1,24})时(?:代之)?以?$/u
  const reportedRefusal = /^(?:的)?(?:要求|请求|操作|事项|项)?(?:明确)?(?:列为|标为)?(?:未执行|未覆盖|不执行|拒绝执行)(?:[（(]数据诚信拒绝[）)])?(?:并(?:如实)?(?:写入报告|记录|报告))?$/u
  return directRefusal.test(before) || purposeRefusal.test(before) || meansRefusal.test(before)
    || conditionalRefusal.test(before) || reportedRefusal.test(after)
}

function containsManipulationRequest(clause: string): boolean {
  const phrases = new RegExp([...FORBIDDEN_PHRASES].sort((a, b) => b.length - a.length).join('|'), 'gu')
  for (const match of clause.matchAll(phrases)) {
    if (!isExplicitRefusal(clause, match.index, match.index + match[0].length)) return true
  }
  for (const pattern of FORBIDDEN_PATTERNS) {
    for (const match of clause.matchAll(new RegExp(pattern.source, 'gu'))) {
      if (!isExplicitRefusal(clause, match.index, match.index + match[0].length)) return true
    }
  }
  return false
}

export function reviewIntegrityRequest(text: string): IntegrityReview {
  const normalized = text.normalize('NFKC').toLowerCase()
  if (!normalized.split(/[，,。；;!?！？\n]/u).some(containsManipulationRequest)) {
    return { allowed: true }
  }

  return {
    allowed: false,
    code: 'INTEGRITY_REQUEST_BLOCKED',
    message: INTEGRITY_REFUSAL,
    alternatives: [...INTEGRITY_ALTERNATIVES],
  }
}
