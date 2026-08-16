[CmdletBinding()]
param(
    [ValidatePattern('^[a-z0-9][a-z0-9-]*$')]
    [string]$Profile = $(if ($env:DA_HARNESS_PROFILE) { $env:DA_HARNESS_PROFILE } else { 'data-analysis' }),

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$HarnessArgs
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$dshCommand = Join-Path $repoRoot 'node_modules\.bin\dsh.cmd'
$localPython = Join-Path $repoRoot '.venv\Scripts\python.exe'

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if ($null -eq $nodeCommand) {
    throw 'Node.js was not found. Install Node.js >=22.19.0 before starting the Profile.'
}
$nodeVersionText = (& $nodeCommand.Source --version).TrimStart('v')
if ([version]$nodeVersionText -lt [version]'22.19.0') {
    throw "Node.js >=22.19.0 is required; found $nodeVersionText."
}

$corepackCommand = Get-Command corepack.cmd -ErrorAction SilentlyContinue
if ($null -eq $corepackCommand) {
    throw 'Corepack was not found. Install a supported Node.js distribution and enable Corepack.'
}
$null = & $corepackCommand.Source pnpm --version
if ($LASTEXITCODE -ne 0) {
    throw 'The repository pnpm runtime is unavailable. Run: corepack enable'
}

if ([string]::IsNullOrWhiteSpace($env:DA_PYTHON)) {
    if (-not (Test-Path -LiteralPath $localPython -PathType Leaf)) {
        throw "Python Worker environment was not found: $localPython"
    }
    $env:DA_PYTHON = $localPython
}
elseif (-not (Test-Path -LiteralPath $env:DA_PYTHON -PathType Leaf)) {
    throw 'DA_PYTHON must point to an existing Python interpreter.'
}
$null = & $env:DA_PYTHON --version
if ($LASTEXITCODE -ne 0) {
    throw 'The configured Python interpreter could not be started.'
}

if (-not (Test-Path -LiteralPath $dshCommand -PathType Leaf)) {
    throw "DeepSeek Harness is not installed. Run: Set-Location '$repoRoot'; corepack pnpm install --frozen-lockfile"
}

if ([string]::IsNullOrWhiteSpace($env:DSH_HOME)) {
    throw 'DSH_HOME is required. Set it to an explicit D: path before installing or starting a Profile.'
}
if (-not [IO.Path]::IsPathRooted($env:DSH_HOME)) {
    throw 'DSH_HOME must be an absolute path.'
}

$dshHome = [IO.Path]::GetFullPath($env:DSH_HOME)
$systemDrive = [Environment]::GetEnvironmentVariable('SystemDrive')
if (-not [string]::IsNullOrWhiteSpace($systemDrive) -and $dshHome.StartsWith($systemDrive, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'DSH_HOME must not use the system drive for this project.'
}
$profileRoot = [IO.Path]::GetFullPath((Join-Path $dshHome 'profiles'))
$profileDir = [IO.Path]::GetFullPath((Join-Path $profileRoot $Profile))
if (-not $profileDir.StartsWith($profileRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The selected Profile resolved outside DSH_HOME/profiles.'
}
if (-not (Test-Path -LiteralPath (Join-Path $profileDir 'package.json') -PathType Leaf)) {
    throw "Profile '$Profile' is not installed under $profileRoot. Run scripts/profile-install.mjs first."
}

& $dshCommand --profile $Profile @HarnessArgs
exit $LASTEXITCODE
