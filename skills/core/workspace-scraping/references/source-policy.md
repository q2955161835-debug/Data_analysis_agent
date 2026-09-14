# Source policy

来源分为官方、权威、二级三层：官方原始发布优先；权威监管/行业库用于交叉核验；二级聚合或媒体仅作发现和补充。每个来源记录 URL、获取时间、页面/响应 SHA-256、许可/条款和快照路径。

## CollectionSpec source fields

- `allowedSources`（允许来源）：经确认的域名/数据集和用途。
- `deniedSources`（禁止来源）：明确禁止或条款不允许的来源。
- `sourceTier`：official / authoritative / secondary。
- `verification`: 至少两个独立来源或回查官方证据的规则。
- `conflictPolicy`：冲突值全部保留，附 sourceId、时间和口径；不得静默覆盖。

禁止默认采集个人敏感信息、登录凭据、私密页面内容或无业务必要的用户标识。确有必要时先做最小化、合法性和单独登录态审批；验证码不能绕过。

来源不可访问、条款不清、覆盖不足或冲突无法判定时保留失败/冲突清单。交付说明实际覆盖分母、成功数、缺失数和时间截点，不把采样结果称为“所有数据”。
