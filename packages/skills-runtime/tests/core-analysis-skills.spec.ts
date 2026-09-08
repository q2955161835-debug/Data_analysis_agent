import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, test } from 'vitest'


async function skillFile(name: string, relative = 'SKILL.md'): Promise<string> {
  return readFile(path.resolve('skills', 'core', name, relative), 'utf8')
}


describe('core analysis, delivery, and validation skills', () => {
  test('statistical-analysis binds method choice and complete reporting to Worker artifacts', async () => {
    const skill = await skillFile('statistical-analysis')
    const methods = await skillFile('statistical-analysis', 'references/method-selection.md')

    for (const operation of [
      'statistics.survey.analyze', 'statistics.descriptive', 'statistics.group_compare',
      'statistics.correlation', 'statistics.regression', 'statistics.factor_diagnostics',
      'statistics.frequency', 'statistics.contingency', 'statistics.logistic',
    ]) expect(skill).toContain(operation)
    expect(skill).toMatch(/前提|假设检查/u)
    expect(skill).toMatch(/效应量/u)
    expect(skill).toMatch(/置信区间/u)
    expect(skill).toMatch(/不显著/u)
    expect(skill).toMatch(/多重/u)
    expect(skill).toMatch(/不得.*因果|不能.*因果/u)
    expect(methods).toMatch(/独立/u)
    expect(methods).toMatch(/正态/u)
    expect(methods).toMatch(/方差/u)
    expect(methods).toMatch(/共线/u)
    expect(methods).toMatch(/参数.*非参数.*稳健/u)
    expect(methods).toMatch(/样本量|功效/u)
  })

  test('econometrics-analysis makes the estimand and identification assumptions auditable', async () => {
    const skill = await skillFile('econometrics-analysis')
    const diagnostics = await skillFile('econometrics-analysis', 'references/diagnostics.md')

    for (const operation of [
      'econometrics.panel', 'econometrics.did', 'econometrics.iv', 'econometrics.timeseries',
    ]) expect(skill).toContain(operation)
    expect(skill).toMatch(/estimand/iu)
    expect(skill).toMatch(/识别假设/u)
    expect(skill).toMatch(/标准误|聚类/u)
    expect(skill).toMatch(/稳健/u)
    expect(skill).toMatch(/不得.*因果|不能.*因果/u)
    expect(diagnostics).toMatch(/平行趋势/u)
    expect(diagnostics).toMatch(/提前/u)
    expect(diagnostics).toMatch(/弱工具|第一阶段/u)
    expect(diagnostics).toMatch(/排除限制/u)
    expect(diagnostics).toMatch(/平稳|单位根/u)
    expect(diagnostics).toMatch(/自相关|异方差/u)
    expect(diagnostics).toMatch(/placebo|安慰剂/iu)
  })

  test('enterprise-analysis separates KPI contracts from business interpretation', async () => {
    const skill = await skillFile('enterprise-analysis')
    const contract = await skillFile('enterprise-analysis', 'references/kpi-contract.md')

    for (const operation of ['enterprise.kpi', 'enterprise.cohort', 'enterprise.variance']) {
      expect(skill).toContain(operation)
    }
    expect(skill).toMatch(/冲突.*保留/u)
    expect(skill).toMatch(/批准|确认/u)
    expect(skill).toMatch(/事实.*解释.*建议/u)
    expect(skill).toMatch(/缺失.*零/u)
    expect(skill).toMatch(/不得.*因果|不能.*因果/u)
    expect(contract).toMatch(/numerator/iu)
    expect(contract).toMatch(/denominator/iu)
    expect(contract).toMatch(/grain/iu)
    expect(contract).toMatch(/单位|currency/iu)
    expect(contract).toMatch(/退款|排除/u)
    expect(contract).toMatch(/owner/iu)
    expect(contract).toMatch(/version/iu)
    expect(contract).toMatch(/source/iu)
  })

  test('deliverable-production creates traceable candidates but never publishes final output', async () => {
    const skill = await skillFile('deliverable-production')
    const contract = await skillFile('deliverable-production', 'references/artifact-contract.md')

    expect(skill).toContain('delivery.package')
    expect(skill).toContain('output/candidate')
    expect(skill).toMatch(/不得.*output\/final|不能.*output\/final/u)
    expect(skill).toMatch(/DOCX.*XLSX.*PDF/u)
    expect(skill).toMatch(/三线表|图表/u)
    expect(skill).toMatch(/复现/u)
    expect(contract).toMatch(/SHA-256/u)
    expect(contract).toMatch(/bytes/iu)
    expect(contract).toMatch(/mediaType/iu)
    expect(contract).toMatch(/sourceArtifact|来源.*artifact/iu)
    expect(contract).toMatch(/locator/iu)
    expect(contract).toMatch(/candidate/iu)
    expect(contract).toMatch(/delivery approval/iu)
  })

  test('delivery-validation independently verifies the current candidate before approval', async () => {
    const skill = await skillFile('delivery-validation')
    const matrix = await skillFile('delivery-validation', 'references/validation-matrix.md')

    expect(skill).toContain('validation.verify')
    expect(skill).toContain('application/vnd.da.validation+json')
    expect(skill).toMatch(/manifest.*SHA-256/iu)
    expect(skill).toMatch(/独立复算/u)
    expect(skill).toMatch(/敏感信息/u)
    expect(skill).toMatch(/失败.*(?:禁止|阻止).*delivery approval/iu)
    expect(skill).toMatch(/通过.*仍需.*delivery approval/iu)
    expect(matrix).toMatch(/数值/u)
    expect(matrix).toMatch(/容差/u)
    expect(matrix).toMatch(/DOCX.*XLSX.*PDF/u)
    expect(matrix).toMatch(/完整性/u)
    expect(matrix).toMatch(/复现/u)
    expect(matrix).toMatch(/candidate.*变化.*失效/iu)
    expect(matrix).toMatch(/pass|fail/iu)
  })
})
