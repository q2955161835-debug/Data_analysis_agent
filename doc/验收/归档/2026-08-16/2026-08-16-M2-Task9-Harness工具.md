# M2 Task 9 Harness 工具任务验收

> 用户已于 2026-08-16 确认验收项；独立子 agent 已完成 L2 局部正式验收。

## 汇总表格

| 涉及模块 | 验收等级 | 验证范围 | 当前结果 | 报告位置 |
| --- | --- | --- | --- | --- |
| `packages/tools` | L2 | Worker、采集、交付、注册/卸载 | 通过：15/15 | 详细报告 1～3 |
| `packages/profile-data-analysis`、`packages/policies`、`packages/skills-runtime`、`packages/workflow-core` | L2 | 多任务动态策略与 Profile 装配 | 通过：11/11 | 详细报告 4 |
| 受影响回归 | L2 | TypeScript/Python、构建、类型、锁文件、Doctor | 通过 | 详细报告 5 |

## 详细报告

### 1. Worker 与采集边界

- 步骤：运行 Worker 和 scraping 专项；覆盖 schema、任务根、真实路径、超时、取消、stdout、非零退出、非法响应、凭据环境隔离和 acquisition 限定。
- 命令：`pnpm vitest run packages/tools/tests/worker-tool.spec.ts packages/tools/tests/scraping-tool.spec.ts`
- 预期：所有分支符合共享契约，越权/逃逸闭合失败，子进程无残留且不继承 Provider Key。

### 2. 最终交付门禁

- 步骤：运行 delivery 专项并回读 candidate、final、manifest 和 artifact index。
- 命令：`pnpm vitest run packages/tools/tests/delivery-tool.spec.ts`
- 预期：validation 与精确 delivery approval 缺一不可；篡改、取消和覆盖均被拒绝；成功发布保持候选并生成三条产物记录。

### 3. Harness 工具注册

- 步骤：通过 HarnessBridge 注册/卸载三工具并检查 typed schema。
- 命令：`pnpm vitest run packages/tools/tests/registration.spec.ts`
- 预期：目录严格为 `worker_run`、`scraping_run`、`delivery_publish`，卸载无残留。

### 4. Profile 综合装配

- 步骤：运行 Profile runtime、Web、Headless 离线测试；回读 guard、policy、Skills 审计、workflow state loader、工具目录与卸载状态。
- 命令：`pnpm vitest run packages/profile-data-analysis`
- 预期：guard 在工具前生效；无显式工作区或工作流状态时闭合失败；双入口共用同一装配且不发网络请求。

### 5. 受影响回归

- 步骤：执行全量离线测试、Python 基线、类型检查、构建、冻结 lockfile 和离线 Doctor。
- 命令：`pnpm test:offline`、`pnpm test:python`、`pnpm typecheck`、`pnpm build`、`pnpm install --frozen-lockfile --offline`、`node scripts/doctor.mjs --offline`
- 预期：全部通过；Doctor 显示 13 项核心 Skills 且 DeepSeek 未配置；没有真实 API 调用。

## 问题与风险

- Task 10 和 M2 整体验收分别记录，不用本任务的局部结果替代。
- 未调用真实 DeepSeek API；该门禁属于 M4。

## 最终结论

通过。
