---
name: deliverable-production
description: Use when validated analysis artifacts must become traceable DOCX, XLSX, PDF, chart, table, or reproducibility candidates.
whenToUse: Use when an approved delivery-production stage has stable source artifacts and an explicit output contract.
metadata:
  version: 1.0.0
  source: adapted
  license: MIT
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Deliverable Production

## Candidate-Only Boundary

本 Skill 通过 `worker_run` 的 `delivery.package` 只生成 `output/candidate/<runId>/`。不得写入 `output/final`，也不调用最终发布工具；验证通过仍需独立 delivery approval。

## Worker Parameters

Worker 的 capability 使用 `delivery`，outputDir 必须为 `output/candidate/<runId>`。对于描述统计，使用 `{"title":"分析报告","formats":["docx"],"planVersion":1,"sections":[{"kind":"table","title":"描述统计","sourceArtifacts":["work/实际统计结果路径.json"],"fields":["field","count","mean","std","min","max"]}]}`。sourceArtifacts 必须对应本次 inputs 中真实 artifact 的 path，保留其 sha256/mediaType；不要将正文、代码或虚构字段放入 parameters。narrative 仅能显示 JSON 顶层标量字段，不能显示嵌套统计列表，空 narrative 会被拒绝。所有数值必须来自输入 artifact。

DOCX 固定名为 `report.docx`，候选清单为 `manifest.json`；不要按报告标题猜文件名。具体 path/hash/mediaType 使用 Worker 返回的 artifact。

## Input Contract

开始前锁定 RequirementSpec、报告受众/语言/格式、分析 artifact 清单及 SHA-256。每个数值主张、三线表、图表和文字结论必须有 source artifact 与 locator；来源缺失的数字不能靠重新手算或上下文猜测补入。

## Production Set

按需求生成：

- DOCX：结构化标题、三线表、图题/表题、脚注和限制。
- XLSX：明细/摘要/口径/来源工作表，公式或固化值说明。
- PDF：由候选文档转换并记录转换器版本。
- 图表：绑定数据快照、轴/单位、样本量和可访问说明。
- 复现附件：输入哈希、参数、operation、软件版本和产物索引。

先生成机器可读 claim map，再渲染多格式。跨格式的指标、单位、日期、样本量和舍入规则必须一致。写入采用临时文件加原子改名；修改候选时产生新 version，不覆盖旧版。

## Blocking Conditions

source locator 缺失、口径冲突、artifact 哈希变化、格式生成失败或跨格式数值不一致时保持 `blocked`，输出缺口清单；不能以截止时间为由进入 final。

产物和 claim map 契约见 `references/artifact-contract.md`。
