---
name: web-scraping
description: Use when an approved CollectionSpec requires bounded static, dynamic, paginated, or batch web collection with resumable evidence.
whenToUse: Use when web pages or public endpoints must be executed under explicit host, field, request, authentication, and privacy limits.
metadata:
  version: 1.0.0
  source: adapted
  license: PolyForm-Noncommercial-1.0.0
  requiredTools: [scraping_run]
  riskClasses: [read, network, write, external_code]
---

# Web Scraping

## Responsibility Boundary

本 Skill 只执行已批准的 `CollectionSpec`，不决定业务变量、实体范围或来源等级。它通过 `scraping_run` 工作；不得扩展来源或字段，不因运行中发现更多网站而扩大任务。

## Execution Modes

按最低必要能力选择静态、动态、分页、批量模式：公开 HTML/API 优先静态；只有目标内容确实依赖脚本时才用动态浏览器；分页必须有页数/游标预算；批量必须遵守域名并发和总请求预算。模式变化若增加风险则重新审批。

## Run Contract

1. 校验 allowed hosts、paths、fields、page/request budget、rate、snapshot 和停止条件。
2. 执行 robots/条款与访问边界预检。
3. 每个请求记录 URL、时间、状态、重试、内容 SHA-256 和快照路径。
4. 每页/批次原子保存 checkpoint；恢复时按 source/page key 和哈希跳过已完成项。
5. 输出结构化记录、原始快照、游标、覆盖统计和失败清单。

跨主机重定向、登录态、Cookie 或新增权限必须单独审批。验证码不得绕过。429/5xx 只按受限退避策略重试；超过预算停止该来源。

## Partial Results

部分失败时保留成功快照和明确分母：计划数、尝试数、成功数、失败数、最后游标与失败原因。不得把已成功部分声明为完整，也不能为补齐数量改抓未批准来源。

## Common Mistakes

- 动态浏览器作为默认：增加攻击面和不必要成本。
- 重试时忽略幂等：会重复记录或越过页数预算。
- 把登录页当公开内容：应停止并进入登录态审批。

执行细则见 `references/execution-policy.md`。
