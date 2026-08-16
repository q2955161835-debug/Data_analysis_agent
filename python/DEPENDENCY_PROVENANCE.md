# Python dependency provenance

此账本记录 Python Worker 新增的关键第三方运行时依赖；精确解析版本与下载哈希以同目录 `pylock.toml` 为准，完整发布 notices/SBOM 在 M5 生成。

| Package | Compatible range | Locked version | SPDX license | Source | Purpose |
| --- | --- | --- | --- | --- | --- |
| `linearmodels` | `>=7,<8` | `7.0` | `NCSA` | PyPI / upstream `bashtage/linearmodels` | PanelOLS、IV2SLS 与稳健协方差估计 |
| `matplotlib` | `>=3.10,<4` | `3.11.1` | `PSF-2.0` | PyPI / upstream `matplotlib/matplotlib` | 固定 seed 的 PNG/SVG 数据图与候选报告插图 |
| `Pillow` | `>=11,<13` | `12.3.0` | `MIT-CMU` | PyPI / upstream `python-pillow/Pillow` | PNG 可打开性与尺寸校验 |
| `pypdf` | `>=5,<7` | `6.16.1` | `BSD-3-Clause` | PyPI / upstream `py-pdf/pypdf` | PDF 结构、页数、元数据和文本回读验证 |
| `reportlab` | `>=4.4,<6` | `5.0.0` | `BSD-3-Clause` | PyPI / upstream ReportLab | 候选 PDF 的分页、表格、图表和来源生成 |

上述依赖仅安装到项目 `.venv`，不作为全局工具安装。升级时必须重新生成 `pylock.toml`，并复跑对应专项与完整 Python 回归。
