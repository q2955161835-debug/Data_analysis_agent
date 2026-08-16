# Legacy 迁移清单

本清单冻结 M1 删除前的能力归属。`migrate` 项必须先有新模块等价性测试；`replace-by-harness` 项必须先有官方 Profile/Tool/Event 替代证据；`delete-product-scope` 项不进入新产品。

| Legacy 来源 | 处置 | 目标 | 保持的行为 |
| --- | --- | --- | --- |
| `server/app/engine/survey/stats.py` | migrate | `python/da_worker/capabilities/statistics/survey.py` | 信度、画像、描述、正态、组间、相关、OLS 与非有限值归一 |
| `server/app/engine/survey/report.py` | migrate | `python/da_worker/capabilities/delivery/docx_report.py` | XML 安全文本、三线表、统计章节与 DOCX 可读性 |
| `server/app/engine/survey/chain.py` 的 XLSX/读取纯逻辑 | migrate | `python/da_worker/security/xlsx_preflight.py`、`python/da_worker/io/tabular.py` | ZIP/关系/维度预检、CSV/XLSX 读取、错误归一 |
| `server/app/services/projects_fs.py::safe_name` | migrate | `python/da_worker/security/paths.py` | Windows 保留名、非法字符、长度和路径边界 |
| `server/app/core/text.py` | migrate | `python/da_worker/security/text.py` | XML 1.0 正向字符白名单 |
| `server/app/orchestration/guardrails.py` | migrate | `packages/policies/src/integrity.ts`（M2） | 反伪造、反定向显著与合规替代路径 |
| `server/app/models/deliverable.py` | replace-by-harness | `work/workflow/artifact-index.jsonl` + Harness events | 交付物版本、哈希、状态与来源 |
| `server/app/models/execution.py` | replace-by-harness | Worker request/response + Harness events | 运行状态、错误、资源指标与输出清单 |
| `server/app/models/chat.py`、`server/app/orchestration/engine.py` | replace-by-harness | Harness Session/Event/Fork + workflow core | 会话、分支、状态恢复与阶段关联 |
| `server/app/routers/files.py` | replace-by-harness | task workspace + Harness filesystem tools | 任务内输入、过程和输出文件访问 |
| `server/app/routers/analyses.py` | replace-by-harness | `worker_run` Harness Tool | 问卷及后续分析调用 |
| `server/app/routers/deliverables.py` | replace-by-harness | delivery/validation Harness Tools | 候选、验证、审批后发布 |
| `server/app/engine/sandbox.py` | replace-by-harness | `ctx.sandbox` backend + bounded Worker | 取消、超时、输出限制；不夸大 `python -I` 隔离 |
| `apps/web/` | replace-by-harness | `@deepseek-ai/dsh-web-app` | 官方 Web 会话、工具、审批、状态展示 |
| FastAPI 常驻入口与 Compose 双服务 | delete-product-scope | 官方 Web/Headless + 按需 Worker | 不保留 HTTP 服务 |
| 账号、JWT、管理员、订阅、配额、Billing、Studio | delete-product-scope | 无 | 本地单用户产品不承载 SaaS 运营能力 |
| LiteLLM/BYOK 数据库配置 | delete-product-scope | Harness LLM Adapter/Credential Service | 凭据不进入任务、日志或 Git |

## 基线证据

- 2026-08-16：`server` 全量 pytest 为 `310 passed`；测试配置强制 Fake Provider。
- 2026-08-16：旧 Web 为 `21 files / 91 tests passed`，lint 与 Next.js 9/9 页面构建通过。
- 官方 registry 当次解析：`@deepseek-ai/dsh-base`、`dsh-web-app`、`dsh-headless` 的 `next` 均为 `0.1.0-rc.6`；M1 lockfile 必须记录实际版本。
- 本目录夹具为合成数据，不包含用户文件或真实凭据。

## 删除门禁

只有 `legacy-test-map.json` 的全部条目均存在 preserving test 或明确的产品范围删除证据，且 M1 Tasks 1～8 的离线门禁全部通过，才允许删除 Legacy。
