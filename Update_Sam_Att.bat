@echo off
setlocal EnableExtensions

echo ============================================================================
echo  Sam_Att V2 Standalone - Controlled Update Launcher (SAM-DEV V1.3)
echo  Hospital: Samchuk Hospital
echo  Policy  : Exact Approved Git Commit Only (main/latest auto-approve forbidden)
echo  Service : SamAttV2Standalone (HTTPS Port 4101)
echo ============================================================================

net session >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Administrator privileges are required.
    echo Please right-click Update_Sam_Att.bat and select "Run as administrator".
    exit /b 1
)

set "PS_SCRIPT=%~dp0..\PowerShell\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0PowerShell\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\PowerShell\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\PowerShell\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\PowerShell\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\PowerShell\Update_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\Update_Sam_Att.ps1"

if not exist "%PS_SCRIPT%" (
    echo [ERROR] Could not locate Update_Sam_Att.ps1
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% neq 0 (
    echo.
    echo [FAILED] Update_Sam_Att.ps1 exited with error code %EXIT_CODE%.
    exit /b %EXIT_CODE%
)

echo.
echo [SUCCESS] Update_Sam_Att.ps1 completed successfully.
exit /b 0
