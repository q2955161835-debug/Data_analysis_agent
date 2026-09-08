$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$python = Join-Path $projectRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'SECURITY_PYTHON_ENV_MISSING' }
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
Push-Location $projectRoot
try {
  $env:TEMP = Join-Path $projectRoot 'try/tmp'
  $env:TMP = $env:TEMP
  New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
  & corepack pnpm exec vitest run tests/security packages/policies/tests packages/tools/tests/worker-tool.spec.ts packages/tools/tests/worker-lifecycle.spec.ts tests/integration/policy-bypass.spec.ts tests/integration/delivery-publish.spec.ts tests/contract/worker-schema-roundtrip.spec.ts
  if ($LASTEXITCODE -ne 0) { throw 'SECURITY_TYPESCRIPT_FAILED' }
  & $python -m pytest python/tests/security python/tests/io/test_input_integrity.py python/tests/test_cli.py python/tests/capabilities/validation -q
  if ($LASTEXITCODE -ne 0) { throw 'SECURITY_PYTHON_FAILED' }
  & node scripts/assert-no-secret-leak.mjs
  if ($LASTEXITCODE -ne 0) { throw 'SECURITY_SECRET_SCAN_FAILED' }
  Write-Host 'SECURITY GATES PASSED'
} finally {
  $env:TEMP = $previousTemp
  $env:TMP = $previousTmp
  Pop-Location
}
