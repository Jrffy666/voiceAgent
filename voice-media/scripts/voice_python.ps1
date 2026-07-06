param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$PythonArgs
)

$ErrorActionPreference = "Stop"

$defaultEnvRoot = "C:\Users\20120\anaconda3\envs\torch-gpu"
$candidateEnvRoot = if ($env:VOICE_AGENT_TORCH_GPU_ENV) {
  $env:VOICE_AGENT_TORCH_GPU_ENV
} else {
  $defaultEnvRoot
}

$python = Join-Path $candidateEnvRoot "python.exe"
if (-not (Test-Path -LiteralPath $python)) {
  $candidateEnvRoot = $defaultEnvRoot
  $python = Join-Path $candidateEnvRoot "python.exe"
}
if (-not (Test-Path -LiteralPath $python)) {
  throw "Python executable not found: $python"
}

$pathParts = @(
  $candidateEnvRoot,
  (Join-Path $candidateEnvRoot "Library\bin"),
  (Join-Path $candidateEnvRoot "Scripts"),
  $env:Path
)
$voicePath = ($pathParts -join ";")
$env:Path = $voicePath
$env:PATH = $voicePath
[Environment]::SetEnvironmentVariable("Path", $voicePath, "Process")
[Environment]::SetEnvironmentVariable("PATH", $voicePath, "Process")

& $python @PythonArgs
exit $LASTEXITCODE
