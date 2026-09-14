# Candidate artifact contract

`delivery.package` 的实际候选清单结构如下；具体 path、字节数和 SHA-256 均取 Worker 输出，不能根据标题或示例猜测。

```ts
interface CandidateManifest {
  schemaVersion: '1.0'
  runId: string
  title: string
  language: 'zh-CN' | 'en'
  candidateOnly: true
  generatorVersion: string
  planVersion: number
  specSha256: string
  artifacts: CandidateArtifact[]
  claimMap: ClaimTrace[]
}

interface CandidateArtifact {
  path: string                 // output/candidate/<runId>/report.docx, etc.
  mediaType: string
  bytes: number
  sha256: string               // SHA-256
  sourceArtifacts: string[]    // task-relative source paths
  generatorVersion: string
}

interface ClaimTrace {
  claimId: string              // paragraph:<sectionIndex>:<paragraphIndex>:<partIndex> for body references
  renderedLocations: string[]  // generated artifacts; body references use task-relative paths
  sourceArtifact: string
  sourceSha256: string
  locator: string              // JSON Pointer; csv:count or csv:sum:<field> for existing tabular claims
  value: string | number | boolean | null
}
```

DOCX、XLSX、PDF 固定名分别为 `report.docx`、`workbook.xlsx`、`report.pdf`；PNG 按图表顺序为 `chart-001.png` 等。清单自身文件名是 `manifest.json`，不递归列入自身 artifacts；它与其他产物一起由 Worker 返回其真实哈希。

narrative 的 paragraphs 为纯文本片段和 `{sourceArtifact, locator}` 引用组成的段落。引用自动写入 claimMap，验证方独立读取来源与哈希；该机制核对数值和来源值，不能证明自由文本解释、方法选择或因果结论正确。正文中的统计数字必须引用现有结果，不得改写中文数字绕过来源核对。

生产完成状态只是候选已生成。`validation.verify` 的 runId 与候选 manifest 的 runId 必须一致，输出 `output/acceptance/validation.json`，绑定当前 manifest SHA-256。任何候选字节变化都会使旧清单或验证失效。进入 final 还须独立 delivery approval；本 Skill 不发布。
