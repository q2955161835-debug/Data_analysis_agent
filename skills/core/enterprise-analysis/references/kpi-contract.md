# KPI contract

```ts
interface KpiContract {
  metricId: string
  name: string
  businessQuestion: string
  numerator: string
  denominator: string
  population: string
  grain: string
  timeWindow: string
  timezone: string
  unitOrCurrency: string
  inclusions: string[]
  exclusions: string[]
  refundAndReversalPolicy: string
  missingPolicy: string
  sourceFields: Array<{ source: string; field: string; transform?: string }>
  owner: string
  version: string
  approvedAt?: string
}
```

合同变更产生新 version；历史报表继续绑定旧版，不回写。退款、撤销、跨月归属、币种和税费规则必须显式。denominator 为零、数据缺失和真实零值分别编码。

来源整合同时产出：source receipt、字段映射、实体匹配率、未匹配清单、ruleId、输入/输出 SHA-256。多口径冲突报告每个候选定义、受影响期间/群体和结果差异，交由 owner 决定。
