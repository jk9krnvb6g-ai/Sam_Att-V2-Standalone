@echo off
setlocal EnableExtensions

echo ============================================================================
echo  Sam_Att V2 Standalone - Application-Only Rollback Launcher (SAM-DEV V1.3)
echo  Hospital: Samchuk Hospital
echo  Policy  : Restores verified AppSnapshot with SHA-256 manifest check.
echo            Never restores or modifies MySQL database automatically.
echo ============================================================================

net session >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Administrator privileges are required.
    echo Please right-click Rollback_Sam_Att.bat and select "Run as administrator".
    exit /b 1
)

set "PS_SCRIPT=%~dp0..\PowerShell\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0PowerShell\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\PowerShell\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\PowerShell\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\PowerShell\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\PowerShell\Rollback_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\Rollback_Sam_Att.ps1"

if not exist "%PS_SCRIPT%" (
    echo [ERROR] Could not locate Rollback_Sam_Att.ps1
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% neq 0 (
    echo.
    echo [FAILED] Rollback_Sam_Att.ps1 exited with error code %EXIT_CODE%.
    exit /b %EXIT_CODE%
)

echo.
echo [SUCCESS] Rollback_Sam_Att.ps1 completed successfully.
exit /b 0
