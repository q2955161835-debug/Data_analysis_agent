---
name: task-workspace
description: Use when a local data-analysis task must be created, resumed, indexed, archived, or recovered.
whenToUse: Use when the approved workflow needs a stable task identity or workspace lifecycle operation.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [workspace_create]
  riskClasses: [write]
---

# Task Workspace

## Overview

每个任务由唯一 `taskId` 和固定根目录标识。创建、恢复、索引、归档都必须保持输入、过程和交付边界可审计。

## Workspace Contract

操作前输出并核对这五项：

1. 任务根：`tasks/<taskId>/`，以及规范化后的绝对路径。
2. 输入：`tasks/<taskId>/input`，进入分析后按只读证据处理。
3. 过程：`work` 与 `try`；候选交付只写 `output/candidate`。
4. 最终交付：`output/final`，仅 delivery gate 可写。
5. 身份账本：`manifest.json` 与根任务索引中的 `taskId` 必须一致。

## Lifecycle Rules

| 场景 | 必须执行 |
| --- | --- |
| 创建 | 校验 taskId；目标不存在后调用 `workspace_create`；原子写入 manifest 和索引 |
| 恢复 | 先校验归档清单、路径、大小和 SHA-256；同名目录存在时生成新的 taskId，禁止覆盖 |
| 索引 | 从磁盘和 manifest 重建；冲突进入 blocked，不猜测哪个版本正确 |
| 归档 | 固化文件清单、哈希、版本和状态；临时缓存不作为业务证据 |

任何路径逃逸、身份冲突、哈希不符或部分恢复都必须停止写入，保留差异清单并请求处理决定。

## Common Mistakes

- “已有备份所以可以覆盖”：备份不是覆盖授权，也不能替代 Git 与任务版本链。
- 把候选报告直接写进 `output/final`：应先写 candidate，再验证和审批。
- 恢复后沿用冲突 taskId：应创建新身份并记录来源归档 ID。

完整布局和恢复检查见 `references/layout.md`。
