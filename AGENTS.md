# Data Analysis Agent 项目入口

## 项目目标与当前架构

本项目是基于 DeepSeek Harness 的本地优先数据分析 Agent。官方 Web/Headless Profile 是交互入口，单一自适应工作流根据综合需求组合采集、质量、统计、计量、企业分析、候选生产、独立验证和最终发布阶段，不把业务线固化为互斥模式。

核心分层：

1. `packages/profile-data-analysis/`：Profile Bundle、系统提示和能力目录。
2. `packages/harness-adapter/`：隔离 DeepSeek Harness 预发布版本差异，只暴露稳定 `HarnessBridge`。
3. `packages/workflow-core/`：计划 DAG、版本历史、事件投影、重规划、恢复与分叉。
4. `packages/policies/`：计划、风险工具和最终交付三道审批门及路径/网络/数据诚信策略。
5. `packages/skills-runtime/` 与 `skills/core/`：13 个内置核心 Skills、来源账本、按需加载和激活审计。
6. `packages/tools/`：`workflow_plan`、`worker_run`、`scraping_run`、`delivery_publish` Harness Tools；计划与交付审批由工具记录，发布事件批次原子写入。
7. `python/da_worker/`：单次调用、受路径和输出预算约束的 Python Worker。
8. `packages/workspace/` 与 `templates/workspace/`：多任务工作区、任务脚手架、索引和归档。

产品设计、总计划和各里程碑计划分别见：

- `doc/设计/2026-08-16-数据分析Agent-DeepSeek-Harness产品设计.md`
- `doc/计划/2026-08-16-DeepSeek-Harness工作流改造总计划.md`
- `doc/计划/2026-08-16-M1-Harness基础与Legacy移除.md`
- `doc/计划/2026-08-16-M2-统一工作流与核心Skills.md`
- `doc/计划/2026-08-16-M3-综合分析能力迁移.md`
- `doc/计划/2026-08-16-M4-M5真实集成验收与打包.md`

## 关键入口与数据流

- Profile 运行入口：`packages/profile-data-analysis/src/index.ts`
- Harness 适配入口：`packages/harness-adapter/src/index.ts`
- 工作流公共入口：`packages/workflow-core/src/index.ts`
- 工作区模板源码：`templates/workspace/`；workspace 构建通过 `scripts/copy-workspace-templates.mjs` 将模板装入包内 `dist/templates/`，安装后的任务创建与分叉不依赖源码目录。
- 工具公共入口：`packages/tools/src/index.ts`
- 计划审批：`packages/tools/src/workflow-plan-tool.ts`；交付生命周期：`packages/tools/src/delivery-lifecycle.ts`。
- Skills runtime 入口：`packages/skills-runtime/src/index.ts`
- Python CLI：`python/da_worker/cli.py`
- Worker 资源：`python/da_worker/security/resources.py`（Windows Job / Linux RLIMIT_AS 与固定子进程边界）；任务内临时/字体缓存：`python/da_worker/security/runtime_files.py`；进程树回收：`packages/tools/src/worker-process.ts`。Windows 门禁：`scripts/security-gates.ps1`，限制及支持边界见 README。
- Python 请求分派：`python/da_worker/runner.py`
- 分类统计：`python/da_worker/capabilities/statistics/` 的 frequency、contingency、logistic；参数与方法边界见核心 `statistical-analysis` Skill。
- 开发启动：`scripts/dev.ps1`、`scripts/dev.sh`
- 环境与兼容诊断：`scripts/doctor.mjs`、`scripts/compat-matrix.mjs`
- Linux 离线入口：`scripts/ci-linux.sh`；Node/Python 和 Harness 通道自动化位于 `.github/workflows/`，不运行真实 API。
- 完整 Headless 实测：`scripts/live-headless-workflow.mjs`；受控拒绝与五阶段交付，具体预算及命令见 README。
- Web 联调使用 Codex 内置浏览器：`scripts/live-web.mjs --browser codex`，驱动协议位于 `scripts/live-web-codex.mjs`，具体命令及验证边界见 README。

主数据流：RequirementSpec → operation/capability 路由 → 版本化 WorkflowPlan → 用户批准 → stage/run → Skill 激活 → 受策略约束的 Harness Tool → Python Worker artifact → 追加式 WorkflowEvent → 独立 validation → 精确 delivery approval → 原子发布 final。

任务目录的数据边界固定为：

- `input/`：只读原始输入。
- `work/`：阶段运行、计划、事件、来源和中间 artifact。
- `output/candidate/`：待验证候选，不能冒充 final。
- `output/acceptance/`：绑定候选 manifest 的验证证据。
- `output/final/`：仅保存验证通过且精确批准的版本。
- `try/`：任务内临时实验。

## 技术栈与依赖

- Node.js `>=22.19.0`，pnpm `10.23.0`，TypeScript `6.x`，Vitest。
- DeepSeek Harness / Cordis 版本以 `pnpm-lock.yaml` 和 `node scripts/doctor.mjs --offline` 为准；兼容声明维护在 `packages/profile-data-analysis/package.json`。
- Python `>=3.11`，Pydantic、pandas、SciPy、statsmodels、openpyxl、python-docx；后续能力依赖只写入 `python/pyproject.toml` 并安装到项目 `.venv`。
- `.env` 是被 Git 忽略的真实配置账本；`.env.example` 只维护占位变量。真实 DeepSeek Key 不进入 Git、聊天、日志、Worker 子进程或测试夹具。

## 常用命令

安装与构建：

```powershell
corepack pnpm install --frozen-lockfile
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".\python[dev]"
corepack pnpm build
```

离线验证：

```powershell
corepack pnpm test:skills
corepack pnpm test:offline
corepack pnpm test:python
corepack pnpm typecheck
corepack pnpm build
corepack pnpm install --frozen-lockfile --offline
node scripts/doctor.mjs --offline
```

创建任务和启动 Profile：

```powershell
corepack pnpm task:new -- --workspace '<显式工作区绝对路径>' --date YYYYMMDD --slug task-name --title '任务名'
$env:DA_HARNESS_PROFILE = 'data-analysis-headless'
.\scripts\dev.ps1 '任务描述'
```

## 测试与验收标准

- `tests/contract/`：跨语言/跨包稳定契约。
- `tests/integration/`：策略、恢复、分叉和工具装配。
- `tests/e2e/`：离线 Replay Provider 与后续真实 Harness E2E；离线测试不得访问公网。
- `packages/*/tests/`：TypeScript 模块测试。
- `python/tests/`：Worker 单元、能力和端到端测试。

验收文件统一位于 `doc/验收/`：模块与跨模块文件长期维护，任务记录在通过后移入 `doc/验收/归档/YYYY-MM-DD/`。正式验收必须以确认后的验收项为准，并由独立子 agent 新运行命令取证；`有条件通过` 默认不能进入下一里程碑。

真实 DeepSeek E2E 是 M4 硬门禁。运行前必须请用户在本机配置专用测试 API；Fake/Replay 或无 API 结果不能作为真实验收证据。

进展记录位于 `doc/进展记录/YYYY-MM-DD.md`，记录阶段内容、文件、验证、错误和回退提交；不要在 `AGENTS.md` 重复计划或验收报告正文。

## Git 与发布状态

- GitHub：[q2955161835-debug/Data_analysis_agent](https://github.com/q2955161835-debug/Data_analysis_agent)
- 仓库状态：公开。
- 默认分支：`main`。
- 开发分支使用 `codex/` 前缀；不创建额外 worktree。
- 推送、PR、合并、发布和真实 API 测试分别授权，不能相互推断。
