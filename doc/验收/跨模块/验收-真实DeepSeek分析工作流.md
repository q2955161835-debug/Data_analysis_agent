# 跨模块验收 · 真实 DeepSeek 分析工作流

> 当前状态：2026-08-17 L3 正式验收阻塞；离线流程通过不构成真实模型验收。
> 对应任务记录：[2026-08-17 M4 真实 DeepSeek 集成验收](../任务/2026-08-17-M4-真实DeepSeek集成.md)。

## 汇总表格

| 功能 | 场景 | 等级 | 验证命令或人工检查 | 预期结果 | 当前结果 |
| --- | --- | --- | --- | --- | --- |
| Harness 兼容 | current/previous-1/previous-2 与上游预检 | L3 | `corepack pnpm test:compat` | 三种官方 surface 与 Adapter/Profile/Tool 版本精确匹配 | 离线通过；上游为已分类 `unsupported-change` |
| Credential/Doctor | 官方 Credential Service 与最小 Provider probe | L3 | `corepack pnpm run doctor --offline`；受控 `--require-live-deepseek` | 只回读配置状态、模型与延迟；失败稳定闭合 | 门禁通过；历史模型回读不替代 workflow |
| Headless 工作流 | 流、Skills、Tools、审批、候选/验证/发布、session | L3 | `corepack pnpm test:live:headless` | 真实官方 Profile 完成受限端到端证据 | 已取得真实 Flash、2 次 Tool/审批/结果和 session；完整 workflow/artifact 仍阻塞 |
| Web 真实项目 | 隐私预检、盲副本、官方 UI、审批与刷新恢复 | L3 | `corepack pnpm test:live:web -- --archived-project <授权隔离源> --model deepseek-v4-flash` | 真实盲测完成三阶段、final 和源哈希复核 | 阻塞于 Profile composition；仅安全边界通过 |
| 恢复与分叉 | timeout、新 runId、quality evidence fork、session recovery | L3 | `corepack pnpm test:live:recovery` 与离线集成回归 | 无旧副作用重发，真实恢复保持审批/隔离语义 | 离线通过；真实 recovery 为固定 blocker |
| 安全与发布边界 | limits、秘密扫描、owned cleanup、git 状态 | L3 | `node scripts/assert-no-secret-leak.mjs`、`git diff --check` | 无秘密/用户数据泄漏；不得将 blocker 误报为通过 | 安全回归通过；最终结论阻塞 |

## 详细报告

### 场景：真实分析主链

1. Doctor 先通过官方 Credential Service 和 Provider catalog 回读实际模型；缺凭据或连接问题必须以稳定非零码退出。
2. Headless 或 Web 以同一 Data Analysis Profile 组合官方 base surface、DeepSeek Provider、workflow、policies、13 项 Skills 和三个 Harness Tools。
3. Agent 从允许的初始输入/聊天/request 恢复需求，按证据跨能力阶段执行；`worker_run` 先记录 `stage.started`，成功后逐 artifact 追加 `artifact.published` 并完成 stage。
4. candidate 经独立 validation 后，精确 delivery approval 才可产生版本化 final；所有工具、审批和 artifact 必须可由 session/event evidence 回读。
5. 恢复只能在明确 retry/new run 语义下继续；fork 仅复制边界前完成 quality artifact 到 child readonly evidence，不能继承父写目录或批准。

预期：上述所有跨模块链路在真实官方 Harness 与 DeepSeek 模型下均可证明，且输入、凭据、prompt、response、args、原始 stderr 和用户归档不进入 Git 或持久报告。

结果：离线 workflow、lifecycle、schema projection、limits、provider swap、失败注入与 evidence fork 均有通过证据。Headless 的 Profile composition 已修复，受控实测取得真实 Flash、2 次 `worker_run`、2 次 tool result、2 组审批和压缩 session；随后因合成 Worker 参数错误未完成 workflow。该契约与 session/call/cleanup 门禁已修复并独立复验通过，但停止边界后尚未取得修复后的真实 artifact/workflow 回读。Web 仍在 composition preflight 终止，因此真实跨入口主链未完成。

### 场景：官方 Web 的数据与浏览器边界

1. 真实入口仅接受显式 opt-in、受限预算、精确 Doctor 模型和明确归档源；先扫描相对路径、文本、Office XML、凭据及直接身份标识。
2. 只复制 `input/`、聊天和 `request` 文本到隔离副本；`task.json`/`metadata.json`、原 `work/` 和 `output/` 一律拒绝。
3. Playwright 仅使用官方 Web surface，surface smoke 与真实 workflow evidence 分离；无真实候选/validation/审批/final/刷新/盲评证据时非零退出。
4. runner 仅关闭自有 PID/identity 资源；不能证明 session ownership 映射时不删除 session 数据。

预期：真实项目运行前后源哈希相同，浏览器能完成审批和刷新恢复，成功证据经脱敏后可审查。

结果：离线 Playwright 安全边界与 source/cleanup 回归通过；历史零模型探测确认 blocker 在官方 Web Profile composition，未启动 Web UI、未复制真实归档、未创建真实 session。此结果不是 Web 通过。

### 场景：恢复与 Provider 可替换性

1. 以符合公开 `LlmAdapter` 契约的 Replay provider 执行离线 swap，业务层不得读取 DeepSeek 私有字段。
2. 首次 Worker timeout 必须投影失败；仅显式 retry 的新 runId 可执行，旧 run 不发布 artifact 或 final。
3. `recoverSession` 仅投影 allowlisted、非 credential-shaped correlation 信息；fork 验证 EventStore/project、boundary、stage completion、artifact reference 和源 SHA-256。
4. 真实 recovery 必须显式 opt-in；未具备真实 Profile composition 时稳定返回 `LIVE_RECOVERY_PROFILE_COMPOSITION_BLOCKED`，不得把离线 injection 记为成功。

预期：业务逻辑可替换 Provider，离线恢复/分叉安全边界成立；实际 Harness recovery 另有独立 live 证据。

结果：离线 adapter/workflow 集成回归通过；真实 recovery 因同一 Profile composition blocker 未执行，保持阻塞。

## 验收边界与风险

- 最新独立复验窗口未发起 API、模型、Headless 或 Web 调用；此前受控 Headless 实测只保留脱敏结构证据，未读取凭据，外置 Profile 已按 identity 清理。
- 历史受控 Doctor 模型回读、兼容矩阵与离线安全测试可证明各自门禁，但不能证明真实多阶段 Agent workflow。
- Headless 的已知代码缺口已由最小修复和独立复验关闭，但仍须重新取得完整 artifact/workflow；Web 与 Recovery blocker 仍需处理。三者取得真实 stream、tool、approval、artifact、session/refresh 和源哈希证据后再更新结论。
- 在此之前，禁止将 Fake、Replay、无模型 surface、跳过的 Playwright 用例或仅代码测试标记为真实通过；不得合并主线或发布。

## 最终结论

**阻塞**。跨模块离线安全与契约已覆盖，Headless 已有真实 Flash/Tool/approval/session 的部分主链证据；但修复后的完整 Headless workflow、官方 Web 真实项目和 Recovery 仍缺端到端证据。
