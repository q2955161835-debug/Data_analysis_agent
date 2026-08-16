# M1 Harness 基础与 Legacy 移除 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立可在官方 DeepSeek Harness Web/Headless 中装配的数据分析 Profile Bundle、稳定 Adapter、版本化 Worker 契约和多任务工作区；在等价性保护通过后删除自研 Web、FastAPI/SaaS 与旧部署入口。

**Architecture:** TypeScript 包负责 Harness 装配和协议边界，Python 包只负责确定性分析与文件交付。Harness 的公开扩展点只从 `packages/harness-adapter/` 进入业务层；现有统计与安全逻辑先抽取、测试，再执行 Legacy 删除。

**Tech Stack:** DeepSeek Harness/Cordis、Node.js 22.19+、pnpm、TypeScript、Vitest、Python 3.11+、Pydantic、pytest、pandas、SciPy、statsmodels、openpyxl、python-docx。

## Global Constraints

- 执行前读取总计划的稳定契约与全局约束。
- 以实施时官方 `deepseek-ai/deepseek-harness` 最新正式发布为解析目标；计划编写时官方仓库版本为 `0.1.0-rc.5`，该数字只作审计快照，不写入长期支持承诺。
- Profile 使用官方 `dsh.profile.bundles`；Bundle 使用官方 `dsh.bundle` 声明或等价的 `"dsh": { "bundle": ... }` 结构。基础表面使用 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@deepseek-ai/dsh-headless`。
- 业务层只依赖项目自有 `HarnessBridge`。Adapter 在当前版本可映射 `ctx.tools`、`tools/pre-execute`、`tools/result`、`session/event`、approval、sandbox 等官方扩展点；任何上游命名或形状差异不得泄漏到业务包。
- M1 不调用真实 DeepSeek API。所有 Profile 冒烟使用上游 mock/replay 或项目 Fake Provider。
- 删除 Legacy 前必须有迁移清单、等价性测试和变更前检查点；任何一项失败都保留旧文件。

---

## 目标文件与职责

```text
package.json                         # 根命令与工具链
pnpm-workspace.yaml                  # TS 工作区
tsconfig.base.json                   # 严格 TS 公共配置
packages/contracts/src/*             # JSON 契约与 Schema
packages/harness-adapter/src/*       # 上游能力探测、版本兼容、事件/工具适配
packages/profile-data-analysis/*     # Profile 和 Web/Headless Bundle 装配
packages/workspace/src/*             # 多任务脚手架、索引、归档与路径边界
python/pyproject.toml                 # Worker 包与测试依赖
python/da_worker/*                   # Worker CLI、契约、安全和迁移能力
templates/workspace/*                # 根工作区与任务模板
scripts/doctor.mjs                   # 离线/在线环境诊断
scripts/new-data-task.mjs            # 新建任务入口
scripts/dev.ps1 / scripts/dev.sh     # 新 Harness 开发入口
tests/contract/*                     # TS/Python 契约一致性
tests/integration/*                  # Profile、Adapter、Worker 离线集成
try/migration/*                      # 一次性迁移清单与差异产物
```

## Task 1: 建立 Legacy 迁移清单与离线基线

**Files:**
- Create: `try/migration/legacy-inventory.md`
- Create: `try/migration/legacy-test-map.json`
- Create: `python/tests/migration/test_legacy_characterization.py`
- Create: `tests/fixtures/legacy/survey-small.xlsx`
- Create: `tests/fixtures/legacy/survey-expected.json`
- Create: `tests/fixtures/legacy/survey-expected.docx.sha256.txt`
- Verify: `server/tests/test_survey_stats.py`
- Verify: `server/tests/test_survey_xlsx_preflight.py`
- Verify: `server/tests/test_survey_report.py`
- Verify: `server/tests/test_survey_delivery_safety.py`

**Interfaces:**

- `legacy-test-map.json` 每项必须包含 `{source, target, disposition, preservingTests}`。
- `disposition` 只允许 `migrate`、`replace-by-harness`、`delete-product-scope`。
- 固定夹具只用合成数据，不含用户数据；报告基线以结构断言为主，SHA-256 只用于同环境可复现的二进制对比。

- [ ] 确认当前分支和工作区：`git status --short --branch`；预期位于本任务分支且无非任务脏改动。
- [ ] 运行现有离线基线：`Push-Location server; ..\.venv\Scripts\python.exe -m pytest -q; Pop-Location`；记录通过数和失败详情，不调用真实 API。
- [ ] 运行旧 Web 离线基线：`npm --prefix apps/web test -- --run && npm --prefix apps/web run lint && npm --prefix apps/web run build`；记录结果作为被替代表面的历史证据。
- [ ] 写入 `legacy-inventory.md`，逐项映射统计、XLSX、XML、路径、报告、guardrails、文件版本、会话事件以及明确删除的账号/配额/Studio。
- [ ] 写入 `legacy-test-map.json`，测试先失败于未创建的新目标路径；运行 `python -m pytest python/tests/migration/test_legacy_characterization.py -q`，预期失败并指出 `da_worker` 不存在。
- [ ] 创建变更前检查点：`git add try/migration tests/fixtures python/tests/migration && git commit -m "test: 固化Legacy迁移基线"`。

## Task 2: 建立 pnpm/TypeScript 工作区与公共契约

**Files:**
- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Create: `vitest.config.ts`
- Create: `packages/contracts/package.json`
- Create: `packages/contracts/tsconfig.json`
- Create: `packages/contracts/src/workflow.ts`
- Create: `packages/contracts/src/worker.ts`
- Create: `packages/contracts/src/events.ts`
- Create: `packages/contracts/src/schemas.ts`
- Create: `packages/contracts/src/index.ts`
- Create: `tests/contract/contracts.spec.ts`

**Interfaces:** 使用总计划中的 `WorkflowPlan`、`StageSpec`、`WorkerRequest`、`WorkerResponse`、`ArtifactRecord`、`WorkerIssue`；新增事件封装：

```ts
export interface WorkflowEvent<T = Record<string, unknown>> {
  schemaVersion: '1.0'
  eventId: string
  taskId: string
  runId: string
  stageId?: string
  type: 'plan.proposed' | 'plan.approved' | 'plan.revised'
    | 'stage.started' | 'stage.completed' | 'stage.blocked' | 'stage.failed'
    | 'tool.requested' | 'tool.approved' | 'tool.denied'
    | 'artifact.published' | 'delivery.approved'
  occurredAt: string
  payload: T
}
```

- [ ] 写 `tests/contract/contracts.spec.ts`，断言无效状态、绝对 artifact 路径、循环依赖和缺失 `sha256` 的 Worker 成功响应均被拒绝。
- [ ] 运行 `corepack pnpm install && pnpm vitest run tests/contract/contracts.spec.ts`；预期失败，因为契约包尚无导出。
- [ ] 创建根工具链，根 `package.json` 至少提供 `build`、`typecheck`、`test`（M1 阶段等同离线套件）、`test:offline`、`test:python`、`doctor`、`compat`、`task:new` 命令；不得保留 Next.js 启动命令。
- [ ] 用 TypeScript discriminated unions 和 JSON Schema 实现契约，所有 schema 固定 `additionalProperties: false`，路径校验拒绝绝对路径和 `..`。
- [ ] 运行 `pnpm typecheck && pnpm vitest run tests/contract/contracts.spec.ts`；预期全部通过。
- [ ] 提交：`git add package.json pnpm-workspace.yaml tsconfig.base.json vitest.config.ts packages/contracts tests/contract && git commit -m "feat: 建立工作流与Worker公共契约"`。

## Task 3: 建立 Python Worker 契约与单次调用 CLI

**Files:**
- Create: `python/pyproject.toml`
- Create: `python/da_worker/__init__.py`
- Create: `python/da_worker/contracts.py`
- Create: `python/da_worker/errors.py`
- Create: `python/da_worker/runner.py`
- Create: `python/da_worker/cli.py`
- Create: `python/tests/test_contracts.py`
- Create: `python/tests/test_cli.py`
- Create: `tests/contract/worker-schema-roundtrip.spec.ts`

**Interfaces:**

```py
class WorkerRequest(BaseModel):
    schema_version: Literal["1.0"] = Field(alias="schemaVersion")
    task_root: str = Field(alias="taskRoot")
    stage_id: str = Field(alias="stageId")
    run_id: str = Field(alias="runId")
    capability: str
    operation: str
    inputs: list[ArtifactRef]
    parameters: dict[str, Any]
    output_dir: str = Field(alias="outputDir")
    limits: WorkerLimits

def run(request: WorkerRequest) -> WorkerResponse: ...
```

CLI 契约：`python -m da_worker.cli run --request <request.json> --response <response.json>`；stdout 只输出一行非敏感摘要，完整结果原子写入 response 文件；异常也返回合法 `WorkerResponse`。

- [ ] 写 Python 测试：alias 往返、未知字段拒绝、路径越界拒绝、输出大小限制、未知 operation 返回 `WORKER_OPERATION_UNSUPPORTED`。
- [ ] 写 TS roundtrip 测试，通过 stdin/fixture 调用 Python 并用 `packages/contracts` 校验输出；先运行并预期失败。
- [ ] 在 `python/pyproject.toml` 定义包 `data-analysis-worker`、入口 `da-worker = da_worker.cli:main`，运行时只放 Worker 需要的分析依赖，开发依赖含 pytest。
- [ ] 实现 Pydantic 模型、错误码映射、临时文件后原子替换、超时与输出体积检查；不得启动 HTTP 监听器。
- [ ] 运行 `python -m pytest python/tests/test_contracts.py python/tests/test_cli.py -q` 和 `pnpm vitest run tests/contract/worker-schema-roundtrip.spec.ts`；预期通过。
- [ ] 提交：`git add python packages/contracts tests/contract && git commit -m "feat: 建立Python Worker单次调用协议"`。

## Task 4: 抽取路径、XLSX 与 XML 安全能力

**Files:**
- Create: `python/da_worker/security/paths.py`
- Create: `python/da_worker/security/xlsx_preflight.py`
- Create: `python/da_worker/security/text.py`
- Create: `python/da_worker/io/tabular.py`
- Create: `python/tests/security/test_paths.py`
- Create: `python/tests/security/test_xlsx_preflight.py`
- Create: `python/tests/security/test_text.py`
- Create: `python/tests/io/test_tabular.py`
- Reference: `server/app/services/projects_fs.py`
- Reference: `server/app/engine/survey/chain.py`
- Reference: `server/app/core/text.py`

**Interfaces:**

```py
def safe_name(filename: str) -> str: ...
def resolve_in_task(task_root: Path, relative: str, *, must_exist: bool = False) -> Path: ...
def preflight_xlsx(source: bytes, *, max_uncompressed_bytes: int) -> None: ...
def load_dataframe(path: Path, *, sheet: str | int | None = None) -> pd.DataFrame: ...
def xml_safe(value: object) -> str: ...
```

- [ ] 移植现有 Windows 保留名、尾随点/空格、分隔符、重解析点、ZIP 炸弹、关系目标和 XML 非法字符测试；先让新模块测试失败。
- [ ] 从 Legacy 代码抽取纯函数，不携带 SQLAlchemy、FastAPI、Project/User 或全局配置依赖。
- [ ] `resolve_in_task` 在解析后验证目标仍位于 `task_root.resolve()` 下，并拒绝符号链接/重解析点逃逸。
- [ ] `load_dataframe` 只支持清单允许的 CSV/XLSX，先执行体积和 ZIP 预检，再读取。
- [ ] 运行 `python -m pytest python/tests/security python/tests/io server/tests/test_survey_xlsx_preflight.py -q`；预期新旧测试同时通过。
- [ ] 更新 `legacy-test-map.json` 对应项为 `migrate` 且填入新测试路径。
- [ ] 提交：`git add python/da_worker/security python/da_worker/io python/tests try/migration/legacy-test-map.json && git commit -m "refactor: 抽取Worker文件安全边界"`。

## Task 5: 抽取问卷统计与 DOCX 报告等价实现

**Files:**
- Create: `python/da_worker/capabilities/statistics/survey.py`
- Create: `python/da_worker/capabilities/statistics/service.py`
- Create: `python/da_worker/capabilities/delivery/docx_report.py`
- Create: `python/tests/capabilities/statistics/test_survey.py`
- Create: `python/tests/capabilities/statistics/test_service.py`
- Create: `python/tests/capabilities/delivery/test_docx_report.py`
- Modify: `python/da_worker/runner.py`
- Modify: `python/tests/migration/test_legacy_characterization.py`
- Reference: `server/app/engine/survey/stats.py`
- Reference: `server/app/engine/survey/report.py`
- Reference: `server/app/engine/survey/chain.py`

**Interfaces:**

```py
def cronbach_alpha(items: pd.DataFrame) -> float: ...
def profile(df: pd.DataFrame) -> dict[str, Any]: ...
def descriptives(df: pd.DataFrame, cols: list[str]) -> pd.DataFrame: ...
def normality(series: pd.Series) -> dict[str, Any]: ...
def group_test(df: pd.DataFrame, dv: str, group: str) -> dict[str, Any]: ...
def correlations(df: pd.DataFrame, cols: list[str]) -> list[dict[str, Any]]: ...
def ols_regression(df: pd.DataFrame, dv: str, ivs: list[str]) -> dict[str, Any]: ...
def run_survey(request: WorkerRequest) -> WorkerResponse: ...
def build_survey_report(result: dict[str, Any], out_path: Path, title: str) -> None: ...
```

Worker 路由固定为 `capability="statistics"`、`operation="survey.analyze"`；输入表从请求字段 `inputs[0]` 读取，默认 `outputDir` 为 `work/stages/<stageId>/runs/<runId>/`，其中至少生成 `analysis.json` 和 `report.docx`。

- [ ] 将现有统计测试复制为新包测试并添加 NaN/Inf、零方差、小样本、多组非正态和 XML 非法字符用例；先运行并预期因实现缺失而失败。
- [ ] 迁移纯统计函数与报告构建函数，禁止携带数据库交付版本分配逻辑。
- [ ] 在 `service.py` 组合读取、列引用校验、统计、JSON 清洗和报告生成；错误映射为稳定 `WorkerIssue.code`。
- [ ] 在 `runner.py` 注册 `("statistics", "survey.analyze")`，输出 artifact 哈希、字节数和相对路径。
- [ ] 运行 `python -m pytest python/tests/capabilities python/tests/migration/test_legacy_characterization.py -q`；预期数值容差和报告结构等价。
- [ ] 提交：`git add python/da_worker/capabilities python/da_worker/runner.py python/tests && git commit -m "refactor: 迁移问卷统计与报告Worker"`。

## Task 6: 建立 Harness Adapter 与版本诊断

**Files:**
- Create: `packages/harness-adapter/package.json`
- Create: `packages/harness-adapter/tsconfig.json`
- Create: `packages/harness-adapter/src/capabilities.ts`
- Create: `packages/harness-adapter/src/version.ts`
- Create: `packages/harness-adapter/src/tools.ts`
- Create: `packages/harness-adapter/src/sessions.ts`
- Create: `packages/harness-adapter/src/index.ts`
- Create: `packages/harness-adapter/tests/capabilities.spec.ts`
- Create: `packages/harness-adapter/tests/tools.spec.ts`
- Create: `packages/harness-adapter/tests/sessions.spec.ts`
- Create: `scripts/doctor.mjs`
- Create: `tests/integration/doctor.spec.ts`

**Interfaces:**

```ts
export interface HarnessCapabilities {
  version: string
  profileBundles: boolean
  toolsPreExecute: boolean
  toolsResult: boolean
  sessionEvents: boolean
  sessionFork: boolean
  approvals: boolean
  skills: boolean
  monotonicToolGuard: boolean
  sandbox: boolean
  structuredWorkflow: boolean
}

export interface ProjectToolCall {
  toolName: string
  args: unknown
  taskId: string
  stageId?: string
  runId?: string
}

export type ProjectToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; requestId: string; summary: string }

export type ProjectMonotonicToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }

export interface HarnessBridge {
  readonly capabilities: HarnessCapabilities
  registerTool(definition: {
    name: string
    description: string
    inputSchema: object
    outputSchema: object
    execute(args: unknown, signal: AbortSignal): Promise<unknown>
  }): () => void
  addMonotonicToolGuard(guard: (call: ProjectToolCall) => ProjectMonotonicToolDecision): () => void
  addToolPolicy(policy: (call: ProjectToolCall) => Promise<ProjectToolDecision>): () => void
  observeToolResult(listener: (call: ProjectToolCall, result: unknown) => void): () => void
  observeSessionEvent(listener: (sessionId: string, event: unknown) => void): () => void
  listSkills(cwd: string): Promise<Array<{ name: string; description: string }>>
  loadSkill(name: string, cwd: string): Promise<{ name: string; description: string; content: string }>
  requestApproval(request: { id: string; summary: string }): Promise<'approved' | 'denied' | 'cancelled'>
  forkSession(sourceSessionId: string, boundaryEventId: string, childSessionId: string): Promise<void>
}

export function detectHarnessCapabilities(ctx: unknown): HarnessCapabilities
export function createHarnessBridge(ctx: unknown): HarnessBridge
export function requireHarnessCapabilities(
  actual: HarnessCapabilities,
  required: Array<keyof HarnessCapabilities>,
): void
```

实施时按官方 `0.1.0-rc.6` 公共接口校正：工具注册必须声明 description 与显式 output schema/render；同步 `ctx.tools.guard()` 只承担不可放宽的 allow/deny 单调护栏，异步 ask/deny 策略通过 `tools/pre-execute` 映射；项目 event id 在 Adapter 内解析为 Harness session sequence 后再调用 fork。业务层不接触这些版本差异。

- [ ] 编写 fake context 测试，覆盖完整能力、缺 approval、skills、monotonic guard、session event/fork、未知版本和上游新增字段；先预期失败。
- [ ] `package.json` 对 Harness 公共包使用 peer dependency 范围并由根 lockfile 记录实际解析版本；禁止在业务包导入上游内部相对路径。
- [ ] 实现 `HarnessBridge`：工具注册、单调 guard、审批、结果观察、session event/fork 和 Skill 目录/加载全部从 Adapter 映射；`structuredWorkflow` 只作可选加速，领域 DAG 不依赖它。
- [ ] Profile 启动时对 plan approval、monotonic tool guard、tool result、session event、skills 五项调用 `requireHarnessCapabilities()`；缺失时返回 `HARNESS_CAPABILITY_MISSING` 并阻塞，不使用弱化安全语义的降级。session fork 缺失只阻塞分叉操作；structured workflow 缺失时使用项目领域 DAG 的串行调度。
- [ ] `doctor.mjs --offline` 输出 Node/Python、解析版本、能力布尔值、Profile、Skills 和凭据“是否配置”，绝不输出环境变量值。
- [ ] 运行 `pnpm vitest run packages/harness-adapter tests/integration/doctor.spec.ts`；预期完整 fake 通过、缺失必需能力时给出明确错误码 `HARNESS_CAPABILITY_MISSING`。
- [ ] 提交：`git add packages/harness-adapter scripts/doctor.mjs tests/integration && git commit -m "feat: 建立Harness兼容适配层"`。

## Task 7: 建立 Data Analysis Profile Bundle 与双入口离线冒烟

**Files:**
- Create: `packages/profile-data-analysis/package.json`
- Create: `packages/profile-data-analysis/cordis.patch.yml`
- Create: `packages/profile-data-analysis/src/index.ts`
- Create: `packages/profile-data-analysis/src/system-prompt.ts`
- Create: `packages/profile-data-analysis/profile/web.package.template.json`
- Create: `packages/profile-data-analysis/profile/headless.package.template.json`
- Create: `packages/profile-data-analysis/tests/manifest.spec.ts`
- Create: `packages/profile-data-analysis/tests/offline-web.spec.ts`
- Create: `packages/profile-data-analysis/tests/offline-headless.spec.ts`
- Create: `tests/fixtures/harness/fake-provider.jsonl`
- Create: `scripts/profile-install.mjs`

**Interfaces:** 发布包本身声明 Bundle：

```json
{
  "name": "@data-analysis-agent/profile",
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

安装到 `$DSH_HOME/profiles/data-analysis/package.json` 的 Web 模板声明 Profile 与依赖：

```json
{
  "private": true,
  "dependencies": {
    "@data-analysis-agent/profile": "workspace:*"
  },
  "dsh": {
    "profile": {
    "bundles": [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@data-analysis-agent/profile"
    ]
    }
  }
}
```

Headless 模板将 `@deepseek-ai/dsh-web-app` 替换为 `@deepseek-ai/dsh-headless`。Profile 与 Bundle 是两个清晰角色：前者是用户配置目录，后者是 npm patch 包；脚本不得修改上游安装目录。

实施时官方 `0.1.0-rc.6` 安装闭包的自动 peer 解析会继续追踪尚未公开的包；项目因此关闭 pnpm `auto-install-peers`，并在根 lockfile 显式锁定 `@deepseek-ai/dsh`、Web/Headless Bundle 及其公开 Service Definition peer 闭包。该兼容措施不使用上游内部路径，后续由兼容矩阵随最新版复核并在上游发布闭包完整后移除。

- [ ] 写 manifest 测试：Bundle 顺序错误、缺 `dsh.profile`、Web/Headless 同时启用和不存在 patch 时失败。
- [ ] 写离线 Web/Headless 冒烟，使用 replay provider 断言启动、system prompt section、工具目录和 session 事件，不发网络请求。
- [ ] 实现 Data Analysis plugin，只注册命名空间和系统提示骨架；M1 不实现完整业务工具。
- [ ] 实现 `profile-install.mjs --surface web|headless --profile data-analysis --bundle-source <registry-version-or-tgz> --dry-run`；渲染时将开发模板的 `workspace:*` 替换为显式来源，dry-run 输出目标清单但不写用户 DSH_HOME。
- [ ] 运行 `pnpm vitest run packages/profile-data-analysis`；预期 Web 与 Headless 都装配成功，网络请求计数为 `0`。
- [ ] 提交：`git add packages/profile-data-analysis tests/fixtures/harness scripts/profile-install.mjs && git commit -m "feat: 建立Data Analysis Profile双入口"`。

## Task 8: 建立多任务工作区脚手架与索引

**Files:**
- Create: `packages/workspace/package.json`
- Create: `packages/workspace/src/paths.ts`
- Create: `packages/workspace/src/scaffold.ts`
- Create: `packages/workspace/src/indexer.ts`
- Create: `packages/workspace/src/archive.ts`
- Create: `packages/workspace/src/index.ts`
- Create: `packages/workspace/tests/scaffold.spec.ts`
- Create: `packages/workspace/tests/indexer.spec.ts`
- Create: `packages/workspace/tests/archive.spec.ts`
- Create: `templates/workspace/README.md`
- Create: `templates/workspace/AGENTS.md`
- Create: `templates/workspace/doc/任务索引.md`
- Create: `templates/workspace/tasks/README.md`
- Create: `templates/workspace/task/README.md`
- Create: `templates/workspace/task/AGENTS.md`
- Create: `templates/workspace/task/doc/需求清单.md`
- Create: `templates/workspace/task/doc/需求解析.md`
- Create: `templates/workspace/task/doc/计划清单.md`
- Create: `templates/workspace/task/doc/项目地图.md`
- Create: `templates/workspace/task/doc/验收标准.md`
- Create: `templates/workspace/task/doc/决策记录.md`
- Create: `templates/workspace/task/doc/进展记录/.gitkeep`
- Create: `templates/workspace/task/input/.gitkeep`
- Create: `templates/workspace/task/work/.gitkeep`
- Create: `templates/workspace/task/work/workflow/.gitkeep`
- Create: `templates/workspace/task/work/stages/.gitkeep`
- Create: `templates/workspace/task/work/shared/.gitkeep`
- Create: `templates/workspace/task/output/internal/.gitkeep`
- Create: `templates/workspace/task/output/candidate/.gitkeep`
- Create: `templates/workspace/task/output/final/.gitkeep`
- Create: `templates/workspace/task/output/acceptance/.gitkeep`
- Create: `templates/workspace/task/try/.gitkeep`
- Create: `scripts/new-data-task.mjs`

**Interfaces:**

```ts
export interface CreateTaskOptions {
  workspaceRoot: string
  date: string       // YYYYMMDD
  slug: string       // [a-z0-9-] 或中文安全名
  title: string
}

export async function createTask(opts: CreateTaskOptions): Promise<{ taskId: string; taskRoot: string }>
export async function rebuildTaskIndex(workspaceRoot: string): Promise<void>
export async function archiveTask(workspaceRoot: string, taskId: string, date: string): Promise<void>
```

- [ ] 写测试覆盖 `tasks/YYYYMMDD-name/input|work|output|try`、任务文档、工作流/阶段/共享目录、输出四分区、重复 taskId、非法路径、索引幂等、归档不可覆盖和回滚。
- [ ] 先运行 `pnpm vitest run packages/workspace`，预期因模块不存在而失败。
- [ ] 实现脚手架和原子索引更新；只读参考 `D:\1Folder\数据分析工作区`，不得修改或复制其中用户数据。
- [ ] `new-data-task.mjs` 默认操作显式 `--workspace`，未提供时拒绝执行；不得默默写入 C 盘或当前仓库。
- [ ] 运行 `pnpm vitest run packages/workspace`，再在临时目录执行 `pnpm task:new -- --workspace <temp> --date 20260816 --slug smoke --title "Smoke"`；预期布局和索引通过。
- [ ] 提交：`git add packages/workspace templates/workspace scripts/new-data-task.mjs && git commit -m "feat: 建立多任务数据工作区"`。

## Task 9: 用 Harness 入口替换并删除 Legacy

**Files:**
- Delete: `apps/web/`
- Delete: `server/`（统计、XLSX、XML、路径、报告与诚信规则完成等价迁移后整体删除）
- Delete: `infra/web.Dockerfile`
- Delete: `infra/server.Dockerfile`
- Delete: `infra/docker-compose.yml`
- Modify: `README.md`
- Modify: `.env.example`
- Modify: `.gitignore`
- Replace: `scripts/dev.ps1`
- Replace: `scripts/dev.sh`
- Create: `tests/migration/no-legacy.spec.ts`

**Migration rule:** 只在 Tasks 1～8 全部通过、`legacy-test-map.json` 无未解释项且已创建删除前检查点后执行。

`.env.example` 目标键：

```dotenv
DA_HARNESS_PROFILE=data-analysis
DA_HARNESS_COMPAT_CHANNEL=latest
DA_PYTHON=
DA_WORKER_TIMEOUT_SEC=120
DA_WORKER_MAX_OUTPUT_BYTES=52428800
DEEPSEEK_API_KEY=
```

- [ ] 写 `no-legacy.spec.ts`，断言旧目录、FastAPI/Next.js 依赖、`DATABASE_URL`、`JWT_SECRET`、`PLATFORM_API_KEY`、`NEXT_PUBLIC_API_BASE` 和旧启动命令不存在；先运行并预期失败。
- [ ] 运行全量离线迁移门禁：`pnpm test:offline && pnpm test:python && pnpm run doctor --offline`；全部通过才继续。
- [ ] 先运行 `git status --short`，若出现清单外改动立即停止；仅暂存任务路径：`git add -- package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json vitest.config.ts packages python templates scripts tests try/migration README.md .env.example .gitignore`，再提交 `git commit -m "chore: Legacy删除前检查点"`。
- [ ] 用 Git 删除清单中的 Legacy 文件；若发现清单外的高相关健康功能，停止并补充迁移映射，不扩大静默删除范围。
- [ ] 重写 README 为 Profile 安装、官方 Web/Headless、任务工作区、Worker、离线测试和真实 API 门禁；删除 SaaS 能力承诺。
- [ ] 更新 `.env.example` 与 `.gitignore`；确认 `.env` 仍被忽略：`git check-ignore -v .env`，预期命中仓库 `.gitignore`。
- [ ] 重写开发脚本：PowerShell/Bash 校验 Node、pnpm、Python、Profile 后调用官方 `dsh --profile data-analysis`；脚本不得解析或回显 Key。
- [ ] 运行 `pnpm vitest run tests/migration/no-legacy.spec.ts && pnpm test:offline && pnpm test:python && pnpm build`；预期全部通过且 `rg -n "FastAPI|Next\.js|DATABASE_URL|JWT_SECRET|PLATFORM_API_KEY|NEXT_PUBLIC_API_BASE" README.md .env.example scripts packages python` 无旧产品引用。
- [ ] 更新 `doc/验收/模块/验收-开发与部署入口.md` 为 Harness 双入口；将已失效的旧前端、旧 SaaS 模块验收文件归档或删除，处理方式写入任务验收记录。
- [ ] 再次确认无清单外改动，仅暂存删除与配套文档路径：`git add -- apps/web server infra README.md .env.example .gitignore scripts tests/migration doc/验收 doc/进展记录`，然后提交 `git commit -m "refactor: 移除Web FastAPI与SaaS Legacy"`。

## Task 10: M1 局部验收与收口

**Files:**
- Create: `doc/验收/任务/YYYY-MM-DD-M1-Harness基础与Legacy移除.md`
- Modify: `doc/验收/模块/验收-开发与部署入口.md`
- Create or Modify: `doc/验收/模块/验收-Python分析Worker.md`
- Modify: `doc/进展记录/YYYY-MM-DD.md`
- Modify: `try/migration/legacy-inventory.md`

- [ ] 先草拟 L2 验收项：双入口离线启动、Adapter 缺能力失败、Worker 契约、XLSX/路径安全、统计等价、工作区幂等、Legacy 删除守卫、无真实 API 调用；提交用户确认后再正式执行。
- [ ] 由独立子 agent 运行局部验收，不扩展到 M2/M3 未实现能力。
- [ ] 验证命令：`pnpm test:offline && pnpm test:python && pnpm typecheck && pnpm build && pnpm run doctor --offline`；预期全绿。
- [ ] 验证工作区：`git status --short` 只允许验收/进展文档待提交；暂存这些文档后 `git diff --cached --check` 退出码 `0`。
- [ ] 若结论“通过”，归档任务验收记录并更新进展；若“有条件通过/阻塞/不通过”，不得进入 M2，记录证据和回退提交。
- [ ] 提交：`git add doc try/migration/legacy-inventory.md && git commit -m "docs: 完成M1验收与迁移记录"`。

## M1 完成定义

- 官方 Web/Headless 均能离线装配同一 Data Analysis Bundle。
- Adapter 能诊断所需公开扩展点，未知/缺失能力失败清晰。
- TS/Python Worker 契约一致；Worker 单次调用、无 HTTP 服务、路径受 taskRoot 约束。
- 原问卷统计、XLSX 预检、XML 清洗、报告与路径规则有新模块等价性测试。
- 多任务工作区可创建、索引、归档，且不会默认写入 C 盘或参考工作区。
- Legacy 清单中的自研 Web、FastAPI/SaaS 和旧部署入口已删除，无死链接、旧依赖或旧环境变量。
- 全部验证离线完成，未使用或消耗真实 DeepSeek API。
