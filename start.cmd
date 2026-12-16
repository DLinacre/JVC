@echo off
rem Double-click to run the JVC / Bush / Vestel TV remote bridge on Windows.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org/en/download then run this again.
  pause
  exit /b 1
)
echo Starting the TV remote... the browser will open; leave this window open.
node server.js
pause
