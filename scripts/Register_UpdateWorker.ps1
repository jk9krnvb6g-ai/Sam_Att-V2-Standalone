<#
.SYNOPSIS
    Sam_Att V2 Standalone - Register Protected Worker, Unprivileged Build Task & P0-04 Queue ACLs
.DESCRIPTION
    Implements SAM-DEV V1.2 P0-03 and P0-04:
    - Installs privileged worker scripts into protected D:\Deployments\Sam_Att\worker\
      owned strictly by NT AUTHORITY\SYSTEM and BUILTIN\Administrators.
    - Creates/configures unprivileged local build account 'SamAttBuilder' and Scheduled Task
      'SamAttBuildStage' running Stage_Build_Sam_Att.ps1 (NEVER SYSTEM).
    - Enforces strict least-privilege NTFS ACLs with explicit $LASTEXITCODE verification:
      * requests\pending           -> NetworkService:(OI)(CI)(RX,W) (create-only, NO Modify/Delete)
      * requests\processing        -> SYSTEM & Administrators Full ONLY
      * requests\processed/rejected/ledger -> NetworkService:(OI)(CI)R (Worker-only write)
      * state\deploy_jobs & audit  -> NetworkService:(OI)(CI)R
      * state\web_submissions      -> NetworkService:(OI)(CI)M
      * approved-releases.json     -> NetworkService:R, SamAttBuilder:R
      * worker\                    -> SYSTEM & Administrators Full ONLY
      * staging\                   -> SYSTEM & Administrators Full, SamAttBuilder:(OI)(CI)M
    - Registers Scheduled Task 'SamAttUpdateWorker' running as NT AUTHORITY\SYSTEM pointing
      strictly to protected D:\Deployments\Sam_Att\worker\UpdateWorker.ps1.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
    [string]$BuildAccount = "SamAttBuilder",
    [string]$TaskName = "SamAttUpdateWorker",
    [string]$BuildTaskName = "SamAttBuildStage",
    [string]$NodeExecutablePath = "",
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

function Invoke-IcaclsStrict {
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [Parameter(Mandatory = $true)][string[]]$ArgsList
    )
    & icacls $TargetPath @ArgsList | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "ICACLS_FAILED: icacls failed on '$TargetPath' ($($ArgsList -join ' ')) with exit code $LASTEXITCODE."
    }
}

$AppDir                 = Join-Path $SamAttRoot "App"
$WorkerDir              = Join-Path $DeploymentsDir "worker"
$WorkerScriptsDir       = Join-Path $WorkerDir "scripts"
$WorkerVerifierDir       = Join-Path $WorkerDir "verifier"
$BootstrapDir            = Join-Path $DeploymentsDir "bootstrap"
$ArtifactsDir            = Join-Path $DeploymentsDir "artifacts"
$DeployLogsDir           = Join-Path $DeploymentsDir "logs"
$StagingDir              = Join-Path $DeploymentsDir "staging"
$RequestsDir             = Join-Path $DeploymentsDir "requests"
$RequestsPendingDir      = Join-Path $RequestsDir "pending"
$RequestsProcessingDir   = Join-Path $RequestsDir "processing"
$RequestsProcessedDir    = Join-Path $RequestsDir "processed"
$RequestsRejectedDir     = Join-Path $RequestsDir "rejected"
$RequestsLedgerDir       = Join-Path $RequestsDir "ledger"
$StateDir                = Join-Path $DeploymentsDir "state"
$StateJobsDir            = Join-Path $StateDir "deploy_jobs"
$StateAuditDir           = Join-Path $StateDir "audit"
$StateWebSubmissionsDir  = Join-Path $StateDir "web_submissions"
$PolicySrc               = Join-Path $AppDir "approved-releases.json"
$PolicyDst               = Join-Path $DeploymentsDir "approved-releases.json"
$WorkerScriptDest        = Join-Path $WorkerDir "UpdateWorker.ps1"
$StageScriptPath         = Join-Path $AppDir "scripts\Stage_Build_Sam_Att.ps1"

$isDryRunMode = ($DryRun -or $WhatIfPreference)
if ($isDryRunMode) {
    Write-Host "[DRY-RUN] Would create P0-04 queue/state/worker/bootstrap/artifacts/logs/staging folders under $DeploymentsDir, copy privileged scripts & verifier runtime to $WorkerDir, apply least-privilege icacls with LASTEXITCODE checks, ensure unprivileged build user '$BuildAccount' + task '$BuildTaskName', and register '$TaskName' as NT AUTHORITY\SYSTEM pointing to '$WorkerScriptDest'." -ForegroundColor Yellow
    exit 0
}

foreach ($dir in @(
    $DeploymentsDir, $WorkerDir, $WorkerScriptsDir, $WorkerVerifierDir, $BootstrapDir, $ArtifactsDir, $DeployLogsDir, $StagingDir,
    $RequestsDir, $RequestsPendingDir, $RequestsProcessingDir, $RequestsProcessedDir, $RequestsRejectedDir, $RequestsLedgerDir,
    $StateDir, $StateJobsDir, $StateAuditDir, $StateWebSubmissionsDir
)) {
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
}

if ((Test-Path -LiteralPath $PolicySrc) -and (-not (Test-Path -LiteralPath $PolicyDst))) {
    Copy-Item -LiteralPath $PolicySrc -Destination $PolicyDst -Force
}

# Copy privileged worker scripts into protected worker\ folder
$sourceRoot = $AppDir
if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot "scripts\UpdateWorker.ps1"))) {
    $sourceRoot = Split-Path -Parent $PSScriptRoot
}
function Resolve-WorkerSourceScript {
    param([string]$Root, [string]$FileName)
    $migCandidate = Join-Path $Root ("scripts\migration\" + $FileName)
    if (Test-Path -LiteralPath $migCandidate -PathType Leaf) { return $migCandidate }
    return (Join-Path $Root $FileName)
}
$workerFiles = @(
    @{ Src = (Join-Path $sourceRoot "scripts\UpdateWorker.ps1");                  Dst = (Join-Path $WorkerDir "UpdateWorker.ps1") },
    @{ Src = (Resolve-WorkerSourceScript -Root $sourceRoot -FileName "Deploy_Sam_Att.ps1");      Dst = (Join-Path $WorkerDir "Deploy_Sam_Att.ps1") },
    @{ Src = (Resolve-WorkerSourceScript -Root $sourceRoot -FileName "Rollback_Sam_Att.ps1");    Dst = (Join-Path $WorkerDir "Rollback_Sam_Att.ps1") },
    @{ Src = (Resolve-WorkerSourceScript -Root $sourceRoot -FileName "Backup_Sam_Att.ps1");      Dst = (Join-Path $WorkerDir "Backup_Sam_Att.ps1") },
    @{ Src = (Resolve-WorkerSourceScript -Root $sourceRoot -FileName "HealthCheck_Sam_Att.ps1"); Dst = (Join-Path $WorkerDir "HealthCheck_Sam_Att.ps1") },
    @{ Src = (Join-Path $sourceRoot "scripts\LifecycleLock.ps1");                 Dst = (Join-Path $WorkerScriptsDir "LifecycleLock.ps1") },
    @{ Src = (Join-Path $sourceRoot "scripts\BootstrapRuntime.ps1");              Dst = (Join-Path $WorkerScriptsDir "BootstrapRuntime.ps1") },
    @{ Src = (Join-Path $sourceRoot "scripts\ReleaseIdentity.ps1");               Dst = (Join-Path $WorkerScriptsDir "ReleaseIdentity.ps1") },
    @{ Src = (Join-Path $sourceRoot "scripts\RootResolver.ps1");                  Dst = (Join-Path $WorkerScriptsDir "RootResolver.ps1") }
)
foreach ($wf in $workerFiles) {
    if (-not (Test-Path -LiteralPath $wf.Src)) {
        throw "WORKER_SOURCE_MISSING: Required worker script '$($wf.Src)' not found."
    }
    Copy-Item -LiteralPath $wf.Src -Destination $wf.Dst -Force
}

# Populate immutable SYSTEM-owned verifier copy under worker\verifier\ when source has cli-stage.ts & tsx
$workerBootstrapHelper = Join-Path $WorkerScriptsDir "BootstrapRuntime.ps1"
if (Test-Path -LiteralPath $workerBootstrapHelper) {
    . $workerBootstrapHelper
}
$srcCliStage = Join-Path $sourceRoot "backend\src\modules\deployment\cli-stage.ts"
$srcTsxLoader = Join-Path $sourceRoot "node_modules\tsx\dist\loader.mjs"
if ((Test-Path -LiteralPath $srcCliStage -PathType Leaf) -and (Test-Path -LiteralPath $srcTsxLoader -PathType Leaf)) {
    Invoke-SamAttRobocopyMirror -SourceDir $sourceRoot -DestDir $WorkerVerifierDir -Mirror -FailureCode "WORKER_VERIFIER_COPY_FAILED"
}

# Ensure unprivileged local build account SamAttBuilder exists (least privilege, never Administrators/SYSTEM)
$buildUserObj = Get-LocalUser -Name $BuildAccount -ErrorAction SilentlyContinue
if ($null -eq $buildUserObj) {
    $rngBytes = New-Object byte[] 24
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($rngBytes)
    $rng.Dispose()
    $rawPass = ([Convert]::ToBase64String($rngBytes)) + "!aA1"
    $secPass = ConvertTo-SecureString $rawPass -AsPlainText -Force
    New-LocalUser -Name $BuildAccount -Password $secPass -FullName "Sam_Att Unprivileged Build Account" -Description "Runs isolated staging build/test tasks without SYSTEM privileges" -PasswordNeverExpires -UserMayNotChangePassword | Out-Null
}

# Enforce P0-04 NTFS ACLs strictly (checking $LASTEXITCODE on every single icacls call)
Invoke-IcaclsStrict -TargetPath $DeploymentsDir         -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:RX", "${BuildAccount}:RX")
Invoke-IcaclsStrict -TargetPath $WorkerDir              -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F")
Invoke-IcaclsStrict -TargetPath $WorkerVerifierDir      -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F")
Invoke-IcaclsStrict -TargetPath $BootstrapDir           -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${BuildAccount}:(OI)(CI)M", "${ServiceAccount}:(OI)(CI)RX")
Invoke-IcaclsStrict -TargetPath $ArtifactsDir           -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${BuildAccount}:(OI)(CI)M")
Invoke-IcaclsStrict -TargetPath $DeployLogsDir          -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${BuildAccount}:(OI)(CI)M", "${ServiceAccount}:(OI)(CI)RX")
Invoke-IcaclsStrict -TargetPath $StagingDir             -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${BuildAccount}:(OI)(CI)M")
Invoke-IcaclsStrict -TargetPath $RequestsDir            -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:RX")
Invoke-IcaclsStrict -TargetPath $RequestsPendingDir     -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)(RX,W)")
Invoke-IcaclsStrict -TargetPath $RequestsProcessingDir  -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F")
Invoke-IcaclsStrict -TargetPath $RequestsProcessedDir   -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)R")
Invoke-IcaclsStrict -TargetPath $RequestsRejectedDir    -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)R")
Invoke-IcaclsStrict -TargetPath $RequestsLedgerDir      -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)R")
Invoke-IcaclsStrict -TargetPath $StateDir               -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:RX")
Invoke-IcaclsStrict -TargetPath $StateJobsDir           -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)R")
Invoke-IcaclsStrict -TargetPath $StateAuditDir          -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)R")
Invoke-IcaclsStrict -TargetPath $StateWebSubmissionsDir -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "${ServiceAccount}:(OI)(CI)M")

if (Test-Path -LiteralPath $PolicyDst) {
    Invoke-IcaclsStrict -TargetPath $PolicyDst -ArgsList @("/inheritance:r", "/grant:r", "*S-1-5-18:F", "*S-1-5-32-544:F", "${ServiceAccount}:R", "${BuildAccount}:R")
}

# Grant Read+Execute on AppDir to SamAttBuilder so Stage_Build_Sam_Att.ps1 can read policy/cli-stage without write access
if (Test-Path -LiteralPath $AppDir) {
    Invoke-IcaclsStrict -TargetPath $AppDir -ArgsList @("/grant", "${BuildAccount}:(OI)(CI)RX")
}

# Register Scheduled Task 1: SamAttUpdateWorker (NT AUTHORITY\SYSTEM -> protected worker\UpdateWorker.ps1)
$nodeArgSuffix = if (-not [string]::IsNullOrWhiteSpace($NodeExecutablePath)) { " -NodeExecutablePath `"$NodeExecutablePath`"" } else { "" }
$workerActionArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$WorkerScriptDest`"$nodeArgSuffix"
$workerAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $workerActionArgs
$triggerStartup = New-ScheduledTaskTrigger -AtStartup
$triggerRepeat  = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$workerPrincipal = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$workerSettings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

Register-ScheduledTask -TaskName $TaskName -Action $workerAction -Trigger @($triggerStartup, $triggerRepeat) -Principal $workerPrincipal -Settings $workerSettings -Force | Out-Null

# Register Scheduled Task 2: SamAttBuildStage (Unprivileged SamAttBuilder -> Stage_Build_Sam_Att.ps1)
if (Test-Path -LiteralPath $StageScriptPath) {
    $buildActionArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$StageScriptPath`"$nodeArgSuffix"
    $buildAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $buildActionArgs
    $buildPrincipal = New-ScheduledTaskPrincipal -UserId $BuildAccount -LogonType S4U -RunLevel Limited
    $buildSettings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    Register-ScheduledTask -TaskName $BuildTaskName -Action $buildAction -Principal $buildPrincipal -Settings $buildSettings -Force | Out-Null
}

Write-Host "[OK] Installed protected worker in '$WorkerDir', configured '$BuildTaskName' ($BuildAccount), registered '$TaskName' (SYSTEM), and verified P0-04 NTFS ACLs." -ForegroundColor Green
exit 0
