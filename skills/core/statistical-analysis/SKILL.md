---
name: statistical-analysis
description: Use when descriptive, survey, group-comparison, correlation, regression, or factor analysis needs auditable method selection and complete uncertainty reporting.
whenToUse: Use when an approved statistics stage has quality-checked inputs and defined outcomes, predictors, groups, and acceptance criteria.
metadata:
  version: 1.0.0
  source: adapted
  license: MIT
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Statistical Analysis

## Analysis Contract

执行前确认研究问题、设计、分析单位、变量角色/尺度、分组独立性、缺失规则、主要/次要结局和多重比较方案。输入必须引用质量报告及 SHA-256。

## Worker Operations

- `statistics.survey.analyze`：问卷信度、描述、组间、相关、回归与报告链。
- `statistics.descriptive`：样本量、缺失和分布摘要。
- `statistics.group_compare`：独立/配对组比较与效应量。
- `statistics.correlation`：Pearson/Spearman 等相关与区间。
- `statistics.regression`：回归估计、诊断和影响点。
- `statistics.factor_diagnostics`：KMO、Bartlett、维度与载荷诊断。

方法和参数写入 WorkerRequest；只使用 WorkerResponse artifact 中的数值，不在对话中手算或补造。

## Method and Reporting

先做前提/假设检查，再按设计选择参数、非参数或稳健方法。前提失败不等于自动换方法：说明失败指标、替代 estimand 和解释差异。多指标分析执行预定校正或明确探索性状态。

每个结果完整报告有效 n、描述统计、检验/模型、统计量、自由度（适用时）、精确 p、效应量、置信区间、诊断、校正和敏感性分析。不得隐藏不显著结果、定向调整 p 值或保证预期结论。

观察性相关/回归不得宣称因果；只有设计和识别假设支持时，才按相应因果/计量 Skill 解释。

## Blocking Conditions

分析单位、结局/分组定义、关键口径、独立性或样本匹配不明时 `blocked`。样本不足则报告可估范围/功效和不确定性，不用伪造数据补齐。

选择矩阵见 `references/method-selection.md`。
