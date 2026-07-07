@echo off
setlocal
set PYTHONDONTWRITEBYTECODE=1
"C:\Users\20120\anaconda3\envs\torch-gpu\python.exe" "%~dp0check_llm_cli.py" %*
