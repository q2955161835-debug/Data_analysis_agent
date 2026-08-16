# 内置核心 Skills

本目录承载 Data Analysis Profile 随包发布的 13 个核心 Skills。运行时在目录阶段只读取 `SKILL.md` frontmatter；进入已批准阶段并显式激活后，才通过 DeepSeek Harness Skill provider 读取正文和必要资源。

`provenance.json` 是名称、版本、来源、许可证、所需工具和风险类别的假账本。`adapted` 仅表示需求和方法边界参考了标明来源；所有正文由本项目原创重写，不复制未核准的第三方实现。正文将在 M2 Task 6–8 按逐项失败行为测试、实现和复验的顺序加入。

目录规则：

- 只发现 `skills/core/<kebab-case>/SKILL.md` 一层目录。
- frontmatter 与来源账本必须一致，资源和正文共同参与 SHA-256。
- 缺来源、许可证、依赖、Harness skills capability 或加载失败时闭合阻塞。
- `workspace-scraping` 负责采集治理；`web-scraping` 负责实际爬虫执行，二者不能互相扩大权限。
