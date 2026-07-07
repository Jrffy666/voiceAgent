@echo off
setlocal
set PYTHONDONTWRITEBYTECODE=1
cd /d "%~dp0\.."
call "%~dp0voice_python.cmd" -u "%~dp0tts_server.py"
