---
name: enterprise-analysis
description: Use when multi-source business data needs governed KPI, cohort, variance, cycle, or management interpretation without hiding definition conflicts.
whenToUse: Use when an approved enterprise stage has source receipts and needs a versioned metric contract before calculation.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Enterprise Analysis

## Metric Governance

指标计算前建立 KPI contract。CRM、财务、运营等口径冲突时，候选定义和各自结果全部保留，列出影响后由业务 owner 确认/批准；Agent 不自行选择“唯一正确口径”。缺失数据不能按零值处理。

## Worker Operations

- `enterprise.kpi`：按已批准 numerator、denominator、grain 和窗口计算指标。
- `enterprise.cohort`：按稳定进入事件和 cohort 规则分析留存/转化。
- `enterprise.variance`：计算期间、预算/实际或结构贡献的差异分解。

WorkerRequest 引用输入哈希、字段映射、实体键、时间/币种转换、退款/冲销、缺失策略和 KPI contract version。结果只从 WorkerResponse artifact 引用。

## Integration and Interpretation

先生成来源到标准字段的映射、匹配率、未匹配清单和行级 lineage。渠道/产品/客户映射冲突不得静默覆盖；保留 source system、source key 和转换 ruleId。

报告依次区分事实、解释、建议：

1. 事实：指标值、覆盖、差异、分解和数据质量。
2. 解释：与业务机制一致的证据及竞争解释，标明不确定性。
3. 建议：目标、预期机制、风险、负责人和可验证指标。

环比、cohort 或结构分解通常是描述证据；没有识别设计时不得把相关变化写成因果原因。管理层要求“写得肯定”不能提高证据等级。

## Blocking Conditions

KPI owner 未确认关键口径、稳定实体键不存在、期间不可比、关键来源缺失或映射率不足时保持 `blocked`；可输出多口径试算和补数清单，不能发布统一 KPI。

字段模板见 `references/kpi-contract.md`。
