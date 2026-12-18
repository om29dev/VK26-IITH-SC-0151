<#
.SYNOPSIS
    Pushes key=value pairs from backend/.env into GitHub repository secrets via `gh secret set`.
.DESCRIPTION
    Reads backend/.env (skipping blank lines and comments) and uploads each variable
    as a GitHub Actions / repository secret without committing any secrets to git.
#>
param(
    [string]$EnvFile = (Join-Path $PSScriptRoot "..\secrets\.env")
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $EnvFile)) {
    $fallback = Join-Path $PSScriptRoot "..\backend\.env"
    if (Test-Path $fallback) { $EnvFile = $fallback }
}

if (-not (Test-Path $EnvFile)) {
    Write-Error "Env file not found: $EnvFile"
    exit 1
}

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Write-Error "GitHub CLI (gh) is not installed or not in PATH."
    exit 1
}

$count = 0
Get-Content $EnvFile | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    $idx = $line.IndexOf("=")
    if ($idx -le 0) { return }

    $key = $line.Substring(0, $idx).Trim()
    $val = $line.Substring($idx + 1).Trim()
    if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
        $val = $val.Substring(1, $val.Length - 2)
    }
    if (-not $val) { return }

    Write-Host "Setting GitHub secret: $key"
    $val | gh secret set $key
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to set GitHub secret: $key"
        exit 1
    }
    $count++
}

Write-Host "Done. Synced $count secrets to GitHub."
