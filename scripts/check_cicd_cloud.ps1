[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$backendDirectory = Join-Path $projectRoot "backend"
$frontendDirectory = Join-Path $projectRoot "frontend"

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory = $true)]
        [string]$WorkingDirectory,

        [Parameter(Mandatory = $true)]
        [string]$FilePath,

        [Parameter(Mandatory = $true)]
        [string[]]$ArgumentList
    )

    Push-Location $WorkingDirectory
    try {
        & $FilePath @ArgumentList
        if ($LASTEXITCODE -ne 0) {
            throw "$FilePath failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }
}

$backendWrangler = Join-Path $backendDirectory "node_modules\wrangler\bin\wrangler.js"
$frontendWrangler = Join-Path $frontendDirectory "node_modules\wrangler\bin\wrangler.js"
if (-not (Test-Path -LiteralPath $backendWrangler)) {
    throw "Backend dependencies are missing. Run 'npm.cmd ci' from backend first."
}
if (-not (Test-Path -LiteralPath $frontendWrangler)) {
    throw "Frontend dependencies are missing. Run 'npm.cmd ci' from frontend first."
}

Write-Host "Checking Cloudflare authentication..."
Invoke-CheckedCommand $backendDirectory "npx.cmd" @("wrangler", "whoami")

Write-Host "Checking the production D1 database..."
Invoke-CheckedCommand $backendDirectory "npx.cmd" @(
    "wrangler", "d1", "info", "voice-agent", "--config", "wrangler.jsonc", "--json"
)

Write-Host "Listing Queues. Confirm voice-agent-notifications and voice-agent-notifications-dlq are present..."
Invoke-CheckedCommand $backendDirectory "npx.cmd" @("wrangler", "queues", "list")

Write-Host "Listing Core Worker secret names. WECOM_WEBHOOK_URL is required..."
Invoke-CheckedCommand $backendDirectory "npx.cmd" @(
    "wrangler", "secret", "list", "--config", "wrangler.jsonc", "--format", "pretty"
)

Write-Host "Listing Vapi ingress secret names. VAPI_WEBHOOK_SECRET is required..."
Invoke-CheckedCommand $backendDirectory "npx.cmd" @(
    "wrangler", "secret", "list", "--config", "wrangler.vapi.jsonc", "--format", "pretty"
)

Write-Host "Listing frontend secret names. ACCESS_TEAM_DOMAIN, ACCESS_AUD, QWEN_BASE_URL, and QWEN_API_KEY are required..."
Invoke-CheckedCommand $frontendDirectory "npx.cmd" @(
    "wrangler", "secret", "list", "--config", "wrangler.jsonc", "--format", "pretty"
)

Write-Host "Checking the existing production migration baseline..."
Invoke-CheckedCommand $backendDirectory "npm.cmd" @("run", "d1:migrations:list:remote")
Invoke-CheckedCommand $backendDirectory "npm.cmd" @("run", "d1:baseline:check:remote")

Write-Host "Cloudflare CI/CD prerequisite checks completed successfully."
