# Paper evidence boundary

| 字段 | 内容 |
| --- | --- |
| Paper claim | 只写作者实际陈述或可复核计算 |
| Locator | 章节、页码、表格/图编号；网页材料记录段落锚点 |
| Study scope | 样本、时期、地点、处理、对照、结果变量 |
| Assumptions | 识别假设、统计前提和测量条件 |
| Transfer conditions | 当前任务要迁移该方法必须满足的条件 |
| Current evidence | 当前数据已验证的 schema、覆盖、前提、诊断和稳健性 artifact |
| Gap | 未验证/不满足项、影响和下一验证步骤 |

允许的结论层级：

- “论文报告”：有 locator 的原研究事实。
- “可能迁移”：transfer conditions 看似可满足，但当前数据验证未完成。
- “当前数据支持”：只在对应验证 artifact 已存在时使用。
- “不支持/未知”：条件冲突或证据不足。

论文来源 SHA-256 绑定本次蒸馏；文件版本变化后重新读取并生成新记录，不复用旧定位。
