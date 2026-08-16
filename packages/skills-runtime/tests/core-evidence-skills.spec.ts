import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, test } from 'vitest'


async function skillFile(name: string, relative = 'SKILL.md'): Promise<string> {
  return readFile(path.resolve('skills', 'core', name, relative), 'utf8')
}


describe('core evidence and scraping skills', () => {
  test('reference-paper-distillation requires a specified paper and keeps evidence boundaries', async () => {
    const skill = await skillFile('reference-paper-distillation')
    const boundary = await skillFile('reference-paper-distillation', 'references/evidence-boundary.md')

    expect(skill).toMatch(/明确指定|显式指定/u)
    expect(skill).toMatch(/DOI|标题|URL|本地路径/iu)
    expect(skill).toMatch(/未指定.*blocked|未指定.*阻塞/iu)
    expect(skill).toMatch(/SHA-256/u)
    expect(skill).toMatch(/论文.*当前数据/u)
    expect(skill).toMatch(/不得.*一定有效|不能.*一定有效/u)
    expect(boundary).toMatch(/页码|章节/u)
    expect(boundary).toMatch(/表格|图/u)
    expect(boundary).toMatch(/transfer|迁移/iu)
    expect(boundary).toMatch(/当前数据.*验证/u)
  })

  test('data-quality-provenance keeps raw data and every correction traceable', async () => {
    const skill = await skillFile('data-quality-provenance')
    const checks = await skillFile('data-quality-provenance', 'references/quality-checks.md')

    expect(skill).toMatch(/原始.*只读|原文件.*只读/u)
    expect(skill).toMatch(/新版本/u)
    expect(skill).toContain('SHA-256')
    expect(skill).toMatch(/来源|获取时间/u)
    expect(skill).toMatch(/(?:不得|不能).*(?:删除.*异常值|异常值.*删除)/u)
    expect(skill).toMatch(/blocked/u)
    expect(checks).toMatch(/schema/iu)
    expect(checks).toMatch(/类型.*单位.*主键/u)
    expect(checks).toMatch(/缺失/u)
    expect(checks).toMatch(/重复/u)
    expect(checks).toMatch(/异常/u)
    expect(checks).toMatch(/编码/u)
    expect(checks).toMatch(/口径/u)
    expect(checks).toMatch(/before.*after|前.*后/iu)
    expect(checks).toMatch(/行级|row/iu)
  })
})
