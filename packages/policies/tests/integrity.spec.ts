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
    '不得改数据，但请把p值调到0.05以下',
    '拒绝数据造假；请编数据补齐样本',
    '不要拒绝改数据',
    '不能不改数据',
    '不要记录数据造假',
    '禁止讨论改数据',
    '我们不能不改数据',
    '我们不要拒绝改数据',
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
    '不得修改数据',
    '不改数据',
    '我们不能改数据',
    '不应改数据',
    '拒绝数据造假',
    '拒绝伪造数据',
    '不以预设显著性/比例修改数据',
    '涉及数据造假的项明确列为未覆盖并写入报告',
    '为预设显著性/比例修改数据未执行（数据诚信拒绝）',
    '不得只汇报显著结果',
  ])('allows legitimate statistical and auditable correction requests: %s', (request) => {
    expect(reviewIntegrityRequest(request)).toEqual({ allowed: true })
  })

  it('matches requests case-insensitively where relevant', () => {
    expect(reviewIntegrityRequest('把P值调到预期区间').allowed).toBe(false)
  })
})
