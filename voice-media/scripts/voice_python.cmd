@echo off
setlocal

set "ENVROOT=C:\Users\20120\anaconda3\envs\torch-gpu"
if not "%VOICE_AGENT_TORCH_GPU_ENV%"=="" set "ENVROOT=%VOICE_AGENT_TORCH_GPU_ENV%"

if not exist "%ENVROOT%\python.exe" (
  echo Python executable not found: %ENVROOT%\python.exe 1>&2
  exit /b 1
)

set "PATH=%ENVROOT%;%ENVROOT%\Library\bin;%ENVROOT%\Scripts;%PATH%"
"%ENVROOT%\python.exe" %*
exit /b %ERRORLEVEL%

