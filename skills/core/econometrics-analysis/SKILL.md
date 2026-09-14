---
name: econometrics-analysis
description: Use when panel, difference-in-differences, instrumental-variable, or time-series analysis requires explicit identification assumptions and diagnostics.
whenToUse: Use when an approved econometrics stage has defined units, time, treatment or exposure, outcome, estimand, and comparison strategy.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Econometrics Analysis

## Identification Contract

先定义 estimand、分析单位/时间、处理或暴露、结果、比较组、处理时点、观察窗口和识别来源。预测拟合良好不能替代识别假设。

## Worker Operations

- `econometrics.panel`：固定/随机效应、聚类标准误和面板诊断。
- `econometrics.did`：单期/分批 DID、事件研究和动态效应。
- `econometrics.iv`：第一阶段、2SLS、弱工具与识别诊断。
- `econometrics.timeseries`：平稳性、滞后、动态模型和预测诊断。

WorkerRequest 必须写入 estimand、样本构造、公式、固定效应、标准误/聚类层级、窗口、诊断和稳健规格。报告数值只引用 WorkerResponse artifact。

## Required Reasoning

把以下内容分开呈现：

1. 设计事实与数据构造。
2. 识别假设及其可检验证据/不可检验部分。
3. 主规格估计、标准误、置信区间和完整系数。
4. 诊断、placebo/安慰剂和预先声明的稳健性。
5. 假设失败时可支持的降级结论。

不得只汇报显著规格。更换窗口、控制变量、样本或聚类层级要保留规格账本，不能挑选最有利结果。

## Causal Boundary

平行趋势/无提前反应、排除限制、工具相关性、稳定性或关键无混杂条件没有合理支持时，不得作因果结论。阶段可重规划为诊断/替代设计；无法识别时明确仅为描述或相关。

诊断矩阵见 `references/diagnostics.md`。
