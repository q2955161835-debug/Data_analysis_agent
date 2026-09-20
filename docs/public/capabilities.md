# 能力与 Operations 参考

本文按当前 Profile operation catalog 和 Python Worker 注册表说明可调用能力。计划中的每个阶段都必须声明 capability、operation、输入、输出、风险、所需 Skill 和验收条件；未注册的 operation 不会被当作可执行能力。

## 采集与来源

| Operation | 用途 | 关键约束 | 主要输出 |
| --- | --- | --- | --- |
| `acquisition.http_table` | 从受批准的 HTTP 表格、CSV、JSON 或 HTML 来源提取结构化记录 | 明确 URL、字段、允许主机、请求与响应预算 | 结构化记录、来源账本、原始快照 |
| `acquisition.crawl` | 静态或可选浏览器模式的分页/批量采集 | URL 1–100 个，页数 1–100，请求速率 1–60/分钟；跨主机重定向、登录态和新增权限需重新授权 | records、sources、HTML 快照、checkpoint |

采集会记录 URL、时间、状态、重试、内容 SHA-256、覆盖率和失败项。验证码不会被绕过；缺少可选浏览器依赖时动态页面采集应明确阻塞。

## 数据质量与版本

| Operation | 用途 | 支持范围 |
| --- | --- | --- |
| `quality.profile` | 读取单个 CSV/XLSX 的 schema、类型、缺失、重复、范围与规则结果 | 可显式声明字段，或用 `inferFields` 推断实际表头和类型；推断不等于验证既有 schema |
| `quality.clean` | 在 `work/` 中生成派生数据版本 | `trim_text`、`map_values`、`parse_date`、`impute`、`drop_exact_duplicates`；填补和去重要求批准引用 |

`input/` 原件不被覆盖。质量事实与处置决定分开保存；不明单位、主键冲突或不可逆编码问题会阻塞后续分析。

## 统计分析

| Operation | 当前实现 |
| --- | --- |
| `statistics.survey.analyze` | 问卷信度、描述、组间、相关、回归与报告链；`survey.analyze` 为兼容别名 |
| `statistics.descriptive` | 有效数、均值、标准差、最小/最大、偏度和峰度 |
| `statistics.group_compare` | 自动或显式选择 t、Welch、Mann–Whitney、ANOVA、Kruskal；报告效应量与前提 |
| `statistics.correlation` | Pearson、Spearman、Kendall 相关与区间 |
| `statistics.regression` | 线性回归、诊断与影响点 |
| `statistics.frequency` | 分类频数、缺失数和显式 `all`/`valid` 分母 |
| `statistics.contingency` | Pearson 卡方、稀疏 2×2 Fisher、可选 Holm 校正、Cramér's V |
| `statistics.logistic` | 二元 Logistic、显式正类和参考组、OR、区间、秩亏/分离/收敛诊断 |
| `statistics.factor_diagnostics` | 至少三个条目的 KMO、Bartlett、维度与载荷诊断 |

分析前需要研究问题、分析单位、变量角色、缺失规则、主要/次要结局和多重比较方案。结果应完整报告有效样本、估计、区间、诊断、校正和敏感性，不筛掉“不显著”结果。普通相关与回归只支持关联解释。

## 计量与因果边界

| Operation | 当前实现 |
| --- | --- |
| `econometrics.panel` | pooled、个体、时间或双向效应；非稳健、稳健或按个体/时间聚类协方差 |
| `econometrics.did` | 单期/分批 DID、事件研究和动态效应 |
| `econometrics.iv` | 第一阶段、2SLS、弱工具和识别诊断 |
| `econometrics.timeseries` | ARIMA/ETS、平稳性与滞后诊断，预测期 1–365 |

估计对象、比较组、处理时点、窗口、固定效应、标准误和稳健规格必须先写入计划。平行趋势、排除限制、工具相关性、稳定性或关键无混杂条件没有支持时，不作因果结论。

## 企业分析

| Operation | 当前实现 |
| --- | --- |
| `enterprise.kpi` | 版本化指标定义；sum、mean、count、nunique、ratio；支持日/周/月/季/年粒度 |
| `enterprise.cohort` | 按稳定实体、进入日期、活动日期和周期分析留存/转化与可选漏斗 |
| `enterprise.variance` | 预算、上期或 benchmark 对比及结构贡献分解 |

指标先建立 numerator、denominator、grain、单位和窗口契约。多来源口径冲突会保留候选定义及其影响，由业务 owner 决定；缺失值不会被静默当作零。

## 报告、验证与发布

| Operation | 边界 |
| --- | --- |
| `delivery.package` | 从带哈希的分析 artifact 生成 DOCX、XLSX、PDF、PNG 候选与 manifest；正文数值通过 JSON Pointer 绑定来源 |
| `validation.verify` | 独立读取候选，重算文件哈希和关键数值，检查结构、跨格式一致性、隐私、完整性与最小复现 |
| `delivery.publish` | 仅发布与当前候选 manifest 匹配且最新验证为 passed 的完整 artifact 集 |

生成成功不等于交付完成。候选修订后旧验证失效；验证过程不直接修表，而是返回生产阶段生成新候选。

## Worker 通用契约

Worker 每次读取一个 `WorkerRequest`，包括 `schemaVersion`、`taskRoot`、`stageId`、`runId`、capability、operation、带可选 SHA-256/media type 的 inputs、parameters、相对 outputDir，以及时间、输出字节和内存限制。默认内存上限为 2 GiB，可配置范围为 64 MiB–8 GiB。响应状态为 `ok`、`blocked` 或 `error`，并返回 artifact、警告、错误与耗时/行数指标。

输入和输出路径必须留在 task root 内；Pydantic 参数模型拒绝未知字段。XLSX 在完整解析前经过 ZIP、关系、维度和单元格预算检查。

## 14 个核心 Skills

`task-workspace`、`requirement-plan`、`adaptive-analysis-workflow`、`data-analysis-customer-service`、`reference-paper-distillation`、`data-quality-provenance`、`workspace-scraping`、`web-scraping`、`statistical-analysis`、`econometrics-analysis`、`enterprise-analysis`、`deliverable-production`、`anti-defensive-writing`、`delivery-validation`。

Skills 提供方法与边界，Tools/Worker 提供受控执行与可复算产物。Skill 本身不会扩大数据、网络或写入权限。

## 相关文档

- [科研与商业工作流](workflows.md)
- [架构与信任边界](architecture.md)
- [常见问题](faq.md)
- [项目首页](../../README.md)
