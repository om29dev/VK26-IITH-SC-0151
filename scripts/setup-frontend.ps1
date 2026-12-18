<#
.SYNOPSIS
    Sets up the NIRIKSHA React + Vite frontend environment.
.DESCRIPTION
    Verifies Node.js and npm availability and installs frontend packages
    inside frontend/ using npm install (or npm ci when -Clean is specified).
#>
param(
    [switch]$Clean
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$FrontendDir = Join-Path $RootDir "frontend"
$PackageJson = Join-Path $FrontendDir "package.json"

if (-not (Test-Path $PackageJson)) {
    Write-Host "[ERROR] Frontend package.json not found at: $PackageJson" -ForegroundColor Red
    exit 1
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$npmCmd = Get-Command npm -ErrorAction SilentlyContinue

if (-not $nodeCmd -or -not $npmCmd) {
    Write-Host "[ERROR] Node.js and npm must be installed and available in PATH." -ForegroundColor Red
    exit 1
}

$nodeVersion = (& $nodeCmd.Source --version).Trim()
$npmVersion = (& $npmCmd.Source --version).Trim()

Write-Host "Setting up NIRIKSHA frontend..." -ForegroundColor Cyan
Write-Host "Node: $nodeVersion | npm: $npmVersion" -ForegroundColor Gray

Push-Location $FrontendDir
try {
    if ($Clean) {
        Write-Host "Running clean install (npm ci) in frontend\..." -ForegroundColor Yellow
        & npm ci
    } else {
        Write-Host "Installing dependencies (npm install) in frontend\..." -ForegroundColor Yellow
        & npm install
    }

    if ($LASTEXITCODE -ne 0) {
        Write-Host "[ERROR] Frontend dependency installation failed." -ForegroundColor Red
        exit $LASTEXITCODE
    }
} finally {
    Pop-Location
}

Write-Host "`nFrontend setup complete. Start the dev server with: .\scripts\start-frontend.ps1" -ForegroundColor Green
