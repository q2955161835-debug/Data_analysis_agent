---
name: adaptive-analysis-workflow
description: Use when an approved analysis spans capabilities, evidence invalidates assumptions, or a failed stage requires a controlled replan.
whenToUse: Use when stage dependencies, capability switching, retry, blocking, or plan revision must remain replayable.
metadata:
  version: 1.0.0
  source: project
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [workflow_plan]
  riskClasses: [read, write]
---

# Adaptive Analysis Workflow

## Overview

工作流由证据驱动，而不是由预设业务线锁定。每个状态变化写成事件，当前事实可从计划和事件账本重放。

## Stage Selection

从 RequirementSpec 选择最短兼容 capability 链；阶段必须声明 operation、dependsOn、Skills、inputs、outputs、risks 和 acceptance。只运行依赖已完成的阶段；可并行只读阶段，写入和破坏性阶段保持串行。

## Evidence-Driven Replan

遇到以下任一证据时停止受影响的下游阶段：输入缺失、口径冲突、来源覆盖不足、统计前提失败、模型诊断失败、交付验证缺口。记录失败证据后：

1. 标记当前阶段 `failed` 或 `blocked`，不把部分结果写成完成。
2. 生成 `plan.revised`，令 `planVersion = previous planVersion + 1`。
3. 加入修复/诊断/补采阶段，重连下游依赖并使用新的输出路径。
4. 不得删除历史阶段、历史输出或失败证据，不得降低既有 risks。
5. 提交新计划重新审批；官方会话为完全访问时自动授权，无需重复提问。批准前不启动新写入阶段。

## Retry Boundary

已知无副作用且错误可重试时，先写 `stage.retry-requested` 再重试。副作用不确定、参数/输出路径变化或证据推翻假设时必须重规划，不能复用旧批准。

无法补足关键证据、风险不可接受或新计划被拒绝时保持 `blocked`，输出缺口与可行选项；截止时间不能改变此结论。

## Common Mistakes

- 为赶进度沿原计划继续：这会把已失败假设伪装为有效。
- 原地改旧阶段输出：会破坏重放和审计，应新增版本与路径。
- 把 retry 当 replan：参数、范围或风险变化属于新计划。

精确不变量见 `references/replan-rules.md`。
