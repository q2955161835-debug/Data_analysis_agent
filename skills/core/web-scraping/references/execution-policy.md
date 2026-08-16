# Web scraping execution policy

## Preflight

- 仅访问 CollectionSpec 的允许 host/path；检查 robots 指令、网站条款、许可和明确禁止的自动访问方式。
- 默认不采集个人敏感信息；字段意外出现时隔离并报告，不扩表保留。
- URL 中不得含凭据；禁止 loopback、私网、云元数据、`file:` 等非公开目标。

## Requests and retries

- 遵守每域限速、并发和总预算；优先使用服务端 `Retry-After`。
- 429、502、503、504 可指数退避并加抖动；最大重试/最大尝试达到后记录失败。
- 非幂等动作不自动重试。重定向到未批准 host 时停止并请求新审批。
- 需要登录态、Cookie 或私密页面时停止并请求独立登录态审批；批准绑定 host、stage、run 和参数。
- 出现验证码时不得尝试绕过、破解或委托规避；记录人工阻塞。

## Evidence and resume

每次响应记录 URL、获取时间、HTTP 状态、最终 host、content type、字节数、SHA-256、快照路径和解析器版本。动态页面额外记录渲染后快照，不把截图当结构化事实。

checkpoint 至少包含 sourceId、分页游标、已完成 request keys、快照哈希、成功/失败计数和预算余额。恢复前重新验证 CollectionSpec 和审批；已完成 key 幂等跳过，内容变化生成新版本而非覆盖旧快照。
