# 任务验收草案 · M1 Harness 基础与 Legacy 移除

## 状态

- 草案状态：待用户确认验收项。
- 涉及模块：稳定契约、Harness Adapter、Data Analysis Profile、Python Worker、多任务工作区、开发入口与 Legacy 移除。
- 验收等级：L3（核心运行入口、路径/数据安全边界和大规模 Legacy 删除）。
- 验证结果：未执行。
- 最终结论：**未执行**。

## 汇总表

| ID | 验收项 | 主要验证 | 预期结果 | 当前结果 |
| --- | --- | --- | --- | --- |
| M1-A | 依赖、版本与离线诊断 | 冻结 lockfile 离线安装、Doctor JSON、密钥泄漏扫描 | 精确报告锁定版本；零网络检查；只报告凭据布尔值 | 未执行 |
| M1-B | 官方双入口 Profile 与 Adapter | 官方 Web/Headless 离线组合、Bridge 扩展点和 Profile 安装边界 | 两个 surface 分别组合；审批、工具、事件、会话、Skill seam 可用；不写越界路径 | 未执行 |
| M1-C | Worker 契约、安全与问卷等价性 | TS/Python round-trip、路径/XLSX/文本边界、问卷统计和 DOCX | 原子单请求/响应；稳定错误；不泄密；迁移基线一致 | 未执行 |
| M1-D | 多任务工作区 | 显式 workspace 脚手架、索引、归档、回滚和重解析点拒绝 | 不默认写 C 盘/仓库；目录、索引和归档确定性一致 | 未执行 |
| M1-E | Legacy 移除与开发入口 | no-legacy、入口脚本前置检查、旧技术栈扫描、备份回读 | 旧产品活动面清零；脚本调用官方 `dsh --profile`；数据库备份可恢复 | 未执行 |
| M1-F | 限域全量回归与 Git 状态 | TypeScript/Python 全量、类型检查、构建、diff/status/提交范围 | 全部门禁绿；无清单外修改、真实 Key、半成品或脏工作区 | 未执行 |

## 详细报告

### M1-A · 依赖、版本与离线诊断

- 验证步骤：
  1. 运行 `corepack pnpm install --frozen-lockfile --offline`。
  2. 运行 `corepack pnpm run doctor --offline --json` 并解析 JSON。
  3. 使用合成 Key 运行 Doctor 集成测试，检查 stdout/stderr。
- 预期结果：安装不改 lockfile；Doctor 显示 Node、Python、Harness surface 精确版本，`networkChecks=0`；合成 Key 原文不出现；当前没有真实 Key 时 `configured=false`。
- 自动命令：`corepack pnpm exec vitest run tests/integration/doctor.spec.ts`。

### M1-B · 官方双入口 Profile 与 Adapter

- 验证步骤：
  1. 用官方 `composeEntries` 分别组合 Web、Headless fixture。
  2. 验证 surface 互斥、bundle 顺序和安全插件依赖。
  3. 验证 `tools/pre-execute`、`tools/result`、`session/event`、fork、approval、Skill catalog 与单调 guard seam。
  4. 对显式临时 `DSH_HOME` 执行 Profile 安装 dry-run，并验证目标存在时拒绝覆盖。
- 预期结果：双入口离线组合均成功且网络调用为 0；上游能力只通过 `HarnessBridge` 暴露；安装器不读取或输出 Key，不越出 `DSH_HOME/profiles`。
- 自动命令：`corepack pnpm exec vitest run packages/harness-adapter packages/profile-data-analysis`。

### M1-C · Worker 契约、安全与问卷等价性

- 验证步骤：
  1. 运行跨语言 schema/round-trip 测试。
  2. 运行路径、Unicode/控制字符、XLSX 预算和 relationship 预检。
  3. 使用固定 fixture 重算问卷统计并生成、重新打开 DOCX。
  4. 验证未知 operation、超时、超输出和缺列错误不含请求中的合成 secret。
- 预期结果：TypeScript 与 Pydantic 接受相同协议；所有产物位于任务根与 run 目录；失败只产生一个稳定响应且无半成品；统计/报告与迁移基线一致。
- 自动命令：`corepack pnpm test:python`、`corepack pnpm exec vitest run tests/contract`。

### M1-D · 多任务工作区

- 验证步骤：
  1. 运行 workspace 包测试。
  2. 在 `try/` 下显式指定临时 workspace 创建中文标题任务，检查 `input/work/output/try`、stage/run 和 final/acceptance 层级。
  3. 重复归档、模拟索引写入失败并测试 reparse/越界路径。
- 预期结果：未提供 `--workspace` 时退出码为 2；任务 ID、索引与归档路径确定性一致；失败回滚且不覆盖已有归档。
- 自动命令：`corepack pnpm exec vitest run packages/workspace`。

### M1-E · Legacy 移除与开发入口

- 验证步骤：
  1. 运行 `tests/migration/no-legacy.spec.ts` 并扫描活动入口中的旧依赖、变量和命令。
  2. 解析 PowerShell AST，运行 `bash -n scripts/dev.sh`。
  3. 在缺少 `DSH_HOME`、Profile 或 Worker Python 时验证闭合失败；检查合成 Key 不出现在输出。
  4. 回读 `D:\0文件夹\备份\Data_analysis_agent-Legacy-SaaS-20260816-1235\app.db` 的大小和 SHA-256，不读取行内容。
- 预期结果：已取消的活动目录与配置不存在；脚本验证 Node、pnpm、Python、Profile 后调用官方 `dsh --profile`；备份为 122,880 字节，SHA-256 为 `70245EF77D302BD33E47CB42610097EA5906049EC1FCBA304DB95988C7F68471`。
- 自动命令：`corepack pnpm exec vitest run tests/migration/no-legacy.spec.ts tests/integration/dev-entrypoints.spec.ts`。

### M1-F · 限域全量回归与 Git 状态

- 验证步骤：
  1. 运行 `corepack pnpm test:offline`、`corepack pnpm test:python`、`corepack pnpm typecheck`、`corepack pnpm build`。
  2. 运行 `git diff --check`、`git status --short` 和分支提交范围审查。
  3. 扫描 `.env`、密钥形态、临时 Profile/Workspace、构建产物和清单外修改。
- 预期结果：全量离线门禁通过；工作区干净；`.env` 被忽略；没有真实凭据、用户数据、未解释 Legacy 或半成品进入 Git。

## 问题与风险

- 本验收不调用真实 DeepSeek API；真实 Web/Headless 模型 E2E 必须在 M4 前由用户本地配置专用测试 API 后单独验收。
- Web/Headless 当前只验收官方离线组合与安装边界；可分发 Profile 包和干净机安装属于 M5。
- Bash 入口在当前 Windows 主机只做语法与静态/限域行为检查，原生 Linux 回归属于 M5 兼容矩阵。
