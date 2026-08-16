# DeepSeek Harness 兼容矩阵

本矩阵仅运行离线 Adapter、Profile 启动与 Worker Tool 契约；不会读取凭据或发起模型请求。

- 解析时间：2026-08-16T12:35:10.557Z
- Node：v22.23.1
- pnpm：10.23.0
- Python：Python 3.13.14
- 官方版本选择：三种 Harness surface 当前没有稳定 semver；按共同的官方已发布 RC 版本选择当前 0.1.0-rc.6 与前两版 0.1.0-rc.3、0.1.0-rc.2。

| 通道 | 精确版本 | Git commit | 状态 | 失败分类 | 机器报告 |
| --- | --- | --- | --- | --- | --- |
| resolved | 0.1.0-rc.6 | — | passed | — | D:/1Folder/Data_analysis_agent/try/compat/resolved/result.json |
| previous-1 | 0.1.0-rc.3 | — | passed | — | D:/1Folder/Data_analysis_agent/try/compat/previous-1/result.json |
| previous-2 | 0.1.0-rc.2 | — | passed | — | D:/1Folder/Data_analysis_agent/try/compat/previous-2/result.json |
| upstream-preflight | HEAD | 47f943859bef60e4160492346772ded9b24f765a | passed | — | D:/1Folder/Data_analysis_agent/try/compat/upstream-preflight/result.json |

状态：`passed` 表示本项目离线契约通过；`failed` 表示阻塞通道失败；`unsupported` 表示上游预检无法在当前受支持安装路径执行；`blocked` 表示解析或网络前置条件不可用。失败分类为 `project-regression`、`upstream-regression` 或 `unsupported-change`。
