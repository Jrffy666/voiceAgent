@echo off
setlocal
set PYTHONDONTWRITEBYTECODE=1
cd /d "%~dp0\.."
set PYTHONPATH=%CD%\src
"C:\Users\20120\anaconda3\envs\torch-gpu\python.exe" -m uvicorn voice_agent.api.qwen_server:app --host 127.0.0.1 --port 8001
