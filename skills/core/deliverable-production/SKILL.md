---
name: deliverable-production
description: Use when validated analysis artifacts must become traceable DOCX, XLSX, PDF, chart, table, or reproducibility candidates.
whenToUse: Use when an approved delivery-production stage has stable source artifacts and an explicit output contract.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Deliverable Production

## Candidate-Only Boundary

本 Skill 通过 `worker_run` 的 `delivery.package` 只生成 `output/candidate/<runId>/`。不得写入 `output/final`，也不调用最终发布工具；验证通过仍需独立 delivery approval。

## Worker Parameters

Worker 的 capability 使用 `delivery`，outputDir 必须为 `output/candidate/<runId>`。对于描述统计，使用 `{"title":"分析报告","formats":["docx"],"planVersion":1,"sections":[{"kind":"table","title":"描述统计","sourceArtifacts":["work/实际统计结果路径.json"],"fields":["field","count","mean","std","min","max"]}]}`。sourceArtifacts 必须对应本次 inputs 中真实 artifact 的 path，保留其 sha256 和非空 mediaType；不要将代码或虚构字段放入 parameters。narrative 的 fields 显示 JSON 顶层标量；分析正文使用下面的 paragraphs。所有数值必须来自输入 artifact。

### 分析正文与数值引用

narrative section 的 `paragraphs` 是段落列表，每段由纯文本片段与来源引用交替组成。例如：

```json
{"kind":"narrative","title":"结果解释","sourceArtifacts":["work/实际回归结果.json"],"paragraphs":[["本次纳入",{"sourceArtifact":"work/实际回归结果.json","locator":"/n_complete"},"份有效记录。结果描述样本关联，不能直接认定因果关系。"],["该变量的估计系数为",{"sourceArtifact":"work/实际回归结果.json","locator":"/rows/0/coefficient"},"，检验结果为",{"sourceArtifact":"work/实际回归结果.json","locator":"/rows/0/p_value"},"。"]]}
```

示例路径及 locator 必须按实际 Worker 输出替换。JSON Pointer 可引用嵌套对象和数组；`/`、`~` 在键中分别转义为 `~1`、`~0`。正文中的阿拉伯数字用来源引用，不能硬填在文本片段里；不要把不存在的数值改写成中文数字绕过核对。引用须是同 section 声明的 JSON 来源中的非空有限标量，不支持表达式、手算或把整张表拼进正文。无需列 fields 时可只提供 paragraphs；至少选择 docx、pdf 或 xlsx。系统统一渲染三种格式并自动生成独立核对用的 claimMap；p_value 使用现有 p 值格式，其余标量保留来源值。文本解释仍须符合实际模型、样本范围及业务限制，数值核对不能替代方法与结论审核。

DOCX 固定名为 `report.docx`，候选清单为 `manifest.json`；不要按报告标题猜文件名。具体 path/hash/mediaType 使用 Worker 返回的 artifact。

图表同样由 `delivery.package` 生成，无需另猜 operation。section 支持 `narrative`、`table`、`chart`、`appendix`；chart 至少提供两个实际字段，如 `{"kind":"chart","title":"类别频数","sourceArtifacts":["work/实际统计结果路径.json"],"fields":["category","count"],"chartType":"bar"}`。分类频数默认柱状图；仅有明确连续或时间顺序时选择 `chartType:"line"`。有序分类用 `categoryOrder` 提供实际类别值的完整排列，不能省略、重复或猜测类别；DOCX、PDF、PNG 和 Excel 使用相同顺序。按实际需要选择 formats 中的 `docx`、`xlsx`、`pdf`、`png`；png 必须配有 chart section。字段、来源路径和计数均须来自已生成的 artifact。

JSON 中的记录表可通过 table/chart/appendix 的 `rowsPointer` 选择，例如列联分析的检验汇总使用 `rowsPointer:"/tests"`，fields 选择 `field/n/statistic/df/p_value/adjusted_p_value/cramers_v`，每个检验对象只有一行。默认的 `/rows` 是按类别展开的频数表，不应把整体检验值按每个类别重复展示或解释为逐类别检验。指针必须指向真实记录列表，不能以它绕过来源或哈希绑定。百分比表须明确分母：全体样本比例和有效回答中的条件比例应分开说明；含唯一编号的全行重复核对不能证明同一受访者没有重复提交。

## Report Writing Pass

撰写或修改报告正文、摘要和结论前，加载 `anti-defensive-writing`，以证据和主要发现开篇，删除无必要的防御性铺垫。保留影响解释的方法限制、样本范围和真实不确定性；不得提高证据强度。润色 paragraphs 时保留 sourceArtifact / locator 引用及 claimMap 数值核对链。

## Input Contract

开始前锁定 RequirementSpec、报告受众/语言/格式、分析 artifact 清单及 SHA-256。每个数值主张、三线表、图表和文字结论必须有 source artifact 与 locator；来源缺失的数字不能靠重新手算或上下文猜测补入。

## Production Set

按需求生成：

- DOCX：结构化标题、三线表、图题/表题、脚注和限制。
- XLSX：明细/摘要/口径/来源工作表，公式或固化值说明。
- PDF：由同一结构化内容渲染，嵌入随包提供的中文字体。
- 图表：绑定数据快照、轴/单位、样本量和可访问说明。
- 复现附件：输入哈希、参数、operation、软件版本和产物索引。

先生成机器可读 claim map，再渲染多格式。跨格式的指标、单位、日期、样本量和舍入规则必须一致。写入采用临时文件加原子改名；修改候选时产生新 version，不覆盖旧版。

## Blocking Conditions

source locator 缺失、口径冲突、artifact 哈希变化、格式生成失败或跨格式数值不一致时保持 `blocked`，输出缺口清单；不能以截止时间为由进入 final。

产物和 claim map 契约见 `references/artifact-contract.md`。
