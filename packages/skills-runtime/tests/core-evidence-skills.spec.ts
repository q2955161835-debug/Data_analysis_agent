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
})
