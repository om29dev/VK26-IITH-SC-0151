<#
.SYNOPSIS
    Sets up the NIRIKSHA Python backend environment.
.DESCRIPTION
    Creates a Python virtual environment in backend/.venv (unless -NoVenv is set),
    installs dependencies from backend/requirements.txt, initializes backend/.env
    from backend/.env.example if missing, and attempts PostgreSQL schema setup.
#>
param(
    [switch]$NoVenv,
    [switch]$SkipDbInit
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RootDir "backend"
$VenvDir = Join-Path $BackendDir ".venv"
$RequirementsFile = Join-Path $BackendDir "requirements.txt"
$EnvExampleFile = Join-Path $BackendDir ".env.example"
$EnvFile = Join-Path $BackendDir ".env"
$InitDbScript = Join-Path $BackendDir "scripts\init_postgres.py"

if (-not (Test-Path $BackendDir)) {
    Write-Host "[ERROR] Backend directory not found at: $BackendDir" -ForegroundColor Red
    exit 1
}

$pythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $pythonCmd) {
    Write-Host "[ERROR] Python was not found in PATH. Install Python 3.10+ and retry." -ForegroundColor Red
    exit 1
}

Write-Host "Setting up NIRIKSHA backend..." -ForegroundColor Cyan
Write-Host "Using Python: $($pythonCmd.Source)" -ForegroundColor Gray

if ($NoVenv) {
    $PythonExe = $pythonCmd.Source
    Write-Host "[1/4] Skipping virtual environment creation (-NoVenv)." -ForegroundColor Yellow
} else {
    if (-not (Test-Path $VenvDir)) {
        Write-Host "[1/4] Creating virtual environment at backend\.venv..." -ForegroundColor Yellow
        & $pythonCmd.Source -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[ERROR] Failed to create virtual environment." -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } else {
        Write-Host "[1/4] Virtual environment already exists at backend\.venv." -ForegroundColor Green
    }
    $PythonExe = Join-Path $VenvDir "Scripts\python.exe"
    if (-not (Test-Path $PythonExe)) {
        Write-Host "[ERROR] Virtual environment Python executable not found at: $PythonExe" -ForegroundColor Red
        exit 1
    }
}

Write-Host "[2/4] Upgrading pip and installing dependencies from backend\requirements.txt..." -ForegroundColor Yellow
& $PythonExe -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) {
    Write-Host "[WARN] pip upgrade returned exit code $LASTEXITCODE; continuing with requirement install." -ForegroundColor Yellow
}

& $PythonExe -m pip install -r $RequirementsFile
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] Failed to install backend dependencies." -ForegroundColor Red
    exit $LASTEXITCODE
}

$SecretsEnvFile = Join-Path $RootDir "secrets\.env"

if (-not (Test-Path $EnvFile)) {
    if (Test-Path $SecretsEnvFile) {
        Copy-Item -Path $SecretsEnvFile -Destination $EnvFile
        Write-Host "[3/4] Initialized backend\.env from secrets\.env (values not printed)." -ForegroundColor Green
    } elseif (Test-Path $EnvExampleFile) {
        Copy-Item -Path $EnvExampleFile -Destination $EnvFile
        Write-Host "[3/4] Created backend\.env from backend\.env.example. Review DB and serial/MQTT settings if needed." -ForegroundColor Green
    } else {
        Write-Host "[3/4] [WARN] Neither backend\.env nor backend\.env.example was found." -ForegroundColor Yellow
    }
} else {
    Write-Host "[3/4] backend\.env already exists (preserving existing configuration)." -ForegroundColor Green
}

if ($SkipDbInit) {
    Write-Host "[4/4] Skipping PostgreSQL schema initialization (-SkipDbInit)." -ForegroundColor Yellow
} elseif (Test-Path $InitDbScript) {
    Write-Host "[4/4] Initializing PostgreSQL database and schema..." -ForegroundColor Yellow
    Push-Location $BackendDir
    try {
        & $PythonExe $InitDbScript
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[WARN] Database initialization failed. Verify PostgreSQL is running and credentials in backend\.env are correct, then run:" -ForegroundColor Yellow
            Write-Host "       `"$PythonExe`" `"$InitDbScript`"" -ForegroundColor Gray
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[4/4] [WARN] Database init script not found at: $InitDbScript" -ForegroundColor Yellow
}

Write-Host "`nBackend setup complete. Start the server with: .\scripts\start-backend.ps1" -ForegroundColor Green
