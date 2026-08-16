# Delivery validation matrix

| 类别 | 验证步骤 | pass 条件 | fail 示例 |
| --- | --- | --- | --- |
| Manifest | 重算 candidate 文件 bytes/SHA-256 与 manifest SHA-256 | 全部匹配当前字节 | candidate 变化导致验证失效 |
| 数值 | 从 source artifact/locator 独立复算；使用声明容差 | 绝对/相对容差内且舍入一致 | XLSX 与 JSON 差 2% |
| 格式 | 分别读取并渲染 DOCX、XLSX、PDF | 无损坏、截断、缺页、溢出 | PDF 缺图、公式错误 |
| 一致性 | 对照 claim map 的值、单位、日期、n | 各格式一致 | 表格与正文口径不同 |
| 完整性 | 对照 RequirementSpec/manifest 清点文件、图、表、附件 | 所有必需项存在 | 复现附件缺失 |
| 隐私 | 扫描正文、隐藏表、批注、元数据、路径 | 无凭据和未批准个人敏感信息 | 手机号或 token |
| 复现 | 按 operation/参数/输入哈希做受控重算 | 关键值在容差内，版本可定位 | 无法重建来源 |

验证记录必须绑定 `candidateManifestSha256`、planVersion、validatorVersion 和发生时间。candidate 任一文件或 manifest 变化，先前 pass 失效。失败项返回 source locator、影响的渲染位置和修复建议，但验证器本身不改候选。
