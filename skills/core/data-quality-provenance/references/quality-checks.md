# Quality checks

| 维度 | 最低检查 | 证据 |
| --- | --- | --- |
| 来源 | 提供者、获取时间、许可/使用边界、原始 URI | receipt + SHA-256 |
| schema | 列名、类型、单位、主键、nullable、枚举 | machine-readable profile |
| 完整性 | 缺失率、空字符串、无效日期、截断文件 | 列级与行级清单 |
| 唯一性 | 完全重复、业务键重复、冲突重复 | duplicate groups |
| 有效性 | 范围、格式、跨字段约束、编码 | rule result |
| 异常 | 分布、极端值、结构突变、影响度 | flagged rows，不默认删除 |
| 口径 | 时区、币种、单位、统计周期、定义变化 | definition ledger |
| 隐私 | 直接/准标识符和最小化需求 | sensitivity labels |

每条修正规则记录：ruleId、reason、inputSha256、parameters、beforeCount、afterCount、affectedRowIds、outputPath、outputSha256。无稳定业务主键时生成只用于追踪的 row locator，不能把它误作业务身份。

清洗输出与原始数据分离：原文件留在 `input`；profile、问题清单和规则在 `work/quality`；派生数据按版本存放。任何人工更正都要记录 actor、时间和依据。
