# Candidate artifact contract

```ts
interface CandidateArtifact {
  path: string                 // output/candidate/<version>/...
  mediaType: string
  bytes: number
  sha256: string               // SHA-256
  sourceArtifacts: Array<{ path: string; sha256: string }>
  generator: { operation: 'delivery.produce'; version: string }
  createdAt: string
}

interface ClaimTrace {
  claimId: string
  renderedLocations: string[]  // DOCX paragraph/table, XLSX cell, PDF page
  sourceArtifact: string
  sourceSha256: string
  locator: string              // JSON pointer, table/row/column, chart dataset
  value: string | number
  unit?: string
  rounding?: string
}
```

候选 manifest 包含 schemaVersion、candidateVersion、RequirementSpec/plan version、文件列表、mediaType、bytes、SHA-256、source artifacts、claim map、生成器版本和缺失项。任何候选字节变化都会使旧 manifest/validation 失效。

生产完成状态只是 `candidate-produced`。进入 final 必须由 `delivery-validation` 产生绑定当前 candidate manifest 哈希的通过记录，再获得独立 delivery approval；本 Skill 不发布。
