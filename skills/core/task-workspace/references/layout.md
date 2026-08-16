# Task workspace layout

```text
tasks/<taskId>/
├─ manifest.json
├─ input/                 # 纳入分析后只读、不可变；更正使用新版本文件
├─ work/                  # 阶段运行、事件、计划和中间证据
├─ output/
│  ├─ candidate/          # 尚未通过验收
│  └─ final/              # 验证和 delivery approval 后写入
└─ try/                   # 可删除实验，不得作为最终证据
```

`manifest.json` 至少记录 schemaVersion、taskId、创建时间、来源任务/归档（如有）和输入清单。根索引是可重建投影，不得反向覆盖磁盘事实。

恢复顺序：检查归档路径 → 拒绝绝对路径和 `..` → 校验清单与 SHA-256 → 检查 taskId 冲突 → 解包到新临时目录 → 原子改名 → 重建索引 → 复核哈希。同名任务一律恢复为新的 taskId，不合并可写目录。

备份用于灾难恢复，但备份不能替代 Git；受跟踪源码和规则用 Git 回退，任务归档只管理用户任务数据。
