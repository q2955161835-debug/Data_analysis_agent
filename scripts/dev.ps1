[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$serverDir = Join-Path $repoRoot "server"
$webDir = Join-Path $repoRoot "apps\web"
$python = Join-Path $repoRoot ".venv\Scripts\python.exe"
$nodeModules = Join-Path $webDir "node_modules"

function Show-MissingDependency {
    param([string]$Message, [string]$InstallCommand)

    Write-Host $Message -ForegroundColor Red
    Write-Host "Run this first:" -ForegroundColor Yellow
    Write-Host $InstallCommand -ForegroundColor Cyan
    exit 1
}

function Stop-TrackedProcessTree {
    param([int]$RootProcessId)

    # Traverse only descendants of the PID recorded by this script; never match by port or name.
    $children = @(
        Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $RootProcessId" `
            -ErrorAction SilentlyContinue |
            ForEach-Object { [int]$_.ProcessId }
    )
    foreach ($childProcessId in $children) {
        Stop-TrackedProcessTree -RootProcessId $childProcessId
    }

    $process = Get-Process -Id $RootProcessId -ErrorAction SilentlyContinue
    if ($null -ne $process) {
        Stop-Process -Id $RootProcessId -Force -ErrorAction SilentlyContinue
    }
}

if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    Show-MissingDependency `
        -Message "Repository root Python virtual environment was not found: $python" `
        -InstallCommand "Set-Location '$repoRoot'; python -m venv .venv; .\.venv\Scripts\python.exe -m pip install -e 'server[dev]'"
}

if (-not (Test-Path -LiteralPath $nodeModules -PathType Container)) {
    Show-MissingDependency `
        -Message "Frontend dependency directory was not found: $nodeModules" `
        -InstallCommand "Set-Location '$webDir'; npm install"
}

$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if ($null -eq $npm) {
    Show-MissingDependency `
        -Message "npm.cmd was not found. Install Node.js with npm, then retry." `
        -InstallCommand "winget install OpenJS.NodeJS.LTS"
}

$serverProcess = $null
$webProcess = $null
try {
    $serverProcess = Start-Process `
        -FilePath $python `
        -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000") `
        -WorkingDirectory $serverDir `
        -NoNewWindow `
        -PassThru
    $webProcess = Start-Process `
        -FilePath $npm.Source `
        -ArgumentList @("run", "dev") `
        -WorkingDirectory $webDir `
        -NoNewWindow `
        -PassThru

    Write-Host "Backend PID $($serverProcess.Id): http://127.0.0.1:8000/api/health"
    Write-Host "Frontend PID $($webProcess.Id): http://127.0.0.1:3000"
    Write-Host "Press Ctrl+C to stop. The script cleans up only these processes and their descendants."

    while ($true) {
        Start-Sleep -Seconds 1
        $serverProcess.Refresh()
        $webProcess.Refresh()
        if ($serverProcess.HasExited) {
            throw "Backend process exited with code: $($serverProcess.ExitCode)"
        }
        if ($webProcess.HasExited) {
            throw "Frontend process exited with code: $($webProcess.ExitCode)"
        }
    }
}
finally {
    if ($null -ne $webProcess) {
        Stop-TrackedProcessTree -RootProcessId $webProcess.Id
    }
    if ($null -ne $serverProcess) {
        Stop-TrackedProcessTree -RootProcessId $serverProcess.Id
    }
}
