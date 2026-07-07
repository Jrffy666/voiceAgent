@echo off
setlocal
cd /d "%~dp0\..\.."
"C:\Users\20120\anaconda3\envs\torch-gpu\python.exe" ".\ai-agent\scripts\agent_cli.py" %*
