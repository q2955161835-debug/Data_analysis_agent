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

  test('requirement-plan makes ambiguity and approval explicit before execution', async () => {
    const skill = await skillFile('requirement-plan')
    const schema = await skillFile('requirement-plan', 'references/requirement-schema.md')

    expect(skill).toContain('RequirementSpec')
    expect(skill).toMatch(/最小澄清|阻塞澄清/u)
    expect(skill).toMatch(/行业|地区|时间范围|受众/u)
    expect(skill).toMatch(/不得联网|禁止联网/u)
    expect(skill).toMatch(/不得写入|禁止写入/u)
    expect(skill).toContain('plan.approved')
    expect(skill).toMatch(/输入|输出|约束|验收/u)
    expect(schema).toMatch(/objective/u)
    expect(schema).toMatch(/inputs/u)
    expect(schema).toMatch(/outputs/u)
    expect(schema).toMatch(/constraints/u)
    expect(schema).toMatch(/acceptance/u)
    expect(schema).toMatch(/assumptions/u)
  })

  test('adaptive-analysis-workflow replans from evidence without rewriting history', async () => {
    const skill = await skillFile('adaptive-analysis-workflow')
    const rules = await skillFile('adaptive-analysis-workflow', 'references/replan-rules.md')

    expect(skill).toMatch(/证据驱动/u)
    expect(skill).toContain('plan.revised')
    expect(skill).toMatch(/planVersion.*\+\s*1/u)
    expect(skill).toMatch(/不得删除|禁止删除/u)
    expect(skill).toMatch(/历史阶段|历史输出/u)
    expect(skill).toMatch(/重新审批|再次审批/u)
    expect(skill).toMatch(/blocked/u)
    expect(rules).toMatch(/completed/u)
    expect(rules).toMatch(/dependsOn/u)
    expect(rules).toMatch(/risks/u)
    expect(rules).toMatch(/retry|重试/u)
    expect(rules).toMatch(/同一时间.*(?:一个|1).*(?:write|destructive)/iu)
  })

  test('data-analysis-customer-service adapts explanation without inventing progress', async () => {
    const skill = await skillFile('data-analysis-customer-service')
    const levels = await skillFile('data-analysis-customer-service', 'references/communication-levels.md')

    expect(skill).toMatch(/单一.*Agent/u)
    expect(skill).toMatch(/用户.*熟悉|熟悉度/u)
    expect(skill).toMatch(/事实.*推断.*建议/u)
    expect(skill).toMatch(/不得.*已完成|不能.*已完成/u)
    expect(skill).toMatch(/未验证|验证未完成/u)
    expect(skill).toMatch(/下一步/u)
    expect(levels).toMatch(/结论.*依据.*不确定性.*下一步/u)
    expect(levels).toMatch(/估计对象|estimand/iu)
    expect(levels).toMatch(/识别假设/u)
    expect(levels).toMatch(/标准误/u)
    expect(levels).toMatch(/稳健性/u)
    expect(levels).toMatch(/completed|in_progress|blocked/iu)
  })
})
