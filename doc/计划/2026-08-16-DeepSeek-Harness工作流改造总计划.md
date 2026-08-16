# DeepSeek Harness 工作流改造总计划 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将现有 Next.js + FastAPI SaaS 原型迁移为基于官方 DeepSeek Harness 的本地优先 Data Analysis Profile Bundle，同时保留数据采集、数据质量、问卷统计、计量分析、企业分析和综合交付能力。

**Architecture:** 官方 `dsh web` 与 Headless 是唯一交互入口；项目在上游之外提供 Profile/Bundle、Harness Adapter、自适应阶段 DAG、策略门禁、内置 Skills 和按需启动的 Python Worker。任务目录与 Harness 会话事件共同构成事实账本，所有工具结果以版本化 JSON 契约和工作区文件交换。

**Tech Stack:** DeepSeek Harness / Cordis、TypeScript、pnpm、Vitest、Python 3.11+、Pydantic v2、pytest、pandas、SciPy、statsmodels、openpyxl、python-docx、Playwright（只用于官方 Web 验收）。

## Global Constraints

- 当前依据是 `doc/设计/2026-08-16-数据分析Agent-DeepSeek-Harness产品设计.md`；出现冲突时先更新设计并取得用户确认，不在实现中暗改产品边界。
- 跟随 DeepSeek Harness 最新正式版本，同时验证“当前解析版本、前两个正式版本、上游预检”四个通道；业务包不得直接依赖未封装的上游内部 API。
- 不修改上游 DeepSeek Harness 核心；所有扩展通过 Profile、Bundle、Plugin、Tool、Skill、Event 和 Provider 接口实现。
- 先建立离线等价性测试和迁移清单，再删除 `apps/web/`、FastAPI/SaaS 模块和旧部署入口。
- `.env` 是本地真实凭据账本且必须忽略；`.env.example` 只保留空值或非敏感示例。任何日志、快照、文档和测试夹具不得包含真实 Key。
- Fake Provider 只用于确定性单元与契约测试。开始 M4 的真实模型、流式工具调用和端到端验收前，必须暂停并请用户在本地配置专用 DeepSeek 测试 API；没有 API 时对应结论只能是“阻塞”或“未执行”。
- Windows 11 是正式支持平台；Linux 执行自动化兼容测试；macOS 只保留结构兼容，不在首版作正式验收承诺。
- 每个代码任务遵循测试先行、小提交、局部验收；完整交付由独立子 agent 执行正式验收。不得使用 Fake Provider 的结果代替真实验收。
- 实施期间不新建 Git worktree；复用任务分支。阶段验收通过后才允许合并 `main`，并在合并后删除任务分支。
- 发现未经许可证确认的外部 Skill 或爬虫代码时，只记录来源并重写项目自有实现，不直接复制。

---

## 1. 目标仓库结构

```text
packages/
├─ contracts/                 # 跨 TS/Python 的工作流、Worker、事件 JSON 契约
├─ harness-adapter/           # 隔离 Harness 版本差异
├─ profile-data-analysis/     # Profile/Bundle、官方 Web/Headless 装配入口
├─ workflow-core/             # 阶段 DAG、路由、重规划、运行账本
├─ policies/                  # 三道门禁、路径/网络/诚信策略
├─ tools/                     # Worker、采集、交付等 Harness Tools
└─ skills-runtime/            # 内置 Skill 清单、加载、来源与哈希
skills/core/<skill>/          # 项目自维护的核心 Skills
python/
├─ da_worker/                 # 无常驻 HTTP 服务的 Python Worker
└─ tests/                     # Python 单元、契约、迁移等价性测试
templates/workspace/          # 多任务工作区模板
scripts/                      # doctor、兼容矩阵、初始化、验收入口
tests/                        # TS 契约、集成、E2E 与固定夹具
doc/                          # 设计、计划、验收、进展和归档
```

Legacy 删除边界：`apps/web/`、`server/app/routers/`、`server/app/models/`、账号/鉴权/订阅/配额/Studio、常驻 FastAPI 入口、旧 Compose/Web 镜像和旧双服务启动脚本。统计、XLSX 安全预检、XML 清洗、报告、路径安全和分析诚信规则必须在删除前迁入新模块并通过等价性测试。

## 2. 稳定跨阶段契约

所有计划文档与实现统一使用以下名称和取值；变更必须先修改 `packages/contracts/src/` 与 `python/da_worker/contracts.py` 的契约测试。

```ts
export type StageStatus =
  | 'pending' | 'awaiting_approval' | 'running' | 'completed'
  | 'blocked' | 'failed' | 'cancelled'

export type RiskClass =
  | 'read' | 'write' | 'network' | 'destructive' | 'external_code'

export interface ArtifactRef {
  path: string
  sha256?: string
  mediaType?: string
}

export interface AcceptanceCheck {
  id: string
  description: string
  command?: string
}

export interface StageSpec {
  id: string
  capability: string
  operation: string
  dependsOn: string[]
  skills: string[]
  inputs: ArtifactRef[]
  outputs: Array<{ path: string; mediaType: string }>
  risks: RiskClass[]
  acceptance: AcceptanceCheck[]
}

export interface WorkflowPlan {
  schemaVersion: '1.0'
  taskId: string
  planVersion: number
  stages: StageSpec[]
}

export interface WorkerRequest {
  schemaVersion: '1.0'
  taskRoot: string
  stageId: string
  runId: string
  capability: string
  operation: string
  inputs: ArtifactRef[]
  parameters: Record<string, unknown>
  outputDir: string
  limits: { timeoutSeconds: number; maxOutputBytes: number }
}

export interface WorkerIssue {
  code: string
  message: string
  retryable: boolean
  details?: Record<string, unknown>
}

export interface ArtifactRecord extends ArtifactRef {
  sha256: string
  bytes: number
  createdAt: string
}

export interface WorkerResponse {
  schemaVersion: '1.0'
  status: 'ok' | 'blocked' | 'error'
  artifacts: ArtifactRecord[]
  warnings: WorkerIssue[]
  error?: WorkerIssue
  metrics: { elapsedMs: number; rowsRead?: number; rowsWritten?: number }
}
```

Python 侧 Pydantic 模型输出 `model_dump(mode="json", exclude_none=True)` 后必须通过同一 JSON Schema；路径全部相对 `taskRoot`，不得用未验证的绝对输出路径。

## 3. 里程碑依赖与交付门禁

| 里程碑 | 主要交付 | 进入条件 | 退出条件 |
|---|---|---|---|
| M0 | 产品设计与本实施计划 | 用户确认产品决策 | 文档 L0 独立验收通过 |
| M1 | Harness 基础、Adapter、Worker 骨架、工作区与 Legacy 移除 | M0 通过 | 离线等价性、Profile 启动、删除守卫通过 |
| M2 | 自适应工作流、三道门禁、核心 Skills、恢复与分叉 | M1 通过 | 离线跨阶段工作流和策略测试通过 |
| M3 | 综合分析能力迁移与跨业务线交付 | M2 通过 | 代表性综合夹具全链路离线通过 |
| M4 | 真实 DeepSeek 集成、官方 Web/Headless E2E | 用户本地配置专用测试 API | 真实流式、工具、恢复流程通过 |
| M5 | Windows/Linux 验收、兼容矩阵、Bundle 打包 | M4 通过 | 独立正式验收通过，可复现包生成 |

执行顺序固定为 `M0 → M1 → M2 → M3 → M4 → M5`。M1～M3 可在同一里程碑内部按无依赖任务并行，但 Legacy 删除、真实 API 验收和正式打包不得越过各自门禁。

## 4. 分计划索引

- `doc/计划/2026-08-16-M1-Harness基础与Legacy移除.md`：新工程骨架、契约、Adapter、Profile、Python Worker 抽取、工作区模板和 Legacy 删除。
- `doc/计划/2026-08-16-M2-统一工作流与核心Skills.md`：阶段 DAG、Capability Registry、事件账本、三道门禁、13 个核心 Skills、工具与恢复。
- `doc/计划/2026-08-16-M3-综合分析能力迁移.md`：采集、质量、统计、计量、企业分析和多格式交付。
- `doc/计划/2026-08-16-M4-M5真实集成验收与打包.md`：真实 DeepSeek API 门禁、官方 Web/Headless E2E、多版本兼容、正式验收和可复现打包。

## 5. 总体执行清单

### Task 1: 固化 M0 文档基线

**Files:**
- Verify: `doc/设计/2026-08-16-数据分析Agent-DeepSeek-Harness产品设计.md`
- Verify: `doc/计划/2026-08-16-DeepSeek-Harness工作流改造总计划.md`
- Verify: `doc/计划/2026-08-16-M1-Harness基础与Legacy移除.md`
- Verify: `doc/计划/2026-08-16-M2-统一工作流与核心Skills.md`
- Verify: `doc/计划/2026-08-16-M3-综合分析能力迁移.md`
- Verify: `doc/计划/2026-08-16-M4-M5真实集成验收与打包.md`

- [ ] 运行文档占位符扫描：`rg -n "T[B]D|TO[D]O|FIX[M]E|待[定]|待填[写]|实施中再[定]" doc/设计 doc/计划`；预期无输出。
- [ ] 先用 `git add -- doc/设计 doc/计划` 纳入待验收文档，再运行 `git diff --cached --check`；预期退出码 `0`，确保新建文档也被检查。
- [ ] 由独立子 agent 按 L0 草案检查范围、路径、接口名、API 门禁与删除边界。
- [ ] 将 M0 任务验收记录归档到 `doc/验收/归档/2026-08-16/`，结论必须为“通过”才能进入 M1。
- [ ] 提交：`git commit -m "docs: 完成DeepSeek Harness实施计划"`。

### Task 2: 执行 M1～M3 离线迁移

**Plan files:**
- `doc/计划/2026-08-16-M1-Harness基础与Legacy移除.md`
- `doc/计划/2026-08-16-M2-统一工作流与核心Skills.md`
- `doc/计划/2026-08-16-M3-综合分析能力迁移.md`

- [ ] 使用 `superpowers:subagent-driven-development` 按分计划顺序执行，每个任务先失败测试、后最小实现、再局部验收与提交。
- [ ] 每个里程碑结束更新 `doc/进展记录/YYYY-MM-DD.md` 和对应模块/跨模块验收项。
- [ ] 运行 `pnpm test:offline` 与 `pnpm test:python`；预期全部通过，且不读取 `DEEPSEEK_API_KEY`。
- [ ] 运行 `pnpm run doctor --offline`；预期报告 Harness 解析版本、Python、Skills、工作区和凭据状态，但不输出任何秘密值。

### Task 3: 在用户提供本地测试凭据后执行 M4

**Plan file:** `doc/计划/2026-08-16-M4-M5真实集成验收与打包.md`

- [ ] 在任何真实模型命令前暂停并通知用户：仅在本地 `.env` 或 Harness Credential Service 配置专用 DeepSeek 测试 API，禁止在聊天中粘贴 Key。
- [ ] 用户确认配置完成后运行 `pnpm run doctor --require-live-deepseek`；预期只显示 `configured: true`、可用模型与连通性，不回显凭据。
- [ ] 若未配置，创建结论为“阻塞”的 M4 验收记录并停止；不得用 Fake Provider 继续冒充 M4。
- [ ] 若配置有效，执行真实 Headless 与官方 Web E2E，验证流式、工具、门禁、恢复、分叉和交付物。

### Task 4: 执行 M5、合并与清理

- [ ] 独立子 agent 运行已确认的 L0～L3 正式验收；范围只覆盖本次迁移、受影响模块和原有核心功能。
- [ ] 构建 Profile Bundle、Python Worker wheel、许可证/SBOM 和校验文件。
- [ ] 从空目录按发布说明安装并运行官方 Web/Headless 冒烟；预期生成任务目录、事件账本和可校验交付物。
- [ ] 正式验收结论为“通过”后合并当前任务分支到 `main`，重新运行关键冒烟并删除旧任务分支。
- [ ] 检测到 GitHub remote 后询问用户是否推送；未获授权不得 push、创建 PR 或发布。

## 6. 全局完成定义

- 官方 Web 与 Headless 都能从同一 Profile Bundle 启动同一套 Agent 能力。
- 一个任务可在采集、质量、问卷统计、计量、企业分析和交付阶段间按证据动态切换，并在重规划时保留版本化计划。
- 三道门禁不能被 Skill、Tool 或直接 Worker 调用绕过；拒绝、取消和失败都可恢复且留痕。
- 13 个核心 Skills 可发现、按需加载、记录版本/来源/哈希；`workspace-scraping` 与 `web-scraping` 职责分离。
- Worker 不启动 FastAPI，不依赖 SaaS 数据库；所有输出都在任务工作区，带 SHA-256、大小、版本和来源。
- `apps/web/`、FastAPI/SaaS 入口和旧部署入口被删除，仓库不存在死链接或旧启动命令；原有可保留能力有迁移等价性证据。
- 当前解析 Harness、前两个正式版本和上游预检结果可复现；不支持的版本给出明确诊断而非静默降级。
- 真实 DeepSeek 验收有专用测试 API 的独立证据；无 API 的运行不会被报告为通过。
- Windows 11 正式验收通过，Linux 自动化兼容测试通过，发布包可从空目录复现安装。
- 验收记录、进展记录、README、`.env.example`、模块说明、许可证和 SBOM 与最终实现一致。

## 7. 停止条件与升级路径

- 上游 Harness 公开 API 与计划假设不一致：停止相关任务，在 Adapter 内做最小兼容实验并更新兼容记录；不得把版本分支散落到业务包。
- Legacy 等价性测试失败：保留旧文件，不进入删除步骤；记录失败夹具、输出差异与下一步。
- 路径越界、凭据泄漏、不可恢复覆盖或许可证不明：立即阻塞相关功能，先修复安全/合规问题。
- 同一技术问题连续三次未解决：保留完整错误证据，检索官方文档、上游 issue 或技术社区方案，再决定实现调整。
- M4 无专用测试 API：明确标记阻塞并交还用户，不执行盲目真实测试。
