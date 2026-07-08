param(
    [string]$PgBin = "C:\Progra~1\PostgreSQL\16\bin",
    [string]$PgDataDir = ".\data\postgres-local",
    [string]$PgDatabase = "voice_agent",
    [string]$PgUser = "voice_agent",
    [string]$PgPassword = "voice_agent",
    [int]$PgPort = 55432,
    [string]$PythonExe = "C:\Users\20120\anaconda3\envs\torch-gpu\python.exe",
    [int]$AgentPort = 8001,
    [int]$TtsPort = 8002,
    [int]$BackendPort = 3000,
    [int]$FrontendPort = 5173,
    [switch]$SkipBuild,
    [switch]$SkipTts,
    [switch]$Restart
)

$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LogsDir = Join-Path $Root "logs"
$PgDataPath = Join-Path $Root $PgDataDir
$CmdExe = Join-Path $env:SystemRoot "System32\cmd.exe"
$script:LastStartedProcessId = $null
$script:TtsAvailable = $false
$script:TtsStartupError = $null

if (-not (Test-Path $LogsDir)) {
    New-Item -ItemType Directory -Path $LogsDir | Out-Null
}

function Write-Step {
    param([string]$Message)
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Get-ListeningPids {
    param([int]$Port)

    $matches = netstat -ano | Select-String -Pattern "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+(\d+)\s*$"
    $pids = @()
    foreach ($match in $matches) {
        $pidText = $match.Matches[0].Groups[1].Value
        if ($pidText) {
            $pids += [int]$pidText
        }
    }
    return $pids | Select-Object -Unique
}

function Test-PortListening {
    param([int]$Port)
    return @((Get-ListeningPids -Port $Port)).Count -gt 0
}

function Stop-PortIfRequested {
    param(
        [string]$Name,
        [int]$Port
    )

    if (-not $Restart) {
        return
    }

    $pids = @(Get-ListeningPids -Port $Port)
    foreach ($processId in $pids) {
        Write-Host "Stopping $Name on port $Port, PID $processId"
        Stop-Process -Id $processId -Force
    }

    for ($i = 0; $i -lt 30; $i++) {
        if (-not (Test-PortListening -Port $Port)) {
            return
        }
        Start-Sleep -Seconds 1
    }
    throw "$Name port $Port is still in use after stop."
}

function Start-CmdService {
    param(
        [string]$Name,
        [string]$WorkingDirectory,
        [string[]]$Lines
    )

    $safeName = $Name.ToLowerInvariant().Replace(" ", "-")
    $cmdPath = Join-Path $LogsDir "run-$safeName.cmd"
    $logPath = Join-Path $LogsDir "$safeName.log"

    $content = @("@echo off", "cd /d `"$WorkingDirectory`"") + $Lines
    Set-Content -LiteralPath $cmdPath -Value $content -Encoding ASCII

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $CmdExe
    $psi.Arguments = "/c `"$cmdPath`""
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true

    $process = [System.Diagnostics.Process]::Start($psi)
    if (-not $process) {
        throw "Failed to start $Name."
    }

    Write-Host "$Name started, PID $($process.Id), log: $logPath"
    $script:LastStartedProcessId = $process.Id
}

function Wait-Port {
    param(
        [string]$Name,
        [int]$Port,
        [int]$TimeoutSeconds = 120
    )

    for ($i = 0; $i -lt $TimeoutSeconds; $i++) {
        if (Test-PortListening -Port $Port) {
            Write-Host "$Name is listening on 127.0.0.1:$Port"
            return
        }
        Start-Sleep -Seconds 1
    }
    throw "$Name did not start listening on port $Port within $TimeoutSeconds seconds."
}

function Wait-HttpOk {
    param(
        [string]$Name,
        [string]$Url,
        [scriptblock]$Ready,
        [int]$TimeoutSeconds = 180,
        [int]$ProcessId = 0
    )

    for ($i = 0; $i -lt $TimeoutSeconds; $i++) {
        try {
            $body = Invoke-RestMethod -Uri $Url -TimeoutSec 3
            if (& $Ready $body) {
                Write-Host "$Name is ready: $Url"
                return $body
            }
        }
        catch {
            # Service may still be booting.
        }
        if ($ProcessId -gt 0 -and -not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) {
            throw "$Name process exited before becoming ready: $Url"
        }
        Start-Sleep -Seconds 1
    }
    throw "$Name did not become ready: $Url"
}

function Ensure-NpmInstall {
    param([string]$Directory)

    if (-not (Test-Path (Join-Path $Directory "node_modules"))) {
        Push-Location $Directory
        try {
            npm.cmd install
            if ($LASTEXITCODE -ne 0) {
                throw "npm install failed in $Directory with exit code $LASTEXITCODE"
            }
        }
        finally {
            Pop-Location
        }
    }
}

function Ensure-PostgresInitialized {
    $initdb = Join-Path $PgBin "initdb.exe"
    $createdb = Join-Path $PgBin "createdb.exe"
    $psql = Join-Path $PgBin "psql.exe"
    $postgresqlConf = Join-Path $PgDataPath "postgresql.conf"

    foreach ($tool in @($initdb, $createdb, $psql)) {
        if (-not (Test-Path $tool)) {
            throw "PostgreSQL tool not found: $tool"
        }
    }

    if (-not (Test-Path $PgDataPath)) {
        New-Item -ItemType Directory -Path $PgDataPath | Out-Null
    }

    if (-not (Test-Path $postgresqlConf)) {
        $pwFile = Join-Path $env:TEMP "voice-agent-pg-pw.txt"
        Set-Content -LiteralPath $pwFile -Value $PgPassword -Encoding ASCII
        try {
            & $initdb -D $PgDataPath -U $PgUser -A scram-sha-256 --pwfile $pwFile --encoding UTF8 --locale C
        }
        finally {
            Remove-Item -LiteralPath $pwFile -Force -ErrorAction SilentlyContinue
        }
    }

    $confText = Get-Content -LiteralPath $postgresqlConf -Raw
    if ($confText -notmatch "voiceAgent local settings") {
        Add-Content -LiteralPath $postgresqlConf -Value @"

# voiceAgent local settings
listen_addresses = '127.0.0.1'
port = $PgPort
timezone = 'Asia/Shanghai'
log_timezone = 'Asia/Shanghai'
"@
    }
}

function Start-Postgres {
    Write-Step "Starting PostgreSQL"

    Stop-PortIfRequested -Name "PostgreSQL" -Port $PgPort
    Ensure-PostgresInitialized

    if (-not (Test-PortListening -Port $PgPort)) {
        $pidFile = Join-Path $PgDataPath "postmaster.pid"
        if (Test-Path $pidFile) {
            $existingPid = Get-Content -LiteralPath $pidFile -First 1
            if (-not ($existingPid -and (Get-Process -Id ([int]$existingPid) -ErrorAction SilentlyContinue))) {
                Remove-Item -LiteralPath $pidFile -Force
            }
        }

        $postgres = Join-Path $PgBin "postgres.exe"
        if (-not (Test-Path $postgres)) {
            throw "postgres.exe not found: $postgres"
        }

        Start-CmdService -Name "postgres" -WorkingDirectory $PgDataPath -Lines @(
            "`"$postgres`" -D `"$PgDataPath`" >> `"$LogsDir\postgres.log`" 2>&1"
        )
    }

    $pgIsReady = Join-Path $PgBin "pg_isready.exe"
    for ($i = 0; $i -lt 120; $i++) {
        & $pgIsReady -h 127.0.0.1 -p $PgPort -U $PgUser | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "PostgreSQL is ready on 127.0.0.1:$PgPort"
            break
        }
        Start-Sleep -Seconds 1
        if ($i -eq 119) {
            throw "PostgreSQL did not become ready on port $PgPort."
        }
    }

    $psql = Join-Path $PgBin "psql.exe"
    $createdb = Join-Path $PgBin "createdb.exe"
    $env:PGPASSWORD = $PgPassword
    try {
        $dbExists = & $psql -h 127.0.0.1 -p $PgPort -U $PgUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$PgDatabase'"
        if ($dbExists.Trim() -ne "1") {
            & $createdb -h 127.0.0.1 -p $PgPort -U $PgUser -O $PgUser $PgDatabase
        }
    }
    finally {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    }
}

function Build-Backend {
    $backendDir = Join-Path $Root "backend"
    Ensure-NpmInstall -Directory $backendDir
    Push-Location $backendDir
    try {
        npm.cmd run db:init
        if ($LASTEXITCODE -ne 0) {
            throw "backend db:init failed with exit code $LASTEXITCODE"
        }
        if (-not $SkipBuild) {
            npm.cmd run build
            if ($LASTEXITCODE -ne 0) {
                throw "backend build failed with exit code $LASTEXITCODE"
            }
        }
    }
    finally {
        Pop-Location
    }
}

function Start-Agent {
    Write-Step "Starting ai-agent"

    Stop-PortIfRequested -Name "ai-agent" -Port $AgentPort
    if (Test-PortListening -Port $AgentPort) {
        Write-Host "ai-agent is already listening on 127.0.0.1:$AgentPort"
    }
    else {
        if (-not (Test-Path $PythonExe)) {
            throw "Python executable not found: $PythonExe"
        }

        $agentDir = Join-Path $Root "ai-agent"
        $agentSrc = Join-Path $agentDir "src"
        Start-CmdService -Name "ai-agent" -WorkingDirectory $agentDir -Lines @(
            "set PYTHONDONTWRITEBYTECODE=1",
            "set PYTHONPATH=$agentSrc",
            "set QWEN_MODEL_ID=qwen3.5-2b",
            "`"$PythonExe`" -m uvicorn voice_agent.api.qwen_server:app --host 127.0.0.1 --port $AgentPort >> `"$LogsDir\ai-agent.log`" 2>&1"
        )
    }

    Wait-HttpOk -Name "ai-agent" -Url "http://127.0.0.1:$AgentPort/health" -TimeoutSeconds 300 -Ready {
        param($body)
        return $body.status -eq "ok" -and $body.model_loaded -eq $true
    } | Out-Null
}

function Start-Tts {
    Write-Step "Starting TTS"

    $ttsProcessId = 0
    Stop-PortIfRequested -Name "TTS" -Port $TtsPort
    if (Test-PortListening -Port $TtsPort) {
        Write-Host "TTS is already listening on 127.0.0.1:$TtsPort"
        $script:TtsAvailable = $true
    }
    else {
        if (-not (Test-Path $PythonExe)) {
            throw "Python executable not found: $PythonExe"
        }

        $voiceDir = Join-Path $Root "voice-media"
        $envRoot = Split-Path -Parent $PythonExe
        $audioBin = Join-Path $envRoot "Library\bin"
        $pythonScripts = Join-Path $envRoot "Scripts"
        Start-CmdService -Name "tts" -WorkingDirectory $voiceDir -Lines @(
            "set PYTHONDONTWRITEBYTECODE=1",
            "set `"PATH=$envRoot;$audioBin;$pythonScripts;%PATH%`"",
            "set TTS_PORT=$TtsPort",
            "`"$PythonExe`" -u scripts\tts_server.py >> `"$LogsDir\tts.log`" 2>&1"
        )
        $ttsProcessId = if ($script:LastStartedProcessId) { [int]$script:LastStartedProcessId } else { 0 }
    }

    Wait-HttpOk -Name "TTS" -Url "http://127.0.0.1:$TtsPort/health" -TimeoutSeconds 300 -Ready {
        param($body)
        return $body.status -eq "ok" -and $body.model_loaded -eq $true
    } -ProcessId $ttsProcessId | Out-Null
    $script:TtsAvailable = $true
}

function Start-Backend {
    Write-Step "Starting backend"

    Stop-PortIfRequested -Name "backend" -Port $BackendPort
    if (Test-PortListening -Port $BackendPort) {
    Write-Host "backend is already listening on 127.0.0.1:$BackendPort"
    }
    else {
        $backendDir = Join-Path $Root "backend"
        $ttsEnabledValue = if ($script:TtsAvailable) { "true" } else { "false" }
        Start-CmdService -Name "backend" -WorkingDirectory $backendDir -Lines @(
            "set PORT=$BackendPort",
            "set AI_AGENT_URL=http://127.0.0.1:$AgentPort",
            "set TTS_SERVICE_URL=http://127.0.0.1:$TtsPort",
            "set TTS_ENABLED=$ttsEnabledValue",
            "node dist\index.js >> `"$LogsDir\backend.log`" 2>&1"
        )
    }

    Wait-HttpOk -Name "backend" -Url "http://127.0.0.1:$BackendPort/health" -TimeoutSeconds 120 -Ready {
        param($body)
        return $body.status -eq "ok"
    } | Out-Null
}

function Build-Frontend {
    $frontendDir = Join-Path $Root "frontend"
    Ensure-NpmInstall -Directory $frontendDir

    if ($SkipBuild) {
        return
    }

    Push-Location $frontendDir
    try {
        $env:VITE_API_BASE_URL = "http://127.0.0.1:$BackendPort"
        npm.cmd run build
        if ($LASTEXITCODE -ne 0) {
            throw "frontend build failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Remove-Item Env:VITE_API_BASE_URL -ErrorAction SilentlyContinue
        Pop-Location
    }
}

function Start-Frontend {
    Write-Step "Starting frontend"

    Stop-PortIfRequested -Name "frontend" -Port $FrontendPort
    if (Test-PortListening -Port $FrontendPort) {
        Write-Host "frontend is already listening on 127.0.0.1:$FrontendPort"
    }
    else {
        $frontendDir = Join-Path $Root "frontend"
        Start-CmdService -Name "frontend" -WorkingDirectory $frontendDir -Lines @(
            "node scripts\serve-dist.mjs $FrontendPort 127.0.0.1 >> `"$LogsDir\frontend.log`" 2>&1"
        )
    }

    Wait-Port -Name "frontend" -Port $FrontendPort -TimeoutSeconds 60
}

Write-Step "VoiceAgent one-click startup"
Write-Host "Project root: $Root"
Write-Host "Logs: $LogsDir"
Write-Host "Restart existing services: $Restart"
Write-Host "Skip voice-media/TTS: $SkipTts"
Write-Host "Frontend URL: http://127.0.0.1:$FrontendPort/"

Start-Postgres
Build-Backend
Start-Agent
if ($SkipTts) {
    Write-Step "Skipping voice-media/TTS"
    Stop-PortIfRequested -Name "TTS" -Port $TtsPort
    Write-Host "voice-media/TTS will not be started. Backend will run with TTS_ENABLED=false."
}
else {
    try {
        Start-Tts
    }
    catch {
        $script:TtsAvailable = $false
        $script:TtsStartupError = $_.Exception.Message
        Write-Warning "TTS failed to start. Continuing with backend TTS_ENABLED=false."
        Write-Warning "TTS error: $script:TtsStartupError"
        Write-Warning "See log: $LogsDir\tts.log"
    }
}
Start-Backend
Build-Frontend
Start-Frontend

Write-Step "All services are ready"
Write-Host "PostgreSQL: postgres://$PgUser`:******@127.0.0.1:$PgPort/$PgDatabase"
Write-Host "ai-agent:   http://127.0.0.1:$AgentPort/health"
if ($SkipTts) {
    Write-Host "TTS:        skipped (-SkipTts)"
}
elseif (-not $script:TtsAvailable) {
    Write-Host "TTS:        unavailable, backend started with TTS_ENABLED=false"
}
else {
    Write-Host "TTS:        http://127.0.0.1:$TtsPort/health"
}
Write-Host "backend:    http://127.0.0.1:$BackendPort/health"
Write-Host "frontend:   http://127.0.0.1:$FrontendPort/"
Write-Host ""
Write-Host "Open frontend: http://127.0.0.1:$FrontendPort/"
