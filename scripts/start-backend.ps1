<#
.SYNOPSIS
    Starts the NIRIKSHA FastAPI backend server.
.DESCRIPTION
    Resolves Python from backend/.venv (falling back to .venv or system PATH),
    checks that port 8000 (or -Port) is free, and launches Uvicorn in the foreground.
#>
param(
    [string]$BindHost = "127.0.0.1",
    [int]$Port = 8000,
    [switch]$Reload
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RootDir "backend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
$RootVenvPython = Join-Path $RootDir ".venv\Scripts\python.exe"
$EnvFile = Join-Path $BackendDir ".env"

if (-not (Test-Path (Join-Path $BackendDir "app\main.py"))) {
    Write-Host "[ERROR] Backend entrypoint not found at: $BackendDir\app\main.py" -ForegroundColor Red
    exit 1
}

if (Test-Path $VenvPython) {
    $PythonExe = $VenvPython
} elseif (Test-Path $RootVenvPython) {
    $PythonExe = $RootVenvPython
} else {
    $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
    if (-not $pythonCmd) {
        Write-Host "[ERROR] Python not found. Run .\scripts\setup-backend.ps1 first." -ForegroundColor Red
        exit 1
    }
    $PythonExe = $pythonCmd.Source
}

if (-not (Test-Path $EnvFile)) {
    Write-Host "[WARN] backend\.env not found. Run .\scripts\setup-backend.ps1 or copy backend\.env.example to backend\.env." -ForegroundColor Yellow
}

$portInUse = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($portInUse) {
    $portPids = ($portInUse | Select-Object -ExpandProperty OwningProcess -Unique) -join ", "
    Write-Host "[ERROR] Port $Port is already in use (PID: $portPids). Stop the existing service before starting." -ForegroundColor Red
    exit 1
}

Write-Host "Starting NIRIKSHA FastAPI backend on http://${BindHost}:${Port}" -ForegroundColor Cyan
Write-Host "Python: $PythonExe" -ForegroundColor Gray
Write-Host "Press Ctrl+C to stop.`n" -ForegroundColor Yellow

$uvicornArgs = @("-m", "uvicorn", "app.main:app", "--host", $BindHost, "--port", "$Port")
if ($env:OS -eq "Windows_NT") {
    # aiomqtt requires SelectorEventLoop (ProactorEventLoop lacks add_reader/add_writer)
    $uvicornArgs += @("--loop", "asyncio:SelectorEventLoop")
}
if ($Reload) {
    $uvicornArgs += "--reload"
}

Push-Location $BackendDir
try {
    & $PythonExe @uvicornArgs
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
