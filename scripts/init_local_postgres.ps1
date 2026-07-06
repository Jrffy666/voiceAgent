param(
    [string]$PgBin = "C:\Progra~1\PostgreSQL\16\bin",
    [string]$DataDir = ".\data\postgres-local",
    [string]$Database = "voice_agent",
    [string]$User = "voice_agent",
    [string]$Password = "voice_agent",
    [int]$Port = 55432
)

$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$resolvedDataDir = Join-Path $root $DataDir
$initdb = Join-Path $PgBin "initdb.exe"
$pgCtl = Join-Path $PgBin "pg_ctl.exe"
$postgres = Join-Path $PgBin "postgres.exe"
$createdb = Join-Path $PgBin "createdb.exe"
$psql = Join-Path $PgBin "psql.exe"
$pgIsReady = Join-Path $PgBin "pg_isready.exe"

foreach ($tool in @($initdb, $pgCtl, $postgres, $createdb, $psql, $pgIsReady)) {
    if (-not (Test-Path $tool)) {
        throw "PostgreSQL tool not found: $tool"
    }
}

if (-not (Test-Path $resolvedDataDir)) {
    New-Item -ItemType Directory -Path $resolvedDataDir | Out-Null
}

$postgresqlConf = Join-Path $resolvedDataDir "postgresql.conf"
$pwFile = Join-Path $env:TEMP "voice-agent-pg-pw.txt"
Set-Content -LiteralPath $pwFile -Value $Password -Encoding ASCII

try {
    if (-not (Test-Path $postgresqlConf)) {
        & $initdb -D $resolvedDataDir -U $User -A scram-sha-256 --pwfile $pwFile --encoding UTF8 --locale C
    }
}
finally {
    if (Test-Path $pwFile) {
        Remove-Item -LiteralPath $pwFile -Force
    }
}

$confText = Get-Content -LiteralPath $postgresqlConf -Raw
if ($confText -notmatch "voiceAgent local settings") {
    Add-Content -LiteralPath $postgresqlConf -Value @"

# voiceAgent local settings
listen_addresses = '127.0.0.1'
port = $Port
timezone = 'Asia/Shanghai'
log_timezone = 'Asia/Shanghai'
"@
}

$pidFile = Join-Path $resolvedDataDir "postmaster.pid"
$needsStart = $true
if (Test-Path $pidFile) {
    $existingPid = (Get-Content -LiteralPath $pidFile -First 1)
    if ($existingPid -and (Get-Process -Id ([int]$existingPid) -ErrorAction SilentlyContinue)) {
        $needsStart = $false
    } else {
        Remove-Item -LiteralPath $pidFile -Force
    }
}

if ($needsStart) {
    cmd.exe /c start "" /B "$postgres" -D "$resolvedDataDir"
}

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
    throw "Local PostgreSQL did not become ready on port $Port."
}

$env:PGPASSWORD = $Password
try {
    $dbExists = & $psql -h 127.0.0.1 -p $Port -U $User -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$Database'"
    if ($dbExists.Trim() -ne "1") {
        & $createdb -h 127.0.0.1 -p $Port -U $User -O $User $Database
    }
}
finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

Write-Host "Local PostgreSQL is ready:"
Write-Host "  DataDir: $resolvedDataDir"
Write-Host "  URL: postgres://$User`:$Password@127.0.0.1:$Port/$Database"
