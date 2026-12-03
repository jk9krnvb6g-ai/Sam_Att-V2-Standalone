@echo off
setlocal EnableExtensions

echo ============================================================================
echo  Sam_Att V2 Standalone - System Readiness ^& Health Check (SAM-DEV V1.3)
echo  Hospital: Samchuk Hospital
echo  Mode    : 100%% Read-Only Verification (Commit, Policy, Preflight, Health)
echo ============================================================================

set "PS_SCRIPT=%~dp0..\PowerShell\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0PowerShell\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\PowerShell\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\PowerShell\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\PowerShell\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\PowerShell\Check_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\Check_Sam_Att.ps1"

if not exist "%PS_SCRIPT%" (
    echo [ERROR] Could not locate Check_Sam_Att.ps1
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% neq 0 (
    echo.
    echo [FAILED] Check_Sam_Att.ps1 exited with error code %EXIT_CODE%.
    exit /b %EXIT_CODE%
)

echo.
echo [SUCCESS] Check_Sam_Att.ps1 completed successfully.
exit /b 0
