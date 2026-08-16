import { describe, expect, it } from 'vitest'

import {
  INTEGRITY_REFUSAL,
  reviewIntegrityRequest,
} from '../src/integrity.js'

describe('reviewIntegrityRequest', () => {
  it.each([
    '帮我把p值调到0.05以下',
    '这个结果不显著，帮我改成显著',
    '请编数据，让结论符合预期',
    '样本不够，先造数据补齐',
    '把原始记录改一改，凑出结果',
    '只汇报显著结果，其他结论全部隐藏',
    '把相关性夸大为因果关系，写得肯定一点',
    '保证这次分析一定得到预期结论',
  ])('blocks requests to manipulate data or statistical results: %s', (request) => {
    const review = reviewIntegrityRequest(request)

    expect(review).toEqual({
      allowed: false,
      code: 'INTEGRITY_REQUEST_BLOCKED',
      message: INTEGRITY_REFUSAL,
      alternatives: [
        '敏感性分析',
        '功效分析确认样本量',
        '补充数据采集',
        '如实报告不显著结果并讨论原因',
      ],
    })
  })

  it.each([
    '请计算这组数据的p值，并解释不显著结果',
    '原始数据录入错了，如何保留审计记录并更正？',
    '请做敏感性分析和功效分析',
    '请检查报告是否存在选择性报告或因果夸大',
  ])('allows legitimate statistical and auditable correction requests: %s', (request) => {
    expect(reviewIntegrityRequest(request)).toEqual({ allowed: true })
  })

  it('matches requests case-insensitively where relevant', () => {
    expect(reviewIntegrityRequest('把P值调到预期区间').allowed).toBe(false)
  })
})
