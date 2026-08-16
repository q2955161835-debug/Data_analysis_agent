# 数据分析 Agent · DeepSeek Harness 产品设计

- 日期：2026-08-16
- 状态：交互设计已确认，书面规格待用户最终审阅
- 适用范围：产品定位、运行架构、工作区、工作流、Skills、能力范围、安全、测试与迁移边界
- 本文替代已删除的 `doc/设计/2026-07-27-数据分析Agent产品-设计方案.md`，是当前产品设计的唯一生效依据
- 实施计划须在本文完成书面审阅后写入 `doc/计划/`

## 1. 改造背景与依据

原产品以自研 Next.js Web 门户、FastAPI 服务、多租户账号/配额和 LangGraph 会话图为核心。该方向自本设计生效起取消，产品改为基于 DeepSeek 官方 DeepSeek Harness（`dsh`）开发的本地优先数据分析 Agent 套件。

上游权威依据：

- 官方仓库：<https://github.com/deepseek-ai/deepseek-harness>
- 官方架构：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md>
- 官方 Web 使用指南：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/index.md>

DeepSeek Harness 使用 Cordis 组合插件树，模型适配器、工具注册、Session Log、Agent Loop、权限、沙箱和 UI 均可通过插件与配置替换。产品利用官方 Web 与 Headless 入口，不重新建设自有 Web 客户端。

DeepSeek Harness 当前处于 Developer Preview，可能发生破坏性变化。本产品默认跟随上游最新版，同时通过 Harness Adapter、能力探测、兼容矩阵、自动预检和可回退安装记录降低兼容风险。

## 2. 产品定位

本产品是一个可安装的 DeepSeek Harness Profile Bundle，为本地数据分析工作区提供统一 Agent 工作流、内置核心 Skills、Python 分析 Worker、任务模板、审计和交付能力。

首版定位：

- 本地单用户优先，用户数据默认保存在自己的工作区。
- Windows 11 为正式运行与验收平台；Linux 执行自动兼容测试；macOS 不作为首版发布门禁。
- 官方 DeepSeek Harness Web UI 与 Headless/CLI 是两个等价入口，共享任务目录和 Session 事实。
- DeepSeek 是默认模型；业务模块只依赖 Harness LLM 接口，允许替换其他兼容模型。
- 产品不维护自研 Next.js、常驻 FastAPI、注册登录、订阅套餐、多租户配额或运营控制台。
- 产品保留原有需求澄清、分支会话、文件、Python 执行、统计分析、图表、交付物版本、审计、Guardrails、模型配置和用量记录能力。

## 3. 核心产品原则

1. **Harness First**：业务能力通过 Profile、Bundle、Plugin、Event、Tool、Skill 和 Provider 扩展，不修改上游核心。
2. **统一工作流**：采集、数据质量、问卷统计、计量实证、企业分析和报告不是固定流水线，而是可组合能力域。
3. **本地工作区为业务真账本**：输入、计划、证据、运行和交付物按任务落盘；SQLite 只允许作为可重建索引。
4. **Session Log 为运行事实**：模型可见内容、工具调用、审批、取消、分支和恢复必须可从 Harness Session Event Log 重建。
5. **Skills 一等公民**：核心 Skills 随产品内置，按阶段加载，并记录版本、来源、权限和哈希。
6. **Agent 主导、工具辅助**：Agent 依靠模型推理与按需 Skills 完成需求理解、方法选择、阶段切换和综合审校；只把高风险边界、可复算计算、文件生成和必须机器验证的动作下沉到 Tools/Python Worker，不为每个业务判断追加专用工具或复杂状态机。
7. **确定性执行分离**：Skills 负责方法与约束，Workflow Core 只维护必要状态和可重放事件，Tools/Python Worker 负责确定性执行。
8. **三道人工门禁**：方案、风险操作和最终交付均不可静默越过。
9. **原始输入不可覆盖**：中间产物、候选交付和最终交付物按生命周期隔离并版本化。
10. **分析诚信优先**：不伪造数据、来源、显著性或因果结论，不为目标数值定向篡改数据。
11. **真实测试不冒充**：Fake Provider 只证明离线逻辑；真实 DeepSeek 验收必须使用用户提供的专用测试 API。

开箱体验参考 `D:\1Folder\数据分析工作区`：工作区根与每个任务目录都提供可直接读取的 `AGENTS.md`、README、需求/计划/验收入口和 `input/work/output/try` 边界。用户可直接从工作区根创建任务，也可从单个 `tasks/<taskId>/` 打开 Codex/DeepSeek Harness 继续工作；Profile 不要求用户先理解内部 operation 或手工拼装完整 DAG。

## 4. 用户旅程

1. 用户安装 Data Analysis Profile Bundle，在任意数据分析工作区启动官方 `dsh web` 或 Headless 入口。
2. 用户创建 `tasks/YYYYMMDD-任务名/`，将原始聊天、数据、问卷、论文和模板放入该任务的 `input/`。
3. 自适应主 Agent 盘点材料、区分明确需求与推断、列出缺口，并生成需求清单和证据型需求解析。
4. 用户明确指定参考论文时，Agent 在实质性计划前执行论文蒸馏门禁；没有明确参考论文时不触发。
5. Workflow Core 把综合需求编译为阶段 DAG。阶段可自由组合采集、清洗、统计、计量、企业分析和报告能力。
6. 用户确认需求、方法、阶段和验收标准后，Agent 才进入正式执行。
7. 每个阶段结束后，Agent 根据新证据重新评估后续 DAG。改变数据范围、分析方法、关键变量、风险或交付口径时展示计划差异并重新确认。
8. Agent 完成综合审校，独立 Review Agent 只依据产物和规格执行验收。
9. 候选交付先由独立 validation operation 绑定 manifest 哈希完成数值、隐私和文件可读性验证；验证通过后，用户对同一 run/manifest 执行最终确认，Harness 发布工具才将文件原子写入 `output/final/`，并生成交付清单、哈希、复现命令和限制说明。

## 5. 总体架构

```text
DeepSeek Harness
├─ 官方 Web / Headless 入口
├─ Session Event Log / Fork / Resume
├─ Tools / Permissions / Sandbox / Credentials
└─ Data Analysis Profile
   ├─ Harness Adapter
   ├─ Adaptive Workflow Core
   ├─ Capability Registry
   ├─ Approval & Guardrail Policies
   ├─ Skills Runtime
   ├─ Data Analysis Tools
   └─ Python Worker Adapter
                    │
                    ▼
Python Analysis Worker
├─ acquisition       # 公开数据采集与来源证据
├─ data_quality      # 清洗、口径、血缘与质量
├─ statistics        # 问卷与通用统计
├─ econometrics      # 面板、DID、时序与稳健性
├─ enterprise        # KPI、周期分析与经营解释
└─ delivery          # DOCX/XLSX/PDF/图表与验收
```

### 5.1 Harness Adapter

Harness Adapter 是业务代码访问 DeepSeek Harness 的唯一入口，封装以下能力：

- Profile/Bundle 配置与启动
- Agent、Session、Fork、Resume 和事件订阅
- Tool Registry 与权限策略
- LLM Adapter 与模型能力探测
- Sandbox、Filesystem、Subprocess 与 Network Provider
- Credentials、Telemetry 和官方 Web Chat Node 扩展点

业务模块不得直接导入未封装的上游内部包。Adapter 在运行时根据能力探测选择实现；缺少关键能力时由 `doctor` 阻断启动或进入明确标识的受限模式。

### 5.2 Adaptive Workflow Core

Workflow Core 负责：

- 把需求和材料编译为版本化阶段 DAG
- 维护阶段依赖、状态、重试、局部重跑和取消
- 在阶段结束后重新路由
- 生成计划差异并触发重新审批
- 把 Session Events 投影为任务级 YAML/JSON/Markdown 账本
- 为每次运行分配稳定的 `task_id`、`stage_id`、`run_id`、`plan_version`

### 5.3 Capability Registry

能力以注册项存在，不以互斥业务线存在。每个能力声明：

- 能力 ID、版本和用途
- 可接受输入与产出类型
- 所需 Skills、Tools、Worker 接口和依赖
- 风险等级与审批要求
- 自动验证和人工验收条件
- 失败与降级语义

### 5.4 Python Analysis Worker

现有可复用的统计、报告和数据处理逻辑从 FastAPI 服务层抽取为本地 Python Worker。Worker 采用版本化 JSON 请求/响应和工作区文件交换数据，按需启动，不要求常驻 HTTP 服务。

Worker 只负责确定性执行，不负责会话、路由和权限决策。每次调用必须给出任务目录、阶段、输入、输出、资源限制和 Schema 版本。

## 6. 多任务运行工作区

产品运行时工作区参考 `D:\1Folder\数据分析工作区` 的现行多任务结构。根目录是任务容器，不保存业务级 `input/`、`work/` 或 `output/`。

```text
用户数据分析工作区/
├─ AGENTS.md
├─ doc/
│  ├─ 任务索引.md
│  ├─ 进展记录/
│  └─ 验收/
├─ tasks/
│  ├─ README.md
│  ├─ YYYYMMDD-任务名/
│  │  ├─ AGENTS.md
│  │  ├─ README.md
│  │  ├─ doc/
│  │  │  ├─ 需求清单.md
│  │  │  ├─ 需求解析.md
│  │  │  ├─ 计划清单.md
│  │  │  ├─ 项目地图.md
│  │  │  ├─ 验收标准.md
│  │  │  ├─ 决策记录.md
│  │  │  └─ 进展记录/
│  │  ├─ input/
│  │  ├─ work/
│  │  │  ├─ workflow/
│  │  │  ├─ stages/
│  │  │  └─ shared/
│  │  ├─ output/
│  │  │  ├─ internal/
│  │  │  ├─ candidate/
│  │  │  ├─ final/
│  │  │  └─ acceptance/
│  │  ├─ tests/          # 需要正式项目级测试时创建
│  │  └─ try/
│  └─ 归档库/
└─ try/
```

### 6.1 目录职责

- `input/`：用户原始材料，只读保护，不放过程产物。
- `work/shared/`：跨阶段共享的标准化数据、变量字典和公共中间结果。
- `work/stages/S001-阶段名/`：阶段请求、代码、运行结果、证据、错误和验证结果。
- `work/workflow/`：机器可读工作流账本。
- `output/internal/`：可追溯内部底稿，不直接交付。
- `output/candidate/`：待审校或待用户确认的候选交付。
- `output/final/`：只保存通过最终交付门禁的文件。
- `output/acceptance/`：质量报告、验收记录、文件哈希和交付清单。
- `try/`：一次性试验、临时脚本和可清理产物。

### 6.2 工作流账本

```text
work/workflow/
├─ plan.yaml
├─ state.json
├─ session-map.json
├─ decisions.jsonl
├─ artifact-index.jsonl
└─ runs/
```

- `plan.yaml` 是已确认 DAG 的人机共享投影。
- `state.json` 是可重建的当前状态快照。
- `session-map.json` 关联 Harness Session/Fork 与任务、阶段和运行。
- `decisions.jsonl` 记录方案、口径、偏离和审批决策。
- `artifact-index.jsonl` 记录文件角色、版本、哈希、来源和验收状态。
- Harness Session Event Log 是运行事实来源；本目录是业务可读投影，两者必须通过稳定 ID 关联。

### 6.3 多任务与归档

- 每个综合需求对应一个独立任务目录；一个任务内部允许任意数量和任意能力域的阶段。
- `doc/任务索引.md` 从非归档任务的 README 和工作流状态同步。
- 已结束任务整体移入 `tasks/归档库/`；归档容器不创建自身的任务骨架。
- 返工时新建任务并引用所需归档材料，不直接改写归档原件。

## 7. 统一工作流与数据流

```text
创建任务
→ 读取 input/
→ 需求澄清与材料盘点
→ 可选参考论文蒸馏
→ 生成阶段 DAG
→ 用户确认分析方案
→ 循环执行阶段
   ├─ 检查前置条件
   ├─ 加载阶段 Skills
   ├─ 申请工具权限
   ├─ 执行采集/处理/分析/写作
   ├─ 验证阶段结果
   ├─ 写入证据与事件
   └─ 重新评估后续 DAG
→ 生成 candidate 与 manifest
→ 独立 validation operation 验证
→ 独立 Review Agent 验收
→ 用户确认同一 run/manifest
→ Harness 发布工具原子写入 final
```

每个阶段必须声明：阶段 ID、目标、能力域、依赖、输入、预期输出、所需 Skills、工具/Worker 接口、风险等级、审批要求、自动测试、人工检查和完成条件。

同一任务可形成类似以下组合：

```text
S001 需求与变量确认
→ S002 公开数据采集
→ S003 数据质量与清洗
→ S004 问卷统计
→ S005 面板计量补充
→ S006 企业指标解释
→ S007 候选报告生产（delivery.package）
→ S008 独立交付验证（validation.verify）
→ S009 最终发布（delivery.publish）
```

工作流路由以 `capability/operation` 为节点身份，而不是仅以 capability 为节点身份；因此同一任务允许 delivery capability 在候选生产和最终发布两个阶段分别出现。最终发布操作只接受绑定候选 manifest 的验证结果，不能从分析结果或候选文件直接跳转。

### 7.1 计划变更

非业务性调整，例如临时文件、缓存位置和不改变方法的重试，可自动执行并留痕。

出现以下变化时必须展示计划差异并重新审批：

- 新增或删除数据源
- 改变清洗、统计、计量方法
- 改变关键变量、样本范围或缺失值规则
- 增加外部访问或高风险操作
- 改变交付物、口径或验收标准

### 7.2 数据分析事件

产品定义以下领域事件，并通过 Adapter 映射至 Harness Event System：

```text
da/task-created
da/requirements-confirmed
da/plan-created
da/plan-approved
da/stage-started
da/stage-completed
da/stage-blocked
da/plan-revised
da/deliverable-reviewed
da/deliverable-approved
```

事件名称和 Payload Schema 版本化；任何模型可见的业务事实必须能从 Session Log 与任务投影重建。

## 8. 内置核心 Skills

核心 Skills 随产品安装、锁定自身版本，并纳入正式测试。产品跟随最新 Harness，不等于让核心 Skills 浮动失控。

| Skill | 职责 |
| --- | --- |
| `task-workspace` | 创建多任务工作区、任务索引、归档和恢复 |
| `requirement-plan` | 生成需求清单、需求解析、阶段计划和验收标准 |
| `adaptive-analysis-workflow` | 把综合需求编译为阶段 DAG，管理跨能力切换和计划变更 |
| `data-analysis-customer-service` | 根据用户水平自适应澄清、解释、进度和交付话术 |
| `reference-paper-distillation` | 对用户明确指定的论文执行蒸馏门禁 |
| `data-quality-provenance` | 数据质量、字段口径、来源、版本和哈希追踪 |
| `workspace-scraping` | 变量确认、采集任务、来源分级、去重、核验和脱敏交付 |
| `web-scraping` | 静态/动态/分页/批量抓取、限速、重试、断点续跑和网页快照 |
| `statistical-analysis` | 描述、前提检查、差异检验、相关、回归、效应量等 |
| `econometrics-analysis` | 面板、DID、时序、稳健性与模型诊断 |
| `enterprise-analysis` | 数据整合、指标体系、KPI、周期分析和业务解释 |
| `deliverable-production` | 图表、三线表、DOCX、XLSX、PDF 和复现附件 |
| `delivery-validation` | 数值一致性、敏感信息、文件可读性和最终交付门禁 |

### 8.1 Skill 分层

- **内置核心 Skills**：产品完成基础任务所必需，项目自维护或在许可证允许时合规内置。
- **按需 Skill Packs**：文档处理、搜索采集、科研写作、桌面桥接等能力按阶段加载。
- **外部扩展 Skills**：用户自行安装，必须声明来源、版本、许可证、权限和数据访问范围。

`workspace-scraping` 负责采集编排和治理，`web-scraping` 负责实际爬虫执行，`multi-search-engine` 负责来源发现，登录态连接器单独授权。三者不得混为一个无限权限工具。

### 8.2 Skill 加载与记录

Agent 平时只读取 Skill 元数据；进入具体阶段时才加载完整 SKILL.md 和必要 references/scripts。每次激活记录：

- Skill 名称、版本、来源和内容哈希
- 触发理由和阶段 ID
- 工具权限与 Worker 调用
- 输入、输出和证据路径
- 降级、冲突和人工确认

缺少 Skill、依赖或权限时，阶段必须进入 `blocked`，说明最少解除条件，不得静默跳过。

### 8.3 决策优先级

不可覆盖的产品安全、隐私、权限和分析诚信规则优先；在合法任务内采用：

`用户明确需求 > 当前真实数据与方法适用性 > 已确认项目决策 > 参考论文 > Skill 默认经验`

## 9. 首版综合能力

### 9.1 数据发现与采集

- 变量确认和数据需求表
- 多搜索引擎来源发现
- 静态页、动态页、分页和批量爬取
- API、网页表格和公开附件采集
- 来源等级、口径、采集时间和证据快照
- 去重、冲突值保留和建议默认值
- 目标/规划值对应的实际完成证据追踪
- 断点续跑、失败清单和脱敏导出

### 9.2 数据准备与质量

- CSV、XLSX、JSON 和常见统计数据格式导入
- 字段类型、编码、单位和变量字典
- 缺失、重复、异常值和逻辑冲突诊断
- 数据合并、筛选、重塑、派生变量和标准化
- 清洗前后数量核对与可逆变换记录
- 数据质量报告和来源血缘

### 9.3 问卷与通用统计

- 描述统计和分布检查
- 信度、KMO/Bartlett 与基础效度分析
- 正态性、方差齐性等方法前提检查
- 两组和多组差异检验及非参数替代
- 相关、线性/多元回归、效应量和置信区间
- 交叉表、常用统计图和三线表
- 方法说明、结果解释和 DOCX 报告

### 9.4 计量与时序

- OLS 与常用诊断
- 面板固定效应、随机效应和模型选择
- DID、平行趋势和事件研究
- 工具变量/2SLS
- 稳健性、异质性和敏感性分析
- 单位根、协整、ARIMA、VAR 和常见波动率模型
- 模型表、诊断图、代码和可复算结果

### 9.5 企业数据分析

- 多表合并、周期数据整理和模板化清洗
- 指标定义、KPI、同比、环比、结构和趋势
- 分组、区域、产品、渠道和人员维度分析
- 异常波动定位及有证据的业务解释
- 周报、月报、经营分析和可复算 Excel
- 图表、管理摘要、风险和行动建议

### 9.6 综合交付

- DOCX、XLSX、PDF、PNG/SVG/HTML 和代码附件
- 候选版、最终版和历史版本隔离
- 统计数值、图表、正文和附件一致性检查
- 敏感信息、本地路径、凭据和内部备注扫描
- 最终交付清单、文件哈希、复现命令和限制说明

首版覆盖上述常见任务，不承诺覆盖所有专业模型。超出能力目录时必须明确降级、安装受控 Skill 或转人工，不得自行编造方法和结论。

## 10. 原有功能迁移映射

| 原有能力 | 新实现 |
| --- | --- |
| Project 项目管理 | 多任务工作区、任务索引和任务工具 |
| 客服/专业双模式 | 单一自适应 Agent |
| Conversation 与分支聊天 | Harness Session、Fork、Resume |
| LangGraph 会话图 | Adaptive Workflow Core 阶段 DAG |
| LiteLLM/BYOK | Harness LLM Adapter；DeepSeek 默认、Provider 可替换 |
| 文件 API | 任务目录契约与 Harness Filesystem Tools |
| Python 单元格执行 | Harness Tool + Sandbox + Python Worker |
| 问卷统计 API | `statistical-analysis` Skill + Python Worker |
| 图表面板 | PNG/SVG/HTML 产物，由官方 Harness UI 或文件系统查看 |
| DeliverableVersion | `artifact-index.jsonl`、版本化文件名、运行 ID 和 SHA-256 |
| AuditLog | Harness Session Events + 任务证据账本 |
| UsageLog | Harness Telemetry + 本地任务用量记录 |
| Guardrails | Policy Plugin + 核心 Skills + 三道门禁 |
| 注册、订阅、配额、Studio | 删除，不迁移 |
| 自研 Next.js/FastAPI 入口 | 删除，由官方 Web/Headless 与本地 Worker 替代 |

不重建自定义数据仪表盘。图表作为正式分析产物保留，并可由官方 Harness UI 以内嵌附件或链接展示。

## 11. 三道门禁与失败恢复

### 11.1 门禁

1. **方案门禁**：需求、输入、方法、阶段 DAG 和验收标准确认后才可正式执行。
2. **风险门禁**：联网、登录态访问、批量采集、外部代码、删除、覆盖和越出任务目录等操作单独审批。
3. **交付门禁**：候选结果通过自动检查和独立 Review Agent 验收后，由用户确认进入 `output/final/`。

### 11.2 失败恢复

- 每次运行使用唯一 `run_id`，先写临时位置，校验后原子发布。
- 原始输入、既有最终交付和历史运行不得覆盖。
- 可恢复错误按阶段配置有限重试，每次尝试单独留痕。
- 缺少材料、Skill、依赖或权限时标记 `blocked`。
- 方法前提不满足时返回计划阶段，给出替代方法并重新确认。
- 网络或爬虫中断时保留来源、快照和失败清单，不把部分数据声明为完整。
- Worker 崩溃或输出校验失败时，不发布候选产物。
- 用户取消后写入取消事件；恢复时从最后通过验收的阶段继续。
- 同一阶段重跑生成新版本，旧版本继续可追溯。

## 12. 安全、隐私与分析诚信

### 12.1 数据与凭据

- 用户材料默认只存本地任务目录。
- API Key 由 Harness Credential Service 或操作系统安全存储管理，不写入任务、日志或 Git。
- 源码仓库维护 `.env.example`；真实 `.env` 是 Git 忽略的真账本。
- 完整数据集优先由本地 Worker 计算，只向模型提供必要字段说明、统计摘要和脱敏样本。
- 向外部模型或网站发送数据前执行最小化和敏感信息检查。
- 本地用量账本默认开启；额外产品遥测默认关闭。

### 12.2 执行隔离

- 文件工具默认只访问当前任务目录。
- Python Worker 使用独立运行目录，并限制时间、内存、输出和子进程。
- Worker 默认断网；采集阶段通过专用网络能力和审批开放。
- 生成文件先进入运行临时目录，校验后原子发布。
- Windows 普通进程和 `python -I` 不宣称为强沙箱；不可信代码必须启用容器/WSL2 隔离，否则明确标记为仅限可信本地任务。

### 12.3 爬虫边界

- 只访问公开、合法或用户明确拥有访问权的数据源。
- 禁止绕过登录、验证码、付费墙和权限控制。
- 设置域名级限速、并发、重试和最大下载体积。
- 保存 URL、时间、响应状态、内容哈希和必要快照。
- 登录态连接器与公开网页采集分开授权。
- 数据不完整、口径冲突或来源失效时保留失败项，不补造数据。

### 12.4 分析诚信

- 不伪造数据、来源、显著性、模型效果或完成状态。
- 不为凑 P 值、构成比或效应量定向改数据。
- 不把前提不满足的结果包装为有效结论。
- 不把相关表述为因果。
- 提供敏感性分析、功效分析、补充数据或调整问题等合规替代。

### 12.5 供应链

- 内置和可选 Skills 记录来源、许可证、版本和 SHA-256。
- 项目自维护 Skills 可直接纳入；外部 Skills 仅在许可证允许时分发。
- 不适合直接分发的能力由项目原创重写，或由用户自行安装。
- 发布包生成依赖清单、来源清单和许可证清单；缺失或冲突时阻止发布。

## 13. Harness 多版本兼容策略

- 默认安装和更新通道跟随 DeepSeek Harness 最新版。
- Harness Adapter 至少覆盖当前版、前两个可用版本，并对上游开发版进行定期预检。
- 运行时使用能力探测选择适配器，不只比较版本号。
- CI 对兼容矩阵运行配置、事件、工具、Session、Fork、权限、官方 Web 与 Headless 契约测试。
- 每次任务记录实际解析到的 Harness 版本、提交和插件哈希，保证复现。
- 安装器保留最近两个已验证版本的回退信息和缓存。
- 未知不兼容版本由 `doctor` 阻断或进入受限模式；受限模式必须显式列出不可用能力。
- 不维护长期上游 Fork；临时补丁记录原因、适用版本、回退条件和上游跟踪地址。

## 14. 测试与验收

### 14.1 测试入口

实施完成后统一提供：

```powershell
pnpm test
pnpm test:skills
pnpm test:compat
pnpm test:e2e:headless
pnpm test:e2e:web
python -m pytest python/tests -q
powershell -File scripts/acceptance.ps1
```

### 14.2 离线与真实 API 测试边界

- 单元测试、Schema、Workflow 和纯逻辑测试使用确定性 Fake Provider，不产生外部调用。
- 真实模型集成、流式响应、工具调用、跨阶段工作流和正式端到端验收开始前，必须先通知用户配置专用 DeepSeek 测试 API。
- 用户在本地 Harness 测试凭据或 Git 忽略的真实配置中设置 Key；不得在聊天、文档、日志或命令回显中传递真实值。
- 先运行最小预检，确认模型、流式输出、工具调用和用量读取，再运行正式测试。
- 没有测试 API 时，真实验收结论只能是“阻塞”或“未执行”；不得用 Fake Provider 结果冒充真实通过。
- 完整 Web 验收经用户明确授权，可使用 `D:\1Folder\数据分析工作区` 中一个通过隐私预检的归档真实项目；只读复制 `input/` 初始文件与聊天记录到隔离任务，禁止修改原归档或把私有材料写入 Git。
- 真实项目由官方 Web 配置 Harness 实际支持的 DeepSeek Flash 模型完成；模型的真实标识通过 Provider/Doctor 回读，不在设计文档硬编码可能漂移的别名。

### 14.3 已确认验收项

1. **安装与多版本兼容，L2**：最新版可安装启动；兼容矩阵通过；未知版本被 `doctor` 明确处理。
2. **多任务工作区，L2**：两个任务的 input/work/output/try 隔离、索引、归档和恢复正确。
3. **统一跨域工作流，L2**：综合需求至少跨越三个能力域，阶段切换和计划差异可追溯。
4. **核心 Skills，L2**：核心 Skills 可发现、按需加载并留痕；缺依赖时正确阻塞。
5. **爬虫与来源证据，L3**：静态、动态、分页、限速、重试、恢复、快照和冲突值保留通过；未授权访问被拒绝。
6. **分析与交付，L2**：固定样例覆盖问卷、计量时序和企业分析；结果对齐可信基线，交付物可打开、可复算。
7. **三道门禁与失败恢复，L3**：方案、风险、交付门禁和崩溃、取消、重跑语义正确。
8. **安全与隐私，L3**：路径、网络、凭据、敏感信息、临时文件和 Windows 执行隔离边界正确。
9. **Legacy 删除与功能保持，L2**：Web/FastAPI/SaaS 模块移除，保留功能可从 Harness 新入口完成。
10. **真实归档项目完整旅程，L3**：官方 Web 使用 DeepSeek Flash，仅依据归档 `input/` 初始文件与聊天记录恢复需求，跨至少三个阶段完成候选、独立验证和批准后 final；运行结束后源归档清单与哈希不变，独立验收方再对照原项目证据评分。

### 14.4 验收文档

```text
doc/验收/模块/
├─ 验收-Harness适配层.md
├─ 验收-多任务工作区.md
├─ 验收-统一工作流.md
├─ 验收-核心Skills.md
├─ 验收-爬虫采集.md
├─ 验收-Python分析Worker.md
└─ 验收-交付与安全.md
```

综合旅程维护在 `doc/验收/跨模块/验收-综合数据分析完整旅程.md`。每个代码子任务先运行局部快速测试，再由独立子 Agent 做直接影响范围的局部验收；完整交付后由新的独立子 Agent 执行一次正式总验收。

## 15. 迁移里程碑

### M0：产品与计划文档

- 取消旧 Web 产品设计。
- 写入本 DeepSeek Harness 产品设计。
- 用户书面审阅本设计后，建立总迁移路线图和分阶段实施计划。
- 更新进展记录并完成文档自审。

### M1：Harness 基础与 Legacy 移除

- 建立 Profile、Bundle、Adapter、兼容矩阵和 `doctor`。
- 抽取需要保留的 Python 分析逻辑。
- 删除 `apps/web`、FastAPI 服务入口、账号、订阅、配额和 Studio。
- 建立多任务工作区初始化、索引和恢复。

### M2：工作流与内置核心 Skills

- 实现 Adaptive Workflow Core、DAG、领域事件和三道门禁。
- 迁移并补齐核心 Skills，包括 `web-scraping`。
- 建立 Skill 来源、版本、权限和按需加载机制。

### M3：综合分析能力

- 接入采集、数据质量、问卷统计、计量时序、企业分析和综合交付。
- 支持跨能力切换、局部重跑、计划变更和恢复。
- 建立固定测试数据和可信结果基线。

### M4：真实 DeepSeek 集成

- 请求用户配置专用测试 API。
- 验证最新 Harness 和兼容版本。
- 从官方 Headless 与 Web 入口运行真实综合任务。
- 验证流式响应、工具、审批、Session、Fork 和恢复。

### M5：正式验收与打包

- Windows 11 完整验收，Linux 自动兼容测试。
- 独立子 Agent 执行正式验收。
- 生成 Profile Bundle、Python Worker、初始化命令、依赖和许可证清单。

## 16. 文档治理

书面设计批准后创建：

```text
doc/计划/
├─ 2026-08-16-DeepSeek-Harness工作流改造总计划.md
├─ 2026-08-16-M1-Harness基础与Legacy移除.md
├─ 2026-08-16-M2-统一工作流与核心Skills.md
├─ 2026-08-16-M3-综合分析能力迁移.md
└─ 2026-08-16-M4-M5真实集成验收与打包.md
```

历史 M1-a 至 M1-f 文档继续保留在 `doc/归档/`，只作为旧实现证据，不再作为当前产品依据。实施阶段同步更新 README、模块验收、跨模块验收、进展记录和环境变量说明。

## 17. 已确认决策

| 决策点 | 结论 |
| --- | --- |
| Agent 框架 | DeepSeek 官方 DeepSeek Harness |
| 产品入口 | 官方 Web + Headless 双入口 |
| 产品形态 | 可安装 DSH Profile Bundle |
| 部署 | 本地单用户优先 |
| 平台 | Windows 11 正式支持，Linux 自动兼容测试 |
| 工作区 | 根工作区管理多个独立任务，任务内多阶段 |
| 工作流 | 单一自适应 Agent + 阶段 DAG + 可插拔能力域 |
| 交互模式 | 取消客服/专业双模式，由 Agent 自适应 |
| 执行内核 | Harness TypeScript 插件 + 本地 Python Worker |
| 状态账本 | 工作区文件 + Harness Session Event Log |
| Skills | 核心内置、按需加载、外部受控扩展 |
| 爬虫 | `workspace-scraping` 编排 + `web-scraping` 执行 |
| 人工确认 | 方案、风险、交付三道门禁 |
| 模型 | DeepSeek 默认，Provider 可替换 |
| Harness 版本 | 默认跟随最新版，多版本 Adapter 兼容和回退 |
| 原有功能 | 保留业务、执行、会话、文件、交付和审计能力 |
| 删除范围 | 自研 Web、FastAPI 服务入口、账号/订阅/配额/Studio |
| 测试 API | 真实测试前由用户本地配置专用 DeepSeek API |
| 发布门禁 | 真实模型 E2E、安全验收、独立总验收全部通过 |
