# Python dependency provenance

此账本记录 Python Worker 新增的关键第三方运行时依赖；精确解析版本与下载哈希以同目录 `pylock.toml` 为准，完整发布 notices/SBOM 在 M5 生成。

| Package | Compatible range | Locked version | SPDX license | Source | Purpose |
| --- | --- | --- | --- | --- | --- |
| `linearmodels` | `>=7,<8` | `7.0` | `NCSA` | PyPI / upstream `bashtage/linearmodels` | PanelOLS、IV2SLS 与稳健协方差估计 |

`linearmodels` 仅安装到项目 `.venv`，不作为全局工具安装。升级时必须重新生成 `pylock.toml` 并复跑面板、DID、IV 与完整 Python 回归。
