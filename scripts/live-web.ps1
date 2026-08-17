$ErrorActionPreference = 'Stop'

node (Join-Path $PSScriptRoot 'live-web.mjs') @args
exit $LASTEXITCODE
