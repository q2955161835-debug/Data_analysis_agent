---
name: reference-paper-distillation
description: Use when the user has explicitly specified a paper or method source whose claims, assumptions, and transfer limits must be distilled.
whenToUse: Use when a named title, DOI, URL, or local paper path is available for evidence-bound method review.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [artifact_read]
  riskClasses: [read]
---

# Reference Paper Distillation

## Activation Gate

只有用户明确指定论文或方法来源时激活。有效定位包括标题、DOI、URL 或本地路径；“找一篇经典论文”只进入来源发现和候选确认，未指定目标论文时保持 `blocked`，不得假装已经蒸馏。

读取前记录来源、获取时间、版本和文件 SHA-256。无法取得全文时明确材料仅为摘要/元数据，不补写正文细节。

## Distillation Contract

按下列结构输出：

1. 研究问题、estimand、数据与研究设计。
2. 方法步骤、识别/统计假设和作者实际检验。
3. 主要发现及其章节、页码、表格或图定位。
4. 作者声明的限制与本文未覆盖的问题。
5. 迁移到本任务所需的 transfer conditions。
6. 当前数据已满足、未验证和不满足的条件，以及对应验证计划。

论文证据与当前数据证据必须分栏。论文只能证明其研究设定中的结果；不得据此声称方法对当前数据“一定有效”，也不得把论文建议写成本项目已完成结论。

## Common Mistakes

- 根据标题或摘要补全方法细节：全文缺失时应阻塞具体蒸馏。
- 用高引用量代替适用性：仍需比较样本、处理机制、时间和结果口径。
- 只复述结论：必须包含假设、限制、证据定位和迁移验证。

证据层级和输出表见 `references/evidence-boundary.md`。
