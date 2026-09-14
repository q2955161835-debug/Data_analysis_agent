# Replan rules

| 不变量 | 规则 |
| --- | --- |
| 版本 | `plan.revised.planVersion` 必须是当前版本 `+ 1`，同一任务连续递增 |
| 历史 | 已存在阶段不得删除；`completed` 状态、attempts、artifact 和失败证据保持不变 |
| 依赖 | 新修复阶段承接原 inputs；受影响下游的 `dependsOn` 指向修复阶段 |
| 输出 | 新阶段使用未占用路径；历史输出不覆盖、不改名、不声称由新方法产生 |
| 风险 | 新计划 `risks` 不得比原阶段低；network/write/destructive/external_code 继续触发精确审批 |
| 调度 | 同一时间最多一个 write 或 destructive 阶段；只读阶段须无输出冲突才可并行 |
| 重试 | retry 仅用于同参数、同 run 语义、已知无不确定副作用的可重试错误 |

典型插入：质量缺口 → quality repair；来源不足 → acquisition；统计前提失败 → diagnostic/robust method；计量诊断失败 → specification check；最终清单缺失 → validation。新阶段完成后才允许原下游继续。

任何 replan 都要写明触发 eventId、证据 artifact、受影响阶段、保留项、添加项和审批 requestId。若无法构造不降低风险且不覆盖历史的计划，结果为 `blocked`。
