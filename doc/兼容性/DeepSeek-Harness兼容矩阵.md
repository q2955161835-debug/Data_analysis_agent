# DeepSeek Harness 兼容矩阵

本矩阵在每个通道中安装本项目的打包产物与精确 Harness 版本，再从通道 runtime 导入 Adapter、Profile 与 Tools；凭据/LLM/DeepSeek Adapter 及其五项运行时 peer 同样精确钉版，并使用 sentinel + 本地 SSE 验证凭据探针，不读取真实凭据或发起真实模型请求。

- 解析时间：2026-08-16T14:42:42.706Z
- Node：v22.23.1
- pnpm：10.23.0
- Python：Python 3.13.14
- 版本策略：共同 RC 版本：0.1.0-rc.6、0.1.0-rc.3、0.1.0-rc.2。
- 上游预检时间：2026-08-16T14:12:56.947Z（独立非阻塞通道）。

| 通道 | 精确版本 | Git commit | 状态 | 失败分类 | 机器报告 |
| --- | --- | --- | --- | --- | --- |
| resolved | 0.1.0-rc.6 | — | passed | — | try/compat/resolved/result.json |
| previous-1 | 0.1.0-rc.3 | — | passed | — | try/compat/previous-1/result.json |
| previous-2 | 0.1.0-rc.2 | — | passed | — | try/compat/previous-2/result.json |
| upstream-preflight | HEAD | 47f943859bef60e4160492346772ded9b24f765a | unsupported | unsupported-change | try/compat/upstream-preflight/result.json |

`pnpm test:compat` 会受控更新此文档与 Git 忽略的 `try/compat/<channel>/result.json`；只有此文档是预期的可提交结果。`passed` 表示隔离 runtime probe 成功，`unsupported` 仅用于未建立同等隔离 runtime 的上游预检，`blocked` 表示解析或网络前置条件不可用。
