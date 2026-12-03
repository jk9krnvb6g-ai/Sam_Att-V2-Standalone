@echo off
setlocal EnableExtensions

echo ============================================================================
echo  Sam_Att V2 Standalone - Snapshot Backup Launcher (SAM-DEV V1.3)
echo  Hospital: Samchuk Hospital
echo  Target  : D:\Backups\Sam_Att (App + Config + Service XML + SHA-256 Manifest)
echo ============================================================================

net session >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Administrator privileges are required.
    echo Please right-click Backup_Sam_Att.bat and select "Run as administrator".
    exit /b 1
)

set "PS_SCRIPT=%~dp0..\PowerShell\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0PowerShell\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\PowerShell\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\App\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\PowerShell\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%~dp0..\..\WebApps\Sam_Att\App\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\PowerShell\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_APP_DIR set "PS_SCRIPT=%SAM_ATT_APP_DIR%\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\PowerShell\Backup_Sam_Att.ps1"
if not exist "%PS_SCRIPT%" if defined SAM_ATT_ROOT set "PS_SCRIPT=%SAM_ATT_ROOT%\App\Backup_Sam_Att.ps1"

if not exist "%PS_SCRIPT%" (
    echo [ERROR] Could not locate Backup_Sam_Att.ps1
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% neq 0 (
    echo.
    echo [FAILED] Backup_Sam_Att.ps1 exited with error code %EXIT_CODE%.
    exit /b %EXIT_CODE%
)

echo.
echo [SUCCESS] Backup_Sam_Att.ps1 completed successfully.
exit /b 0
