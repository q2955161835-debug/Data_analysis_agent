$ErrorActionPreference = 'Stop'

function Invoke-Gate {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][scriptblock]$Command
  )

  Write-Host "GATE ${Name}: RUNNING"
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "GATE ${Name}: FAILED (exit $LASTEXITCODE)" }
  Write-Host "GATE ${Name}: PASSED"
}

Invoke-Gate 'typecheck' { corepack pnpm typecheck }
Invoke-Gate 'core-ts-regression' {
  corepack pnpm vitest run packages/profile-data-analysis/tests packages/workspace/tests packages/workflow-core/tests packages/tools/tests tests/integration/delivery-publish.spec.ts
}
Invoke-Gate 'core-python-regression' {
  .\.venv\Scripts\python.exe -m pytest python/tests/capabilities/enterprise/test_service.py python/tests/capabilities/delivery/test_package.py python/tests/capabilities/validation/test_service.py -q
}
Invoke-Gate 'plugin-golden-path-network-0' { corepack pnpm vitest run tests/e2e/offline-plugin-golden-path.spec.ts }
Invoke-Gate 'plugin-worker-pipeline' { .\.venv\Scripts\python.exe -m pytest python/tests/e2e/test_plugin_golden_worker.py -q }
Invoke-Gate 'artifact-readability' { .\.venv\Scripts\python.exe -m pytest python/tests/capabilities/validation/test_files.py -q }

Write-Host 'OFFLINE ACCEPTANCE PASSED'
