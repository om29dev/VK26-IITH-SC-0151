<#
.SYNOPSIS
    Starts the NIRIKSHA React + Vite frontend development server.
.DESCRIPTION
    Verifies frontend/node_modules and port availability, then launches
    the Vite development server in the foreground.
#>
param(
    [string]$BindHost = "localhost",
    [int]$Port = 5173
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$FrontendDir = Join-Path $RootDir "frontend"
$NodeModulesDir = Join-Path $FrontendDir "node_modules"

if (-not (Test-Path (Join-Path $FrontendDir "package.json"))) {
    Write-Host "[ERROR] Frontend package.json not found at: $FrontendDir\package.json" -ForegroundColor Red
    exit 1
}

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
    Write-Host "[ERROR] npm was not found in PATH. Install Node.js and retry." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $NodeModulesDir)) {
    Write-Host "[ERROR] frontend\node_modules not found. Run .\scripts\setup-frontend.ps1 first." -ForegroundColor Red
    exit 1
}

$portInUse = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($portInUse) {
    $portPids = ($portInUse | Select-Object -ExpandProperty OwningProcess -Unique) -join ", "
    Write-Host "[ERROR] Port $Port is already in use (PID: $portPids). Stop the existing service before starting." -ForegroundColor Red
    exit 1
}

Write-Host "Starting NIRIKSHA Vite frontend on http://${BindHost}:${Port}" -ForegroundColor Cyan
Write-Host "Press Ctrl+C to stop.`n" -ForegroundColor Yellow

Push-Location $FrontendDir
try {
    & npm run dev -- --host $BindHost --port $Port
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
