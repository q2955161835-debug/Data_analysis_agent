# Statistical method selection

方法选择必须同时比较参数、非参数、稳健方案，不能仅凭正态检验 p 值决定。

| 问题 | 检查 | 候选方法 | 最低报告 |
| --- | --- | --- | --- |
| 两独立组 | 独立、分布、方差、离群 | Welch t / permutation / rank / robust | 差异、效应量、CI、p |
| 配对数据 | 配对键、差值分布 | paired t / permutation / signed-rank | 配对 n、差异 CI |
| 多组 | 独立、方差、分布 | Welch ANOVA / permutation / rank | omnibus + 校正后比较 |
| 相关 | 尺度、非线性、离群 | Pearson / Spearman / robust | r/rho、CI、n |
| 回归 | 线性、独立、异方差、共线、影响点 | OLS + robust SE / GLM / robust or quantile | 系数、SE、CI、诊断 |

样本量与功效：报告有效 n、缺失损失、可检测效应或区间宽度。事后功效不能替代效应量与置信区间；小样本优先透明不确定性和重采样方法。

多重比较预先定义 family；选择 Holm、BH/FDR 等方法并报告原始和校正结果。探索性分析明确标记，不选择性删除不显著结果。
