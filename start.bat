@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

if not defined PORT set PORT=3000
start "" cmd /c "ping 127.0.0.1 -n 3 >nul & start http://localhost:%PORT%"
node server.js
if errorlevel 1 pause
