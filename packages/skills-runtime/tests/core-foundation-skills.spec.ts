import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, test } from 'vitest'


async function skillFile(name: string, relative = 'SKILL.md'): Promise<string> {
  return readFile(path.resolve('skills', 'core', name, relative), 'utf8')
}


describe('core foundation skills', () => {
  test('task-workspace preserves task identity and never overwrites a collision', async () => {
    const skill = await skillFile('task-workspace')
    const layout = await skillFile('task-workspace', 'references/layout.md')

    expect(skill).toMatch(/创建|恢复|索引|归档/u)
    expect(skill).toMatch(/禁止覆盖|不得覆盖/u)
    expect(skill).toMatch(/新(?:的)?\s*taskId|new taskId/iu)
    expect(skill).toContain('tasks/<taskId>/input')
    expect(skill).toContain('output/candidate')
    expect(skill).toContain('output/final')
    expect(skill).toContain('manifest.json')
    expect(skill).toMatch(/哈希/u)
    expect(layout).toMatch(/input.*只读|input.*不可变/u)
    expect(layout).toMatch(/备份.*不能替代.*Git/u)
  })
})
