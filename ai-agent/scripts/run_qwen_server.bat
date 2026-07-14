@echo off
setlocal
set PYTHONDONTWRITEBYTECODE=1
cd /d "%~dp0\.."
set PYTHONPATH=%CD%\src
if "%QWEN_API_KEY%"=="" (
  echo QWEN_API_KEY must be set before starting the server.
  exit /b 1
)
if "%QWEN_MODEL_ID%"=="" set QWEN_MODEL_ID=qwen3.5-2b
if "%QWEN_PYTHON%"=="" (
  set PYTHON_EXE=python
) else (
  set PYTHON_EXE=%QWEN_PYTHON%
)
"%PYTHON_EXE%" -m uvicorn qwen_api.app:app --host 127.0.0.1 --port 8001
