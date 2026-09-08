# Data Analysis Agent

基于 DeepSeek Harness 的本地优先数据分析 Agent。产品以官方 Web/Headless Profile 为交互入口，以单一自适应 Agent 编排跨阶段任务，并通过受约束的 Python Worker 执行分析与交付。

当前 M1、M2、M3 已完成并通过独立验收：DSH 插件装配、统一工作流、13 个内置核心 Skills，以及采集、质量、统计、计量、企业分析、多格式候选、独立验证与最终发布均已通过离线门禁。M4 真实 DeepSeek 模型和 M5 可分发包尚未完成，不能用离线 Fake/Replay 结果替代。

核心工作方式是一条 DSH 插件化 Agent 工作流：Agent 与 13 个内置 Skills 负责理解综合需求、选择方法和按证据切换阶段；四项 Harness Tools 负责计划审批、确定性计算、受控采集和审批后的发布，Python Worker 执行分析与文件生成。采集、质量、统计、计量、企业与交付可在同一任务中按依赖自由组合。

新任务先用 `workflow_plan` 提交版本化计划，经用户批准后执行。修订提案保留在历史中，拒绝或取消后继续阻止业务执行；旧版本的审批不会授权新版本。`delivery_publish` 展示候选文件和摘要请求单独批准，随后复核验证证据并发布；取消或失败时收口阶段状态，发布事件整批写入，文件与全局索引受同一任务发布锁保护。离线完整链路验收见 [M4 工作流审批接通](doc/验收/归档/2026-09-08/验收-M4工作流审批接通-2026-09-08.md)。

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

复制环境变量假账本只用于维护变量名与本地配置。`.env` 已被 Git 忽略；Live Doctor 会在本机读取它，但只报告配置状态、模型和延迟，不回显 Key。

```powershell
Copy-Item .env.example .env
```

真实验收请使用专用、可撤销的 DeepSeek 测试 Key，只写入本机 `.env` 的空占位项或 Harness Web 的 Credential Service。不要把 Key 复制到聊天、README、测试夹具、日志或任务输入。可选兼容端点同样只在本机 `.env` 配置；留空时使用官方 Provider 默认地址。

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

Worker 输入声明 SHA-256 时，质量、统计、计量、企业分析及报告来源均在解析前核验同一份有界字节内容；不匹配时拒绝生成结果。来源账本和报告数值引用绑定实际读取的字节，输入后来改变不会被记作已用于计算的版本。

Worker 的 `limits.maxMemoryBytes` 可选，默认 2 GiB，范围 64 MiB–8 GiB。Windows CLI 使用 Job Object 限制本次作业的总提交内存，退出时结束继承到该作业的后代；Linux 使用每进程 `RLIMIT_AS` 虚拟地址空间上限。Node 对 timeout、cancel 和输出超限回收本次进程树，清理失败返回错误。数值库线程数固定为 1。

Linux 离线门禁：先执行 `corepack pnpm install --frozen-lockfile`、`python3 -m venv .venv`、`.venv/bin/python -m pip install -e './python[dev]'`，再运行 `bash scripts/ci-linux.sh`。入口覆盖构建、类型、全部离线 TS/Python（含综合 fixture）、Doctor 和秘密扫描。任务根路径在 Linux 保留大小写，在 Windows 按本机大小写等价比较。

该入口采用 pytest 的 `--capture=sys` 内存输出捕获，以兼容无法截断匿名临时文件的 WSL Windows 挂载盘；测试和断言不因此跳过，Worker 子进程输出仍由各测试显式回读。

专用 Worker CLI 的临时文件及字体缓存位于当前任务 `try/worker-runtime-*/`，正常结束会清理。外部字体探测命令仍被禁止，绘图库可回退到已安装或自带字体；强制终止可能留下该次任务内的临时目录，不能将其作为交付物。

Linux 中文图表需要可发现的中文字体（如 Noto Sans CJK SC 或思源黑体）。当前裸 Ubuntu 环境缺少该字体，图表文件生成已验证，中文字形完整性尚未验收；随候选包的字体准备留待打包阶段处理。

`.github/workflows/ci.yml` 配置 Node 22/24 × Python 3.11/3.12；依赖缓存按 lockfile 或 pyproject 哈希隔离，只缓存依赖。`harness-compat.yml` 独立检查三个阻塞 registry 通道和一个非阻塞上游预检，只上传通过秘密扫描的兼容报告。两套自动化均不配置真实模型密钥、不运行真实 API 或发布；本地实测与 GitHub 远程运行结果分别记录。

Linux 的官方 Credential Service 要求凭据文件仅所属用户可读写（0600）；`DSH_HOME` 应位于支持 POSIX 权限的文件系统。不能保持该权限的 Windows 挂载目录会被官方服务拒绝。

资源限制只保护已注册分析操作。任意 shell/code/custom tool 被不可覆盖的策略拒绝；Worker 自身仅允许可选 Playwright 安装包内的 Node 驱动作为子进程，其他启动器（包括可能经 Windows Store 激活代理脱离 Job 的 Python/venv 启动器）在创建前拒绝。这不构成可执行不受信任代码的系统沙箱。Windows 正式门禁：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/security-gates.ps1`。

## 当前能力

| 阶段 | 当前 operation | 说明 |
| --- | --- | --- |
| 采集 | `acquisition.http_table`、`acquisition.crawl` | API/CSV/JSON/HTML、重试、checkpoint、来源快照；动态页面需要可选 browser 依赖 |
| 质量 | `quality.profile`、`quality.clean` | 保守 schema、质量画像、显式清洗规则和 provenance；不覆盖原始输入 |
| 统计 | `statistics.survey.analyze`、描述、分类频数、列联检验、组间、相关、线性/二元 Logistic、因子诊断 | 显式分母、正类及参考组；保留原始结果、效应量、区间与可估性诊断 |
| 计量 | `econometrics.panel`、`did`、`iv`、`timeseries` | 输出识别假设、估计、诊断、警告与复现参数 |
| 企业 | `enterprise.kpi`、`cohort`、`variance` | 显式指标口径、分群/漏斗和差异贡献 |
| 交付 | `delivery.package`、`validation.verify`、`delivery.publish` | 生成 DOCX/XLSX/PDF/PNG 候选；独立验证和精确批准后版本化发布 |

M2 的 capability 级编译入口仍用于兼容旧计划；M3 的真实综合路径使用 operation 目录和 `capability/operation` stage identity。网络采集必须经过风险审批；未安装动态浏览器依赖时返回明确 blocked，不降级伪造结果。

## Python Worker

Worker 每次只读取一个 `WorkerRequest` JSON，并原子写入一个 `WorkerResponse` JSON。路径必须位于任务根目录内；XLSX 在完整解析前执行 ZIP、关系、维度与单元格预算检查。Worker operation 以惰性注册方式加载，避免仅查看目录就导入整套科学计算和文档依赖。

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
corepack pnpm assert:no-secret-leak
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\acceptance-offline.ps1
```

这些命令不调用真实模型。真实 DeepSeek E2E 属于 M4 硬门禁：执行前必须由用户在本地配置专用测试 API；未配置时不得以假模型或无 API 结果冒充真实验收。

配置完成后先执行最小真实连接门禁；该命令只进行一次、最多 8 token 的官方 DeepSeek Provider 请求，成功仅报告 `configured`、实际模型标识和延迟，缺凭据/连接失败分别返回稳定的非零退出码：

```powershell
corepack pnpm run doctor --require-live-deepseek
```

受控 Headless E2E 用于 M4 完整工具链验收，必须显式 opt-in。`scripts/live-headless-workflow.mjs` 将本地 tarball 安装到独立的官方 Headless Profile，保持官方 one-shot driver，运行质量、统计、候选 DOCX、独立验证、最终发布五阶段。测试策略只允许预定参数和实际产物哈希，故意拒绝第一次风险操作，再核验新请求 ID 的批准。预算为最多 12 次模型调用、每次 2048 token、总计 12 分钟。不会读取凭据文件或向子进程继承 API Key；结束后清理自有会话和 Profile，通过时还清理合成任务，仅保留安全摘要和独立复算结果。

```powershell
$env:DSH_HOME = 'D:\29551\deepseek-harness'
$env:DA_RUN_LIVE_HEADLESS = '1'
corepack pnpm test:live:headless
```

普通离线测试不会收集 `tests/live/`，未设置 `DA_RUN_LIVE_HEADLESS=1` 的上述命令安全失败，不能作为真实验收绿灯。

旧的两 Worker 小冒烟保留为 `corepack pnpm test:live:headless:smoke`，可用 `--max-model-calls`、`--max-tokens` 与 `--timeout-ms` 下调其 4 次/1024 token/3 分钟上限。它只证明两次 Worker 的受控调用，不代表五阶段完整交付；完整入口共享构建、安装与任务 deadline，并核验官方流式事件、逐项审批关联、源数据不变、候选/final 哈希和独立 DOCX 数值复算。

费用预估按 [DeepSeek 官方价目表](https://api-docs.deepseek.com/quick_start/pricing/) 的 2026-09-08 快照：Flash 峰时每百万未缓存输入 $0.44、输出 $1.32。按每次输入保守取 1,048,576 tokens、输出 2048 tokens、最多 12 次，预算对应的保守成本估算约 $5.57；本夹具实际上下文远小于该上界。此为价格快照估算，非实时账单或供应商价格承诺；实际计数和耗时以安全报告为准。

官方 Web 真实验收同样必须从当前终端显式设置 `DSH_HOME` 与 `DA_RUN_LIVE_WEB=1`，并传入 `--archived-project` 和 Doctor 回读的 `--model deepseek-v4-flash`。runner 仅安装本任务 identity 的临时 Profile，使用官方 base/Web/Data Analysis bundle、local tarball，以及 Codex 内置浏览器或受限 Playwright；真实归档须先经文本、Office XML 与相对路径的凭据/PII 预检，只复制 `input/`、聊天和 `request` 文本，`task.json`/`metadata.json` 一律拒绝，既有 `work/`/`output/` 不进入 blind scope。`--surface-smoke` 是单独的零模型 loopback/UI 诊断，绝不构成真实工作流验收；缺少五阶段工具事件、Skills、candidate/validation、审批/final、刷新或源哈希证据时，以 `LIVE_WEB_WORKFLOW_EVIDENCE_BLOCKED` 非零退出。runner 的通过结论只证明链路，真实归档的需求覆盖、方法和内容仍需独立盲评。

使用 Codex 内置浏览器验证时，在上述 Web 命令后添加 `--browser codex`。runner 输出本次 loopback 地址与 `browser-connection.json` 位置后等待实际 UI 操作；回执绑定本次 runId。内置浏览器模式默认总时限 30 分钟，模型调用与单步 token 上限仍为 16/2048。工作区选择、发送、逐项审批和刷新由内置浏览器执行，runner 另行核对官方 session 和交付物，单有回执不能通过真实验收。`--surface-smoke --browser codex --model deepseek-v4-flash` 仅验证零模型页面。

隔离 Web Profile 的全部 Harness 传递依赖从项目 `pnpm-lock.yaml` 锁定；安装优先使用缓存，缺失时从 npm 公共 registry 获取所需包。凭据不进入包管理子进程；pnpm 共享缓存位置以 `corepack pnpm store path` 回读为准。内置 `read/glob/grep` 只允许显式指向任务 `input/doc/work/output` 内的绝对路径，读取输入不依赖尚未创建的工作流计划，Shell 和写操作继续受原门禁约束。盲副本的原始聊天与请求材料放入只读 `input/context`，避免需求文件落在可读范围外；若该路径已被原始输入占用则明确拒绝覆盖。

Web 收尾先等待自有运行进程退出，再分别清理本轮 session、任务数据和 Profile。安全报告记录每项清理结果；任何失败都不能记为运行通过，也不会输出私有归档路径。Codex 回执兼容 UTF-8 BOM，仍须匹配本次 runId。

归档隐私预检也识别文本、路径、Office 单元格与关系属性中的 IPv4/IPv6，包括 XML 实体编码；命中时只返回稳定错误码。该检查不能代替完整隐私审查，带直接标识的原始归档仍不得直接用于模型盲评。

小型全流程夹具位于 `tests/fixtures/live/web-workflow-smoke`，只有合成 CSV 与需求文本。已授权真实测试后，可先用它验证真实模型的五阶段交付链，再进行真实归档盲评：

```powershell
$env:DSH_HOME = 'D:\29551\deepseek-harness'
$env:DA_RUN_LIVE_WEB = '1'
$fixture = (Resolve-Path 'tests/fixtures/live/web-workflow-smoke').Path
node scripts/live-web.mjs --archived-project $fixture --model deepseek-v4-flash --browser codex
```

原生 `skill` 仅允许读取 Profile 的内置核心 Skill，`ask_user_question` 只返回当前会话的用户回答；回答不能代替计划或交付审批。Worker 的输入/输出路径相对 taskRoot（例如 `input/data.csv`），必须声明实际 mediaType；原生读取工具使用绝对路径。未知 XLSX 列可用 `quality.profile` 的 `inferFields` 推断，结果会标记没有声明的 schema 基线。描述统计产物使用 table section 生成报告，并以 JSON pointer 保留数值来源；空 narrative 被拒绝。

Task5 的恢复门禁也必须从当前终端显式设置 `DSH_HOME` 与 `DA_RUN_LIVE_RECOVERY=1`：

```powershell
$env:DSH_HOME = 'D:\29551\deepseek-harness'
$env:DA_RUN_LIVE_RECOVERY = '1'
corepack pnpm test:live:recovery
```

该命令使用隔离测试 Profile 调用官方 AgentRegistry：在审批等待中结束自有进程，恢复同一持久化会话，拒绝一次新请求，再批准后续计划；第一次真实 Worker 子进程被超时终止，Agent 重新提议计划并使用新运行编号，最后从质量阶段分叉。单轮总计最多 12 次模型调用、每次 2048 tokens、总时长 12 分钟。测试专用驱动和延迟夹具不进入生产 Profile。成功默认清理自有 Profile、会话和数据，安全摘要保存于 `try/live-artifacts/recovery-*/report.json`；失败非零退出并保留合成诊断。该阶段已通过局部独立验收，不代表完整 M4 或真实归档业务验收完成。

失败、阻塞或取消的阶段可通过 `workflow_plan` 提出重试：提交 `planVersion + 1` 的计划并显式列出 `retryStageIds`，等待新版计划批准，再使用新的 `runId` 和独立运行输出目录。旧运行、计划和产物保留。`forkWorkflow` 的 `boundaryEventId` 对应工作流事件，`sessionBoundaryEventId` 对应 Harness 会话事件编号或序号；两者必须分别提供，子任务仅继承该工作流边界以前的计划，不继承审批和父任务输出。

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
