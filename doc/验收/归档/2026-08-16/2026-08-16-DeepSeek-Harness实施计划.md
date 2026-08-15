# DeepSeek Harness 实施计划验收记录

## 汇总表格

| 项目 | 内容 |
| --- | --- |
| 任务 | DeepSeek Harness 工作流改造总计划与 M1～M5 分计划 |
| 涉及模块 | 产品计划、Harness Adapter、Profile/Bundle、统一工作流、核心 Skills、Python Worker、综合分析、真实集成、打包验收 |
| 验收等级 | L0（复杂文档与格式） |
| 验收方式 | 主 Agent 自审 + 独立子 Agent 只读复核 |
| 验证结果 | 通过 |
| 问题风险 | 初审发现业务层直接假设部分上游服务、格式检查未覆盖未跟踪文件、两处暂存范围过宽；均已修正并复验通过 |
| 最终结论 | **通过** |

## 详细报告

### 1. 验收范围

- `doc/计划/2026-08-16-DeepSeek-Harness工作流改造总计划.md`
- `doc/计划/2026-08-16-M1-Harness基础与Legacy移除.md`
- `doc/计划/2026-08-16-M2-统一工作流与核心Skills.md`
- `doc/计划/2026-08-16-M3-综合分析能力迁移.md`
- `doc/计划/2026-08-16-M4-M5真实集成验收与打包.md`

### 2. 验收项与结果

| 验收项 | 验证步骤 | 预期结果 | 结果 |
| --- | --- | --- | --- |
| 产品范围与里程碑 | 对照已批准产品设计检查 M0～M5、双入口、统一 Agent、Legacy 删除和功能保持 | 范围完整，无旧 Web SaaS 方向回流 | 通过 |
| 稳定契约与目录 | 交叉核对 Workflow、Worker、Artifact、事件、任务目录和 input/work/output/try | 五份计划名称、状态、路径一致 | 通过 |
| Harness 兼容边界 | 检查业务包是否直接依赖上游易变服务 | 仅 Adapter 映射上游；业务层通过 `HarnessBridge`；缺能力显式阻塞 | 通过 |
| 核心 Skills | 统计计划中的 `skills/core/*/SKILL.md` | 13 项齐全，`workspace-scraping` 与 `web-scraping` 职责分离 | 通过 |
| 执行可落地性 | 抽查每个任务的 Files、Interfaces、失败测试、实现、通过命令和提交点 | 可按小步 TDD 执行，无未决占位符 | 通过 |
| 真实 API 门禁 | 检查 M4 preflight、用户通知、无 API 结论和 secret 边界 | 测试前要求用户本地配置专用 API；Fake 不冒充；无 API 阻塞 | 通过 |
| 兼容与发布 | 检查当前/前两版/上游预检、Windows/Linux、可复现打包和正式验收 | 门禁、证据、回退、合并与授权边界完整 | 通过 |
| Git 安全 | 检查暂存与 Legacy 删除步骤 | 使用显式任务路径，不使用 `git add -A`；新文件纳入 cached check | 通过 |
| 文档格式 | 检查 H1、代码围栏、占位符和 Git whitespace | 每文件单一 H1、围栏成对、无 TBD/TODO/FIXME，`git diff --cached --check` 通过 | 通过 |

### 3. 初审问题与修正

1. 初审结论为“有条件通过”：M2 计划曾直接描述 `ctx.workflowEngine`、`ctx.skills`、`ctx.approval` 和 `ctx.tools.guard()`。
2. 修正为项目自有 `HarnessBridge`，由 M1 Adapter 探测并映射 tools、approval、skills、session、guard 和可选 structured workflow；必需能力缺失时返回 `HARNESS_CAPABILITY_MISSING` 并阻塞。
3. 总计划格式检查改为先暂存新文档，再运行 `git diff --cached --check`。
4. M1 两处 `git add -A` 改为先检查清单外改动，再显式暂存任务路径。
5. 独立子 Agent 复验上述三项，最终结论为“通过（L0）”，未发现新问题。

### 4. 验证命令

```powershell
git diff --cached --check
rg -n "T[B]D|TO[D]O|FIX[M]E|待[定]|待填[写]|实施中再[定]" doc/设计 doc/计划
rg -n -g "2026-08-16-*.md" "ctx\.workflowEngine|ctx\.skills|ctx\.approval|ctx\.tools\.guard|git add -A" doc/计划
```

实际结果：cached diff 检查通过；占位符和旧直连/过宽暂存模式均无命中；五份计划各一个 H1，代码围栏成对，13 个核心 Skills 全部覆盖。

### 5. 结论与边界

本次只完成产品与实施计划文档改造，没有删除 Legacy 代码、安装新依赖或执行 DeepSeek API 测试。M1 实施可以按计划启动；M4 真实测试仍必须等待用户在本地配置专用 DeepSeek 测试 API。

最终结论：**通过**。
