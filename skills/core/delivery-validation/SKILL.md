---
name: delivery-validation
description: Use when candidate artifacts need independent numeric, structural, privacy, readability, completeness, and reproducibility verification before delivery approval.
whenToUse: Use when a current candidate manifest exists and final publication must be gated by machine-readable validation evidence.
metadata:
  version: 1.0.0
  source: project
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [worker_run]
  riskClasses: [read, write, external_code]
---

# Delivery Validation

## Independent Boundary

本 Skill 验证候选，不生产或修补候选。使用 `validation.verify`，从 source artifacts 独立复算关键数值；不能只复用报告生成器的“成功”状态。

## Validation Contract

通过 worker_run 执行 `validation.verify`，capability 为 `validation`：inputs 仅传 delivery.package 返回的 `application/vnd.da.candidate-manifest+json` artifact，parameters 为 `{"planVersion":当前版本}`，outputDir 使用 `output/acceptance/<runId>/<attemptId>`，每次验证使用新的 attemptId；也兼容首次验证的 `output/acceptance` 或 `output/acceptance/<runId>`。runId 和 attemptId 使用字母、数字、下划线、连字符或点，首字符不能为点。验证阶段 runId 必须等于候选生产的 runId；保留旧验证文件，修复候选后重新验证，不能删除或覆盖旧证据。验证通过后，delivery_publish 的 artifacts 为本次 delivery.package 返回的完整 artifact 清单，不只传验证文件，也不传手写路径。

1. 读取 candidate manifest，重算每个文件 SHA-256/bytes，并绑定整个 manifest SHA-256。
2. 根据 claim map 回到 source artifact 和 locator，按预先定义容差独立复算关键数值。
3. 检查表格/图表/正文跨格式一致、单位/日期/样本量/舍入正确。
4. 对 DOCX、XLSX、PDF 做结构读取和渲染/打开检查；清点要求的图、表、附件和复现材料。
5. 扫描凭据、个人敏感信息、隐藏工作表/批注和不应发布的路径/元数据。
6. 用 manifest 的 operation/参数/版本做受控复现或最小复算，比较输出哈希/关键值。

输出所选 outputDir 下的 `validation.json`，media type 为 `application/vnd.da.validation+json`。记录每项 checkId、步骤、期望、实际、证据与验证状态；结果为 `passed`、`failed` 或 `blocked`。发布使用当前候选 manifest 摘要匹配的最新验证证据，最新验证失败时不能退回旧的通过结论。

## Approval Boundary

任一必需项失败都使总结果 fail，并禁止 delivery approval。修改候选后旧验证自动失效，必须重跑。验证通过仍需由 `delivery_publish` 完成 delivery approval；普通模式逐项请求，官方会话完全访问时自动授权。本 Skill 不发布、不写 `output/final`。

## Common Mistakes

- 文件能打开即通过：数值、隐私、完整性和复现仍可能失败。
- 在验证过程中修表：应返回生产阶段生成新 candidate version。
- 只对 PDF 查敏感信息：源 XLSX 的隐藏区域和元数据也要检查。

检查矩阵见 `references/validation-matrix.md`。
