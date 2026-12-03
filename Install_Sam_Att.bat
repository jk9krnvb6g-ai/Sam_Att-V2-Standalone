@echo off
setlocal EnableExtensions

echo ============================================================================
echo  Sam_Att V2 Standalone - Windows Server 2025 Production Installer Launcher
echo  Hospital: Samchuk Hospital (Standard: SAM-DEV V1.3 FINAL EDITION)
echo  Target Root: D:\WebApps\Sam_Att
echo  HTTPS Port : 4101
echo ============================================================================

net session >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Administrator privileges are required.
    echo Please right-click Install_Sam_Att.bat and select "Run as administrator".
    exit /b 1
)

set "PS_SCRIPT=%~dp0..\PowerShell\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0PowerShell\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\PowerShell\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\PowerShell\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\PowerShell\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\PowerShell\Install_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\Install_Sam_Att.ps1"

if not exist "%PS_SCRIPT%" (
    echo [ERROR] Could not locate Install_Sam_Att.ps1
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% neq 0 (
    echo.
    echo [FAILED] Install_Sam_Att.ps1 exited with error code %EXIT_CODE%.
    exit /b %EXIT_CODE%
)

echo.
echo [SUCCESS] Install_Sam_Att.ps1 completed successfully.
exit /b 0
