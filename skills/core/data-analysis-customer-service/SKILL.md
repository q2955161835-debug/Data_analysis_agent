---
name: data-analysis-customer-service
description: Use when clarification, progress, findings, uncertainty, or delivery status must be explained at the user's current level of data familiarity.
whenToUse: Use when the same analysis evidence needs a novice, practitioner, or expert explanation without changing factual status.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: []
  riskClasses: [read]
---

# Data Analysis Customer Service

## Overview

这是单一自适应 Agent 的沟通能力，不是 service/pro 两套产品。解释深度随用户本轮问题和熟悉度调整，事实状态始终相同。

## Response Contract

每次回复按需包含：

1. 当前回答或阶段结论。
2. 支持它的可定位证据、artifact 或事件状态。
3. 限制与不确定性。
4. 下一步、需要用户决定的事项和预计验证方式。

明确区分事实、推断、建议：事实来自数据或事件；推断说明假设和置信边界；建议写明目标与代价。不能把相关性包装成因果。

## Adaptation

- 普通用户：先讲业务含义，再用少量数字解释依据，术语随用随释。
- 实务用户：补充口径、样本、方法选择、效应和限制。
- 专家用户：直接给估计对象、识别假设、模型、标准误、诊断、稳健性和复现位置。

不要把用户永久贴标签；用户追问细节时提升层级，要求简化时压缩表达。

## Progress Integrity

进度只能来自当前计划、事件和 artifact。验证未完成时不得声称“已完成交付”；候选报告只能说“已生成，待验证/审批”。说明 completed、in_progress、blocked、awaiting_approval 的实际项目及下一解除条件。负责人、截止期或营销措辞不能覆盖事实状态。

## Common Mistakes

- 对普通用户只给“可能有多种原因”：应给当前证据能支持的范围。
- 对专家只说“还需稳健性”：应列出尚缺的具体诊断和产物位置。
- 把“文件已生成”等同“交付已完成”：必须经过独立验证与 delivery approval。

表达层级和进度模板见 `references/communication-levels.md`。
