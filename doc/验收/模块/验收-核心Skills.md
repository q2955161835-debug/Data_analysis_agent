# 核心 Skills 模块验收

> 当前状态：L2 验收项草案，等待用户确认后由独立子 agent 执行。

## 汇总表格

| 功能 | 场景 | 等级 | 验证命令或人工检查 | 预期结果 | 当前结果 |
| --- | --- | --- | --- | --- | --- |
| Catalog 完整性 | 13 项目录、frontmatter 与来源账本一致 | L2 | `pnpm test:skills` | 13 项均可发现，名称/版本/来源/许可证/工具/风险/目录哈希一致 | 实现自测通过；正式验收未执行 |
| Harness 加载 | 按需加载与激活审计 | L2 | `pnpm vitest run packages/skills-runtime/tests/loader.spec.ts tests/e2e/offline-adaptive-workflow.spec.ts` | 只加载 catalog 内 Skill；缺工具或风险权限闭合失败；写入激活与工具结果哈希 | 实现自测通过；正式验收未执行 |
| 业务行为 | 基础、证据、分析交付共 13 项约束 | L2 | `pnpm vitest run packages/skills-runtime/tests/core-*-skills.spec.ts` | 每项关键边界均由静态行为测试覆盖，不是空壳说明 | 实现自测通过；正式验收未执行 |
| 双层爬虫 | 治理与执行职责分离 | L2 | `pnpm vitest run packages/skills-runtime/tests/core-evidence-skills.spec.ts packages/tools/tests/scraping-tool.spec.ts` | workspace-scraping 只产 CollectionSpec；web-scraping 只执行获批采集；越权 capability 不启动 Worker | 实现自测通过；正式验收未执行 |

## 详细报告

### 功能：Catalog、来源和加载

#### 场景：内置核心 Skills 可审计且不可静默降级

1. 运行 `pnpm test:skills`。
2. 核对 13 个真实 `skills/core/<name>/SKILL.md`、直接 reference 和 `provenance.json`。
3. 使用离线 Harness bridge 按计划阶段激活所需 Skill，回读 `work/workflow/skill-activations.jsonl`。
4. 删除依赖工具或风险权限构造拒绝场景。

预期：catalog 恰好包含 13 项；资源哈希、内容哈希、版本和来源均被记录；Harness 返回错名、目录缺失、依赖缺失或风险权限不足时明确阻塞。

### 功能：双层爬虫职责

#### 场景：采集规划不能绕过受治理执行工具

1. 检查 `workspace-scraping` 的输出和禁止行为。
2. 检查 `web-scraping` 的 CollectionSpec、robots/条款/登录态和来源证据要求。
3. 通过 `scraping_run` 分别调用 acquisition 和非 acquisition operation。

预期：治理 Skill 不直接抓取；执行 Skill 不自行扩张来源范围；网络及登录态仍需审批；非 acquisition 能力在 Worker 启动前被拒绝。
