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

  test('workspace-scraping governs collection without executing a browser', async () => {
    const skill = await skillFile('workspace-scraping')
    const sources = await skillFile('workspace-scraping', 'references/source-policy.md')

    expect(skill).toContain('CollectionSpec')
    expect(skill).toMatch(/不得.*浏览器|不能.*浏览器/u)
    expect(skill).toMatch(/不得.*scraping_run|不能.*scraping_run/u)
    expect(skill).toContain('web-scraping')
    expect(skill).toMatch(/变量|字段/u)
    expect(skill).toMatch(/去重.*核验.*脱敏/u)
    expect(sources).toMatch(/官方|权威|二级/u)
    expect(sources).toMatch(/允许来源|禁止来源/u)
    expect(sources).toMatch(/冲突.*保留/u)
    expect(sources).toMatch(/个人敏感信息/u)
    expect(sources).toMatch(/URL.*时间.*SHA-256/u)
  })

  test('web-scraping executes only the approved collection scope and access policy', async () => {
    const skill = await skillFile('web-scraping')
    const policy = await skillFile('web-scraping', 'references/execution-policy.md')

    expect(skill).toContain('CollectionSpec')
    expect(skill).toContain('scraping_run')
    expect(skill).toMatch(/静态.*动态.*分页.*批量/u)
    expect(skill).toMatch(/不得.*扩.*(?:来源|字段)|不能.*扩.*(?:来源|字段)/u)
    expect(skill).toMatch(/断点|checkpoint/iu)
    expect(skill).toMatch(/部分.*失败/u)
    expect(policy).toMatch(/robots/iu)
    expect(policy).toMatch(/条款/u)
    expect(policy).toMatch(/Retry-After/iu)
    expect(policy).toMatch(/最大重试|最大尝试/u)
    expect(policy).toMatch(/重定向.*审批/u)
    expect(policy).toMatch(/登录态.*审批/u)
    expect(policy).toMatch(/验证码.*(?:不得|不能).*绕过/u)
    expect(policy).toMatch(/个人敏感信息/u)
    expect(policy).toMatch(/URL.*时间.*状态.*SHA-256/u)
  })
})
