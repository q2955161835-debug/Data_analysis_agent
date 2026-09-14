# RequirementSpec schema

```ts
interface RequirementSpec {
  objective: string
  audience: string
  decisionUse: string
  inputs: Array<{ path?: string; source?: string; status: 'available' | 'to-acquire' }>
  outputs: Array<{ path: string; mediaType: string; purpose: string }>
  constraints: string[]
  exclusions: string[]
  assumptions: Array<{ statement: string; impact: string; confirmed: boolean }>
  risks: Array<'read' | 'network' | 'write' | 'destructive' | 'external_code'>
  acceptance: Array<{ id: string; verification: string; expected: string }>
  openQuestions: string[]
}
```

完整性规则：objective、audience、inputs、outputs、constraints、assumptions、risks 和 acceptance 必须存在；未知值进入 openQuestions，不伪造成已确认事实。输出路径必须位于当前任务，候选交付指向 `output/candidate`。

阶段计划必须能追溯到 RequirementSpec：每个输出至少由一个阶段生成，每项 acceptance 至少由一个验证步骤覆盖，所有联网、写入和外部代码风险在批准摘要中出现。
