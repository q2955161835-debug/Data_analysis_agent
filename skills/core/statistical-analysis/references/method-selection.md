# Statistical method selection

方法选择必须同时比较参数、非参数、稳健方案，不能仅凭正态检验 p 值决定。

| 问题 | 检查 | 候选方法 | 最低报告 |
| --- | --- | --- | --- |
| 两独立组 | 独立、分布、方差、离群 | Welch t / permutation / rank / robust | 差异、效应量、CI、p |
| 配对数据 | 配对键、差值分布 | paired t / permutation / signed-rank | 配对 n、差异 CI |
| 多组 | 独立、方差、分布 | Welch ANOVA / permutation / rank | omnibus + 校正后比较 |
| 相关 | 尺度、非线性、离群 | Pearson / Spearman / robust | r/rho、CI、n |
| 回归 | 线性、独立、异方差、共线、影响点 | OLS + robust SE / GLM / robust or quantile | 系数、SE、CI、诊断 |
| 分类构成 | 缺失、分母、类别定义 | frequency | 原始 n、分母、缺失与百分比 |
| 分类关联 | 独立样本、期望数、比较 family | Pearson chi-square / 2×2 Fisher | 计数、期望数、方法、Cramer's V、原始/校正 p |
| 二元结局 | 正类、参考组、完整案例、共线、完全/准完全分离 | binary logistic MLE | OR、CI、p、n、缺失损失、可估性诊断 |

样本量与功效：报告有效 n、缺失损失、可检测效应或区间宽度。事后功效不能替代效应量与置信区间；小样本优先透明不确定性和重采样方法。

多重比较预先定义 family；选择 Holm、BH/FDR 等方法并报告原始和校正结果。探索性分析明确标记，不选择性删除不显著结果。

当前 Worker 的 contingency 仅内置 none/Holm 校正，Fisher 仅支持 2×2；表格稀疏时须保留诊断，不能把渐近结果当成精确检验。Logistic 无自动正则化或 Firth 替代；有限 MLE 不存在时明确失败。

接口和方法限制参考 [SciPy chi2_contingency](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.chi2_contingency.html)、[Fisher](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.fisher_exact.html)、[statsmodels Logit](https://www.statsmodels.org/stable/generated/statsmodels.discrete.discrete_model.Logit.html) 及 [拟合陷阱](https://www.statsmodels.org/stable/pitfalls.html)。
