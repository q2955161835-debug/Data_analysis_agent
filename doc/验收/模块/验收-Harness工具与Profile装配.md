# Harness 工具与 Profile 装配模块验收

> 当前状态：2026-08-17 离线 L2 与真实 Headless L3 独立验收通过。

## 汇总表格

| 功能 | 场景 | 等级 | 验证命令或人工检查 | 预期结果 | 当前结果 |
| --- | --- | --- | --- | --- | --- |
| Worker 工具 | 契约、进程失败、超时、取消、stdout 限制、凭据隔离 | L2 | `pnpm vitest run packages/tools/tests/worker-tool.spec.ts` | 所有分支返回稳定契约；子进程关闭；不继承 DeepSeek Key | 通过 |
| 采集工具 | 仅允许 `acquisition.*` 且传递同一取消信号 | L2 | `pnpm vitest run packages/tools/tests/scraping-tool.spec.ts` | 越权能力在启动 Worker 前阻塞，结果经共享 schema 校验 | 通过 |
| 交付工具 | validation、精确 approval、候选防篡改、原子发布 | L2 | `pnpm vitest run packages/tools/tests/delivery-tool.spec.ts` | 只发布已验证且精确批准的候选版本，生成 artifact index，不覆盖 final | 通过 |
| Harness 注册 | 三工具注册、typed schema 与卸载 | L2 | `pnpm vitest run packages/tools/tests/registration.spec.ts` | 仅注册三个项目工具，卸载后无残留 | 通过 |
| Profile 装配 | guard → policy/Skills/workflow → tools，缺工作流状态闭合失败 | L2 | `pnpm vitest run packages/profile-data-analysis/tests/runtime.spec.ts` | Web/Headless 共用真实装配；无显式工作区或状态时拒绝执行 | 通过 |
| Headless 真实装配 | 官方 Profile → Flash → Tool/审批 → Python Worker → workflow/artifact/session | L3 | `pnpm test:live:headless` | 两个受控阶段真实完成，证据精确关联且无残留 Profile/进程 | 通过：独立 L3 复验 C0/I0/M0 |

## 详细报告

### Worker 工具

#### 场景：受限子进程执行

1. 使用固定测试 Worker 分别触发成功、非零退出、超大 stdout、非法响应、超时和取消。
2. 在父 Profile 进程放入合成 `DEEPSEEK_API_KEY`，执行环境探针。
3. 检查 `WorkerResponse` 状态码、子进程关闭后目录可清理、任务根与审计目录真实路径边界。

预期：错误码稳定且不抛弃契约；取消/超时不残留子进程；测试 Key 不进入 Worker 环境；路径逃逸被拒绝。

### 采集工具

#### 场景：采集能力隔离

1. 执行 `acquisition.crawl` 并核对传入 Worker 的 capability、operation 和 `AbortSignal`。
2. 将 capability 改为统计能力，再提供不符合共享 schema 的 Worker 结果。

预期：合法采集执行；非采集调用在 Worker 前阻塞；非法结果以 `CONTRACT_SCHEMA_INVALID` 拒绝。

### 交付工具

#### 场景：不可绕过的最终发布

1. 构造 candidate report、candidate manifest、validation artifact 与 WorkflowState。
2. 分别测试缺批准、验证失败、验证后篡改、取消、已存在 final，以及精确批准成功路径。
3. 回读 candidate、final 和 artifact index。

预期：只有 validation 为 pass、文件哈希/大小一致且 request digest 精确批准时原子发布；candidate 保留；final 不覆盖；索引包含 SHA-256、大小、媒体类型和时间。

### Harness 与 Profile

#### 场景：双入口共用同一安全装配

1. 组合官方 Web 和 Headless 离线 surface。
2. 应用 Profile，回读 guard、pre-execute policy、tool result observers、session observer 和工具目录。
3. 对不存在事件账本的任务尝试 `worker_run`，随后卸载 Profile。

预期：三个工具仅经 HarnessBridge 注册；缺工作流状态返回 `POLICY_WORKFLOW_STATE_UNAVAILABLE`；卸载后监听器、工具、guard 和 prompt 均无残留；离线过程无网络调用。

#### 场景：官方 Headless 真实两阶段执行

1. 在显式 opt-in、Flash、最多 4 次模型调用、1024 tokens 和 180 秒总限额下启动官方 Headless Profile。
2. 要求 Agent 依次执行 quality profile 与 descriptive statistics 两次 `worker_run`，并按 callId 回读 tool result 与一次性 approval。
3. 回读 workflow event、Python Worker response、stage artifact、provenance、压缩 session 和安全 report，并独立复算文件 SHA-256。
4. 运行结束后核对外置 Profile 不存在、相关进程为 0、Git 工作树干净。

预期：模型路由精确为 `deepseek-official/deepseek-v4-flash`；两次工具、结果和审批一一对应；两个 stage 均完成且各发布一个哈希一致的 artifact；报告不包含凭据、prompt、args 或响应正文；无自有资源残留。

结果：2026-08-17 真实运行及独立 L3 复验均通过，Critical/Important/Minor 为 0。该结论只覆盖 Headless；Web 与 Recovery 在跨模块 M4 验收中仍为阻塞。
