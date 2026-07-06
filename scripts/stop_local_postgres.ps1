param(
    [string]$PgBin = "C:\Progra~1\PostgreSQL\16\bin",
    [string]$DataDir = ".\data\postgres-local"
)

$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$resolvedDataDir = Join-Path $root $DataDir
$pgCtl = Join-Path $PgBin "pg_ctl.exe"

if (-not (Test-Path $pgCtl)) {
    throw "pg_ctl.exe not found: $pgCtl"
}
if (-not (Test-Path (Join-Path $resolvedDataDir "postgresql.conf"))) {
    Write-Host "Local PostgreSQL data directory is not initialized."
    exit 0
}

& $pgCtl -D $resolvedDataDir stop -m fast
if ($LASTEXITCODE -eq 0) {
    exit 0
}

$pidFile = Join-Path $resolvedDataDir "postmaster.pid"
if (Test-Path $pidFile) {
    $pid = Get-Content -LiteralPath $pidFile -First 1
    if ($pid -and (Get-Process -Id ([int]$pid) -ErrorAction SilentlyContinue)) {
        Stop-Process -Id ([int]$pid) -Force
        Write-Host "Local PostgreSQL process stopped."
    }
}
