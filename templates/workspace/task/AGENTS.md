# {{TASK_ID}} Agent 入口

## 读取顺序

1. 本文件。
2. `doc/需求清单.md` 与 `doc/需求解析.md`。
3. `doc/计划清单.md`、`doc/项目地图.md`、`doc/验收标准.md`、`doc/决策记录.md` 与最新进展。

## 数据边界

- `input/`：不可覆盖的用户原始材料。
- `work/workflow/`：工作流状态、事件和 Skill 激活记录。
- `work/stages/`：阶段级清洗、分析、建模和写作过程。
- `work/shared/`：跨阶段共享的口径、来源、数据和中间资产。
- `output/internal/`：仅内部复核材料。
- `output/candidate/`：等待验证或审批的候选交付物。
- `output/acceptance/`：验收证据与结论。
- `output/final/`：仅保存通过交付门禁的最终版本。
- `try/`：一次性实验和调试产物。

## 执行规则

- 一个任务可跨多个业务能力阶段；新证据触发重规划时保留旧计划和决策记录。
- 不把过程文件直接写入 final，不把派生文件写回 input。
- 任何外部访问、风险操作和最终交付分别经过对应审批与留痕。
