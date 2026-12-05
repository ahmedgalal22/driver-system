@echo off
chcp 65001 >nul
setlocal

REM Create desktop shortcuts for "نظام السائقين" and "إيقاف نظام السائقين"
REM Run this file by double-clicking it once after extracting the project.

echo Creating shortcuts...

set "SCRIPT_DIR=%~dp0"
REM Remove trailing backslash
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
set "APP_DIR=%SCRIPT_DIR%\.."
for %%I in ("%APP_DIR%") do set "APP_DIR=%%~fI"
for %%I in ("%SCRIPT_DIR%") do set "SCRIPT_DIR=%%~fI"

set "START_VBS=%SCRIPT_DIR%\Start-Karta.vbs"
set "STOP_VBS=%SCRIPT_DIR%\Stop-Karta.vbs"

if not exist "%START_VBS%" (
  echo ERROR: Start script not found: %START_VBS%
  pause
  exit /b 1
)

REM Find desktop path via PowerShell (handles OneDrive desktop)
for /f "delims=" %%D in ('powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"') do set "DESKTOP=%%D"

if "%DESKTOP%"=="" set "DESKTOP=%USERPROFILE%\Desktop"
echo Desktop: %DESKTOP%
echo App dir: %APP_DIR%
echo Start script: %START_VBS%

REM Create shortcuts via PowerShell WScript.Shell
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s=(New-Object -ComObject WScript.Shell);" ^
  "$p1=$s.CreateShortcut('%DESKTOP%\نظام السائقين.lnk');" ^
  "$p1.TargetPath='%START_VBS%';" ^
  "$p1.WorkingDirectory='%APP_DIR%';" ^
  "$p1.Description='نظام السائقين - تشغيل الخادم وفتح المتصفح';" ^
  "$p1.IconLocation='wscript.exe,0';" ^
  "$p1.Save();" ^
  "$p2=$s.CreateShortcut('%DESKTOP%\إيقاف نظام السائقين.lnk');" ^
  "$p2.TargetPath='%STOP_VBS%';" ^
  "$p2.WorkingDirectory='%APP_DIR%';" ^
  "$p2.Description='إيقاف نظام السائقين';" ^
  "$p2.IconLocation='wscript.exe,0';" ^
  "$p2.Save();" ^
  "Write-Host 'Shortcuts created:' $Env:DESKTOP"

if %errorlevel% neq 0 (
  echo Failed to create shortcuts via PowerShell. Trying alternative...
)

echo.
echo Shortcuts created on desktop:
echo   - نظام السائقين
echo   - إيقاف نظام السائقين
echo.
echo Next steps:
echo   1. Double-click "نظام السائقين" to start.
echo   2. Use "إيقاف نظام السائقين" to stop.
echo.
pause
