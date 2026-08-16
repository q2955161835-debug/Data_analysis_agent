# Data Analysis Agent

基于 DeepSeek Harness 的本地优先数据分析 Agent。产品以官方 Web/Headless Profile 为交互入口，以单一自适应 Agent 编排跨阶段任务，并通过受约束的 Python Worker 执行分析与交付。

当前 M1、M2 已完成并通过独立验收：包括 Harness 适配层、双入口 Profile、多任务工作区、稳定契约、数据诚信策略、统一阶段 DAG、三道人工门禁、13 个内置核心 Skills、工具注册、恢复与会话分叉，以及问卷统计与 DOCX 报告的 Worker 迁移。其余综合分析能力将在 M3 实现；README 不把计划中能力描述为当前可用。

## 环境要求

- Windows 10/11 为首要支持平台；Bash 入口用于 Linux 兼容验证。
- Node.js `>=22.19.0`，Corepack 和仓库锁定的 pnpm `10.23.0`。
- Python `>=3.11`。
- DeepSeek Harness 实际版本以 `pnpm-lock.yaml` 和 Doctor 输出为准；当前锁定 `0.1.0-rc.6`，Adapter 同时声明 0.0 与 0.1 预发布线的兼容范围。

## 安装开发依赖

```powershell
corepack pnpm install --frozen-lockfile
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".\python[dev]"
corepack pnpm build
```

复制环境变量假账本只用于维护变量名与本地配置。`.env` 已被 Git 忽略；开发脚本不会解析或回显其中的 Key。

```powershell
Copy-Item .env.example .env
```

`DSH_HOME` 是 Harness 官方运行目录。必须在当前终端显式设置为非系统盘路径，防止工具默认写入 C 盘：

```powershell
$env:DSH_HOME = 'D:\29551\deepseek-harness'
$env:DA_WORKSPACE_ROOT = 'D:\29551\数据分析工作区'
$env:DA_PROJECT_ROOT = (Resolve-Path '.').Path
```

## 安装和启动 Profile

Web 与 Headless 是互斥的 Profile surface，建议分别安装为两个名称。安装器要求显式 bundle 来源，支持发布版本或本地 `.tgz`；M5 完成前不承诺存在可分发包。

```powershell
node .\scripts\profile-install.mjs --dry-run --surface web --profile data-analysis-web --bundle-source '<发布版本或本地 tgz>'
node .\scripts\profile-install.mjs --surface web --profile data-analysis-web --bundle-source '<发布版本或本地 tgz>'
corepack pnpm --dir "$env:DSH_HOME\profiles\data-analysis-web" install
$env:DA_HARNESS_PROFILE = 'data-analysis-web'
.\scripts\dev.ps1
```

Headless Profile 使用相同流程，将 surface 和 Profile 名改为 `headless`、`data-analysis-headless`，然后传入一次性任务：

```powershell
$env:DA_HARNESS_PROFILE = 'data-analysis-headless'
.\scripts\dev.ps1 "检查任务工作区并生成分析计划"
```

Bash 入口接受同样的进程环境，也可用 `--profile <name>` 临时覆盖：

```bash
DSH_HOME=/mnt/d/deepseek-harness ./scripts/dev.sh --profile data-analysis-headless "检查任务工作区并生成分析计划"
```

## 多任务工作区

Profile 和新任务命令都必须显式指定同一个工作区，命令不会默默写入仓库或用户主目录。开发期 `DA_PROJECT_ROOT` 用于定位签入仓库的内置 Skills 与 Python Worker；正式包完成后由包内资源替代：

```powershell
corepack pnpm task:new -- --workspace 'D:\29551\数据分析工作区' --date 20260816 --slug survey-smoke --title '问卷分析冒烟'
```

每个任务使用 `input/`、`work/`、`output/`、`try/` 分层，并在 `work/stages/` 中保留阶段运行证据；最终交付与验收分别进入 `output/final/` 和 `output/acceptance/`。

## Python Worker

Worker 每次只读取一个 `WorkerRequest` JSON，并原子写入一个 `WorkerResponse` JSON。路径必须位于任务根目录内；XLSX 在完整解析前执行 ZIP、关系、维度与单元格预算检查。M1 已注册 `statistics / survey.analyze`，输出带 SHA-256 的分析 JSON 和 DOCX 报告。

```powershell
.\.venv\Scripts\python.exe -m da_worker.cli run --request '<request.json>' --response '<response.json>'
```

## 离线验证

```powershell
corepack pnpm test:offline
corepack pnpm test:python
corepack pnpm typecheck
corepack pnpm build
corepack pnpm run doctor --offline
```

这些命令不调用真实模型。真实 DeepSeek E2E 属于 M4 硬门禁：执行前必须由用户在本地配置专用测试 API；未配置时不得以假模型或无 API 结果冒充真实验收。

## 目录结构

```text
packages/contracts/              TypeScript 稳定契约与 JSON Schema
packages/harness-adapter/        HarnessBridge 与上游版本隔离
packages/profile-data-analysis/  Data Analysis Profile Bundle
packages/workspace/              多任务脚手架、索引与归档
packages/policies/               数据诚信等纯策略
python/da_worker/                受约束的 Python Worker
templates/workspace/             工作区与任务模板
scripts/                         安装、启动、Doctor 和任务命令
tests/                           跨包契约、迁移和集成测试
doc/                             设计、计划、验收与进展记录
```
