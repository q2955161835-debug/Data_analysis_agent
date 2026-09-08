---
name: data-quality-provenance
description: Use when dataset source, schema, missingness, duplicates, anomalies, transformations, versions, or hashes must be assessed and preserved.
whenToUse: Use when an approved quality stage needs auditable profiling or a versioned correction plan before analysis.
metadata:
  version: 1.0.0
  source: adapted
  license: MIT
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Data Quality Provenance

## Overview

质量处理的产物不是一张“干净表”，而是原始证据、质量报告、变换规则和派生版本之间的可重放链。

## Data Receipt

为每个输入记录：来源/提供者、获取时间、原文件名、字节数、SHA-256、格式/编码、声明口径和敏感级别。`input` 中原始文件只读保留；不得覆盖、删改或把修正版冒充原始文件。

## Worker Parameters

`quality.profile` 只接收一份 CSV/XLSX input。未知实际列名时，计划批准后用 `parameters: {"inferFields": true}` 只读推断表头与类型，随后读取返回的 quality-report.json；推断不会修改数据，也不能证明与既有 schema 一致。已知字段时使用 `{"fields":[{"name":"实际列名","logical_type":"number","nullable":true}],"rules":[]}`，不能同时指定 inferFields 与 fields。XLSX 可用 `sheet` 指定名称或从 0 开始的索引。不要先猜字段名或使用 Shell 读 Excel。

## Quality Steps

Worker 的 capability 使用 `quality`，outputDir 必须在 `work/stages/` 下（如 `work/stages/<stageId>/runs/<runId>`）；质量报告固定名为 `quality-report.json`，mediaType 为 `application/vnd.da.quality-report+json`。阶段的 capability 不是 Skill 名称。

1. Profile schema、字段类型、单位、主键/候选键、编码和行列数。
2. 检查缺失、重复、范围、分布、格式、跨字段约束、异常值和口径冲突。
3. 把“检测事实”与“处置决定”分开；未知含义进入 open issue。
4. 先输出变换计划，再用 `worker_run` 生成 `work/quality/<version>/` 下的新版本。
5. 报告每条规则的 before/after 计数、受影响行级标识、参数、代码/operation 版本和输出 SHA-256。

异常值先标记并分析影响，不得默认删除异常值。缺失填补、去重、类型修正和口径转换必须有业务或统计依据；多种合理方案时保留敏感性版本。

## Blocking Conditions

来源无法确认、关键字段口径/单位未知、主键冲突不可判定、编码导致不可逆损坏或更正会改变研究对象时，阶段为 `blocked`。给出最小澄清和可继续的只读检查，不能静默清洗。

## Common Mistakes

- 只报告缺失率：还需来源、schema、重复、异常、口径和版本。
- 直接删除重复行：必须先定义业务键和重复类型。
- 用时间戳当版本证据：版本还要绑定输入/输出哈希和变换规则。

完整矩阵见 `references/quality-checks.md`。
