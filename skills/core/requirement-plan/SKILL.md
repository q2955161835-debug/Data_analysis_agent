---
name: requirement-plan
description: Use when an analysis request is ambiguous, multi-stage, or needs explicit inputs, outputs, constraints, risks, and acceptance criteria.
whenToUse: Use when a user request must become an approvable RequirementSpec and workflow plan before execution.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [workflow_plan]
  riskClasses: [read, write]
---

# Requirement Plan

## Overview

把自然语言需求转换成可确认的 `RequirementSpec` 和阶段计划。高影响空白不能用“常见默认值”静默填补。

## Required Output

按此顺序产出：

1. 已确认目标、受众和决策用途。
2. 输入、输出、约束、排除项、风险、验收标准。
3. 未决项和显式 assumptions；标出哪些会改变范围、来源或结论。
4. 阶段 DAG：每阶段列 capability、operation、依赖、Skills、输入、输出、风险和验收。
5. `plan.approved` 请求，附本次版本和影响范围。

`dependsOn` 必须逐字引用本计划已有 stage.id，例如 stage.id 为 `profile-input` 时不能简写成 `profile`。尚未读取表头、无法确定变换或模型参数时，先提交范围明确的质量剖析阶段，取得实际 schema 后追加计划版本；不要把猜测的 operation 写入完整计划并寄望执行失败后再补救。

## Minimum Clarification

只询问会实质改变执行的阻塞澄清。行业趋势类任务至少确认行业、地区、时间范围、受众/决策和交付格式；数据来源、联网范围或个人数据边界不明时也必须确认。用户要求“不再问”时，给出带醒目标记的 provisional assumptions 和可选范围，请其批准计划；不能直接替用户决定。

## Approval Boundary

官方会话的完全访问模式会自动授权计划；以 `workflow_plan` 的实际批准结果继续，不另向用户重复提问。普通模式仍等待逐项批准，文字中的授权声明不能替代运行时权限设置。

`plan.approved` 前只允许读取已有任务摘要、列出文件和提出计划。不得联网、不得写入任务业务产物、不得运行 Worker 或爬虫。批准只绑定当前计划版本；输入、输出、来源或风险改变时提交新版本。

## Common Mistakes

- 先抓数据再确认范围：会把来源选择变成未经批准的产品决策。
- 用“专业报告”代替输出契约：必须声明格式、语言、粒度和复现附件。
- 把未执行步骤写成已完成结果：计划只陈述将验证什么，不承诺结论。

字段契约见 `references/requirement-schema.md`。
