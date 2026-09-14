---
name: statistical-analysis
description: Use when descriptive, survey, group-comparison, correlation, regression, or factor analysis needs auditable method selection and complete uncertainty reporting.
whenToUse: Use when an approved statistics stage has quality-checked inputs and defined outcomes, predictors, groups, and acceptance criteria.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Statistical Analysis

## Analysis Contract

执行前确认研究问题、设计、分析单位、变量角色/尺度、分组独立性、缺失规则、主要/次要结局和多重比较方案。输入必须引用质量报告及 SHA-256。

## Worker Operations

- `statistics.survey.analyze`：问卷信度、描述、组间、相关、回归与报告链。
- `statistics.descriptive`：样本量、缺失和分布摘要。
- `statistics.group_compare`：独立/配对组比较与效应量。
- `statistics.correlation`：Pearson/Spearman 等相关与区间。
- `statistics.regression`：回归估计、诊断和影响点。
- `statistics.frequency`：分类频数、明确分母的构成比与缺失数。
- `statistics.contingency`：分类列联表、Pearson 卡方、稀疏 2×2 Fisher 和可选 Holm 校正。
- `statistics.logistic`：二元 Logistic 回归、显式正类和参考组、OR/区间及可估性诊断。
- `statistics.factor_diagnostics`：KMO、Bartlett、维度与载荷诊断。

方法和参数写入 WorkerRequest；只使用 WorkerResponse artifact 中的数值，不在对话中手算或补造。

`statistics.descriptive` 的 parameters 为 `{"fields":["真实数值列名"]}`，输入仍是原始 CSV/XLSX 表格（不是 quality-report.json）。列名与类型从 quality.profile 产物读取；结果为 statistics artifact，后续可通过 read 读取核对。`statistics.regression` 使用 `{"dependent":"结局列","predictors":["预测列"]}`，保持线性回归；二元结局使用单独的 `statistics.logistic`。未知参数不猜测、不编造 operation 名称；未支持的需求必须明确记录。

分类参数：frequency 使用 `{"fields":["分类列"],"denominator":"all"}`，all 分母包括缺失，valid 分母仅非缺失且缺失行比例留空。contingency 使用 `{"dependent":"结局列","predictors":["分类预测列"],"method":"auto","adjustment":"none"}`，每个比较使用该对变量的完整案例；auto 在稀疏 2×2 时使用 Fisher，其他表使用无连续性校正的 Pearson 卡方，稀疏大表明确警告。可选 adjustment=holm；多次未校正比较标记探索性，不能筛掉不显著结果。

Logistic 参数为 `{"dependent":"二元结局列","positive":1,"predictors":["数值预测列","分类预测列"],"categorical":{"分类预测列":"参考类别"}}`。positive 必填，categorical 的键必须已列在 predictors 中；未声明为分类的预测变量必须数值可解析。数字类别 1 与文本代码 "1" 对齐，"01" 保持独立代码；结果记录编码和完整案例损失。带截距 MLE 在秩亏、完全/准完全分离或未收敛时失败，不可当成成功估计；不得以改变原始数据或改用线性回归绕过。单因素筛选后模型属于数据驱动探索，须交代筛选规则及其不确定性。

## Method and Reporting

Worker 的 capability 使用 `statistics`，outputDir 必须在 `work/stages/` 下；描述统计固定输出 `statistics-result.json`（mediaType `application/vnd.da.statistics+json`）。结果的 `fields` 是记录列表，列为 `field/count/mean/std/min/max/skew/kurtosis`；后续 delivery.package 使用 table section 呈现这些字段，不能用空 narrative 代替统计表。

分类与 Logistic 同样输出 statistics-result.json，表格使用其 `rows`。frequency 列为 field/category/missing/count/percent/denominator/n_valid/n_total；contingency 为 field/category/n/method/statistic/df/p_value/adjusted_p_value/cramers_v，以及 group_0/count_0/group_percent_0、group_1/count_1/group_percent_1 等（按输出实际类别数量取列，group_percent 分母为相应结局组人数）；详细期望数位于 tests。Logistic 表列为 term/field/level/reference/coefficient/standard_error/z/p_value/odds_ratio/ci_lower/ci_upper；样本量和编码在标量及 categorical_encoding 中。报告章节可引用实际标量作 narrative，表格只引用返回的 rows 字段。

先做前提/假设检查，再按设计选择参数、非参数或稳健方法。前提失败不等于自动换方法：说明失败指标、替代 estimand 和解释差异。多指标分析执行预定校正或明确探索性状态。

每个结果完整报告有效 n、描述统计、检验/模型、统计量、自由度（适用时）、精确 p、效应量、置信区间、诊断、校正和敏感性分析。不得隐藏不显著结果、定向调整 p 值或保证预期结论。

观察性相关/回归不得宣称因果；只有设计和识别假设支持时，才按相应因果/计量 Skill 解释。

## Blocking Conditions

分析单位、结局/分组定义、关键口径、独立性或样本匹配不明时 `blocked`。样本不足则报告可估范围/功效和不确定性，不用伪造数据补齐。

选择矩阵见 `references/method-selection.md`。
