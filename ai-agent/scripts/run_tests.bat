@echo off
setlocal
set PYTHONDONTWRITEBYTECODE=1
set PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
cd /d "%~dp0\.."
set PYTHONPATH=%CD%\src
if "%QWEN_PYTHON%"=="" (
  set PYTHON_EXE=python
) else (
  set PYTHON_EXE=%QWEN_PYTHON%
)
"%PYTHON_EXE%" -m pytest -q
