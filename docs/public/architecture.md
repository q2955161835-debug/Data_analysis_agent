# 架构与数据流

Data Analysis Agent 把模型判断、方法规则和确定性计算分开。DeepSeek Harness 提供会话、Profile、工具、权限与 Skills 上游运行时；本项目在其上增加稳定适配、版本化工作流、数据分析策略、受约束 Worker 和可验证交付。

## 分层

```text
DeepSeek Harness Web / Headless
              │
     profile-data-analysis
              │
       harness-adapter
              │
  ┌───────────┼────────────┐
workflow-core policies skills-runtime
  └───────────┼────────────┘
              │
       Harness Tools layer
              │
       Python da_worker
              │
 task input/work/output/try
```

- `profile-data-analysis` 装配 Web 或 Headless surface、系统提示、能力目录和 operation catalog。
- `harness-adapter` 隔离上游预发布版本差异，只向本项目暴露稳定桥接接口。
- `workflow-core` 把 RequirementSpec 编译为阶段 DAG，并管理事件投影、恢复、重试、重规划与分叉。
- `policies` 在计划、工具风险和最终交付处执行授权与完整性判断，也约束路径和网络范围。
- `skills-runtime` 校验 13 个 Skills 的名称、来源、许可证、工具依赖、风险类别和目录哈希，再按阶段激活。
- `tools` 提供 `workflow_plan`、`worker_run`、`scraping_run`、`delivery_publish` 等 Harness 工具。
- `da_worker` 只执行注册的分析 operation，并返回带哈希的 artifact 记录。
- `workspace` 与模板维护多任务身份、索引、归档和固定目录边界。

## 数据与状态流

```text
自然语言请求
  → RequirementSpec
  → WorkflowPlan vN
  → plan approval
  → Skill activation + stage run
  → WorkerResponse / workflow events
  → candidate manifest
  → independent validation
  → delivery approval
  → atomic final publication
```

计划是版本化的。每个阶段声明依赖、operation、Skills、输入、输出、风险和验收项。工作流事件采用追加式记录，当前状态由计划与事件重新投影。证据推翻假设时，系统创建新版本和新输出路径，不修改历史运行。

## 工作区边界

| 目录 | 语义 |
| --- | --- |
| `input/` | 原始输入和需求上下文，进入分析后按只读证据处理 |
| `work/` | 计划、事件、来源、质量报告、阶段运行和分析 artifact |
| `output/candidate/` | 待验证的报告、表格、图表和候选 manifest |
| `output/acceptance/` | 绑定候选 manifest 的独立验证结果 |
| `output/final/` | 仅保存最新验证通过且完成交付授权的版本 |
| `try/` | 当前任务的临时运行文件，不作为最终交付 |

任务路径在入口处规范化。Worker 的输入和 outputDir 必须位于 task root，拒绝绝对路径和 `..` 逃逸。每个 artifact 记录相对路径、SHA-256、media type、字节数和创建时间。

## Agent、Skill、Tool 与 Worker 的职责

- Agent 理解需求、选择方法、解释证据、决定阶段切换，并向用户说明不确定性。
- Skill 提供某一领域的执行规则和阻塞条件，不直接扩大权限。
- Tool 连接 Harness 授权、工作流状态和具体执行边界。
- Worker 用严格参数模型运行可复算分析；未知字段、未知 operation 或超出资源/路径限制的请求会失败闭合。

这种分工避免把模型生成的文字直接当作计算结果。报告中的数字必须来自 Worker artifact；多格式正文通过来源引用与 claim map 连接到同一数据。

## 授权与完全访问

普通会话分别处理计划、风险工具和交付授权。官方会话选择“完全访问”后，适配层可以根据实际会话权限自动授权这些步骤，但仍保留版本化计划、风险分类、真实执行、候选验证和发布摘要。文字声称“已授权”不能替代运行时权限。

网络访问、写入、破坏性变换和外部代码属于不同风险类别。跨主机、登录态、Cookie、个人数据或扩大采集字段会改变风险，需要新的计划或授权。

## 资源与失败模型

Worker 请求携带 timeout、最大输出字节和内存限制。默认内存为 2 GiB，允许 64 MiB–8 GiB。Windows 使用 Job Object 限制作业提交内存并回收后代进程；Linux 使用 `RLIMIT_AS`。这些限制保护已注册分析操作，并不构成运行任意不可信代码的通用沙箱。

响应明确区分 `ok`、`blocked` 和 `error`。`blocked` 表示缺数据、口径、权限、依赖或证据，不能被叙述成完成。失败或取消后的新运行使用新 runId；改变参数或范围时使用新 planVersion。

## 上游与第三方归属

DeepSeek Harness / Cordis 是运行时上游，本项目不是其官方替代实现。科学计算和文档层依赖 pandas、SciPy、statsmodels、linearmodels、matplotlib、openpyxl、Pillow、pypdf、python-docx、ReportLab、httpx、selectolax 等组件。随 Worker 提供的中文字体资源保留 OFL-1.1；本版本项目自有核心 Skills 适用根目录许可，第三方组件保留各自许可，历史已授予的许可不追溯撤销。

相关内容：[能力参考](capabilities.md) · [工作流指南](workflows.md) · [常见问题](faq.md)
