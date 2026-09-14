# Econometrics diagnostics

| 设计 | 核心假设 | 最低诊断 | 稳健性/失败处理 |
| --- | --- | --- | --- |
| Panel | 条件外生、误差结构合理 | 自相关、异方差、截面相关、影响点 | 聚类/Driscoll-Kraay、替代 FE、规格账本 |
| DID | 平行趋势、无提前反应、同期冲击可区分 | 事件研究 lead、处理时点、组别权重 | 分批处理估计、窗口、placebo/安慰剂、排除同期政策 |
| IV | relevance、排除限制、独立性、单调性（适用时） | 第一阶段、弱工具统计、过度识别（仅适用时） | 替代工具、弱工具稳健区间；排除限制不能仅靠统计检验证明 |
| Time series | 平稳/协整结构、动态规格合理 | 单位根、残差自相关、异方差、结构突变 | 差分/协整、滞后敏感性、滚动/留出验证 |

分批 DID 不把默认 TWFE 系数当唯一 estimand；说明 cohort/time effects 和聚合权重。IV 报告第一阶段方向、强度与样本变化。时序预测区分样本内拟合和样本外表现。

每个规格记录 formula、sampleSha256、rows、time range、fixed effects、cluster、weights、software version、output artifact。相互冲突的稳健结果全部保留并解释，不选取最显著者。
