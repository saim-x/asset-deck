@echo off
setlocal
echo Asset Deck — Adobe Premiere Pro Installer
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Installation failed. Check the message above.
  pause
  exit /b %ERRORLEVEL%
)
echo.
pause
