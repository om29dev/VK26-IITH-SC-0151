<#
.SYNOPSIS
    Checks the local setup, then starts the backend and the frontend, each in its own window.
#>
$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $RootDir "backend\.env"

if (-not (Test-Path $EnvFile)) {
    Write-Host "[ERROR] backend\.env not found. Run .\scripts\setup-backend.ps1 first." -ForegroundColor Red
    exit 1
}

# Read keys only; values other than DB_NAME are never printed
$settings = @{}
foreach ($line in Get-Content $EnvFile) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
        $settings[$Matches[1]] = $Matches[2].Trim('"', "'")
    }
}

$dbHost = if ($settings["DB_HOST"]) { $settings["DB_HOST"] } else { "localhost" }
$dbPort = if ($settings["DB_PORT"]) { [int]$settings["DB_PORT"] } else { 5432 }
$dbName = $settings["DB_NAME"]

if ($dbName -like "*_test") {
    Write-Host "[ERROR] DB_NAME is '$dbName'. Tests wipe that database; point backend\.env at the real one." -ForegroundColor Red
    exit 1
}

$reachable = Test-NetConnection -ComputerName $dbHost -Port $dbPort -InformationLevel Quiet -WarningAction SilentlyContinue
if (-not $reachable) {
    Write-Host "[ERROR] PostgreSQL is not reachable at ${dbHost}:${dbPort}. Start it and retry." -ForegroundColor Red
    exit 1
}
Write-Host "PostgreSQL reachable at ${dbHost}:${dbPort} (database: $dbName)" -ForegroundColor Green

if ($settings["AUTH_MODE"] -eq "cognito") {
    foreach ($key in "COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID") {
        if (-not $settings[$key]) {
            Write-Host "[WARN] AUTH_MODE=cognito but $key is empty; sign-in will fail. Run python infra\scripts\deploy.py --accounts." -ForegroundColor Yellow
        }
    }
}
if (-not $settings["LOCAL_DATA_KEY"]) {
    Write-Host "[WARN] LOCAL_DATA_KEY is empty; encrypted phone numbers cannot be stored." -ForegroundColor Yellow
}

$shell = (Get-Process -Id $PID).Path
foreach ($name in "start-backend.ps1", "start-frontend.ps1") {
    Start-Process $shell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot $name)
}

Write-Host "`nBackend:  http://127.0.0.1:8000" -ForegroundColor Cyan
Write-Host "Frontend: http://localhost:5173" -ForegroundColor Cyan
