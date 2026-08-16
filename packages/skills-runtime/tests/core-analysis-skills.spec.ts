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
})
