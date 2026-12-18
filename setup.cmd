@echo off
rem PD4ML + Jodit: installs the npm packages, then checks Java, PD4ML and the fonts.
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 18 or newer from https://nodejs.org and run this again.
  exit /b 1
)
if not exist node_modules\express (
  echo Installing the npm packages ...
  call npm install --omit=dev
  if errorlevel 1 exit /b 1
)
node scripts\setup.js %*
exit /b %errorlevel%
