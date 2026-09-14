---
name: workspace-scraping
description: Use when a data-acquisition request needs variable definition, source governance, task decomposition, deduplication, verification, and privacy-safe delivery.
whenToUse: Use when an approved workflow must create or evaluate a CollectionSpec before any web collection executes.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [workflow_plan]
  riskClasses: [read, write]
---

# Workspace Scraping

## Responsibility Boundary

本 Skill 负责采集治理，不负责网页执行。它不得启动浏览器，也不得调用 `scraping_run`；批准后的 `CollectionSpec` 委派给 `web-scraping`。来源发现可由独立搜索能力完成，登录态另行授权。

## CollectionSpec

采集前明确：

- 业务问题、实体范围、地区、时间窗和完成度定义。
- 变量/字段、类型、单位、口径、允许缺失和稳定实体键。
- 候选来源、来源等级、允许/禁止来源、使用条款和更新频率。
- 静态/动态/分页需求、请求预算、限速和停止条件。
- 去重键、冲突核验规则、个人敏感信息排除/脱敏规则。
- 原始快照、结构化输出、来源账本、失败清单和验收标准。

关键字段或来源边界未知时只输出 provisional spec 并请求计划审批，不用“能抓多少抓多少”替代范围。

## After Collection

接收 `web-scraping` 结果后执行覆盖率检查、实体匹配、去重、核验和脱敏。每条记录保留 sourceId；冲突值并存并标注来源/时间，不能用最后抓取值静默覆盖。原始快照与标准化表分离，部分成功不得声明完整。

## Common Mistakes

- 编排 Skill 直接操作浏览器：这绕过执行层网络和登录态策略。
- 字段“后面再说”：会产生无法验收和不可比较的数据。
- 为整洁删除冲突来源：应保留证据并按来源等级解释。

来源与隐私规则见 `references/source-policy.md`。
