param(
    [string]$PgBin = "C:\Progra~1\PostgreSQL\16\bin",
    [string]$DataDir = ".\data\postgres-local",
    [string]$User = "voice_agent",
    [int]$Port = 55432
)

# Legacy recovery and migration helper only. Production persistence uses Cloudflare D1.

$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$resolvedDataDir = Join-Path $root $DataDir
$postgres = Join-Path $PgBin "postgres.exe"
$pgIsReady = Join-Path $PgBin "pg_isready.exe"

if (-not (Test-Path $postgres)) {
    throw "postgres.exe not found: $postgres"
}
if (-not (Test-Path $pgIsReady)) {
    throw "pg_isready.exe not found: $pgIsReady"
}
if (-not (Test-Path (Join-Path $resolvedDataDir "postgresql.conf"))) {
    throw "Local PostgreSQL data directory is not initialized. Run .\scripts\init_local_postgres.ps1 first."
}

$pidFile = Join-Path $resolvedDataDir "postmaster.pid"
if (Test-Path $pidFile) {
    $existingPid = (Get-Content -LiteralPath $pidFile -First 1)
    $existingProcess = if ($existingPid) {
        Get-Process -Id ([int]$existingPid) -ErrorAction SilentlyContinue
    }
    if ($existingProcess -and $existingProcess.ProcessName -ieq "postgres") {
        Write-Host "Local PostgreSQL is already running with PID $existingPid."
        exit 0
    } else {
        if ($existingProcess) {
            Write-Warning "Ignoring stale PostgreSQL PID $existingPid now owned by $($existingProcess.ProcessName)."
        }
        Remove-Item -LiteralPath $pidFile -Force
    }
}

cmd.exe /c start "" /B "$postgres" -D "$resolvedDataDir"

$ready = $false
for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Seconds 1
    & $pgIsReady -h 127.0.0.1 -p $Port -U $User | Out-Null
    if ($LASTEXITCODE -eq 0) {
        $ready = $true
        break
    }
}
if (-not $ready) {
    throw "Local PostgreSQL did not become ready."
}
Write-Host "Local PostgreSQL started."
