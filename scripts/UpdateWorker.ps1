<#
.SYNOPSIS
    Sam_Att V2 Standalone - Privileged Activation Worker (SAM-DEV V1.2 P0-02/P0-03/P0-04/P0-05)
.DESCRIPTION
    Runs under NT AUTHORITY\SYSTEM (via Scheduled Task SamAttUpdateWorker) ONLY to activate
    pre-staged verified releases or execute approved rollbacks:
    - NEVER clones, builds, or runs package manager commands as SYSTEM.
    - Enforces reparse-point (symlink/junction) rejection and path confinement across queue,
      staging, ledger, policy, and backup roots.
    - Fails closed on corrupt replay ledger (CORRUPT_REPLAY_LEDGER).
    - Moves queued request from pending\ -> processing\ -> processed\ or rejected\.
    - Verifies staged-verification.json (.sha256) and approved-releases.json before calling
      Deploy_Sam_Att.ps1 -ActivateOnly or Rollback_Sam_Att.ps1 -RequireApprovedRelease.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$ApprovedReleasesPath = "",
    [string]$LockFilePath = "",
    [string]$BuildTaskName = "SamAttBuildStage",
    [switch]$DryRun,
    [switch]$SingleRun,
    [string]$ApplicationRoot = ""
)

$ErrorActionPreference = "Stop"

function Assert-NoReparsePoint {
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [string]$FailureCode = "SYMLINK_OR_JUNCTION_FORBIDDEN"
    )
    if ([string]::IsNullOrWhiteSpace($TargetPath)) { return }
    $current = [System.IO.Path]::GetFullPath($TargetPath)
    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "${FailureCode}: Path '$current' is a symbolic link or junction."
            }
        }
        $parent = Split-Path -Parent $current
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not [string]::IsNullOrWhiteSpace($ApplicationRoot)) {
    $SamAttRoot = $ApplicationRoot
}
$unifiedUpdateDir = Join-Path $SamAttRoot "Update"
$unifiedBackupsDir = Join-Path $SamAttRoot "Backups"
$unifiedManifest = Join-Path $SamAttRoot "application-manifest.json"
$useUnifiedV14Layout = (-not [string]::IsNullOrWhiteSpace($ApplicationRoot)) -or (Test-Path -LiteralPath $unifiedManifest -PathType Leaf) -or ((Test-Path -LiteralPath $unifiedUpdateDir -PathType Container) -and ($DeploymentsDir -eq "D:\Deployments\Sam_Att"))
if ($useUnifiedV14Layout) {
    if ($DeploymentsDir -eq "D:\Deployments\Sam_Att") {
        $DeploymentsDir = $unifiedUpdateDir
    }
    if ($BackupRootDir -eq "D:\Backups\Sam_Att") {
        $BackupRootDir = $unifiedBackupsDir
    }
}

$AppDir               = Join-Path $SamAttRoot "App"
$ConfigDir            = Join-Path $SamAttRoot "Config"
$StateDir             = Join-Path $SamAttRoot "State"
$EnvFile              = Join-Path $ConfigDir ".env"
$v14EngineDir         = Join-Path $DeploymentsDir "Engine"
$legacyWorkerDir      = Join-Path $DeploymentsDir "worker"
$WorkerDir            = if ($useUnifiedV14Layout -or (Test-Path -LiteralPath $v14EngineDir -PathType Container)) { $v14EngineDir } else { $legacyWorkerDir }
$StagingDir           = Join-Path $DeploymentsDir "staging"
$DownloadsDir         = Join-Path $DeploymentsDir "Downloads"
$HistoryDir           = Join-Path $DeploymentsDir "History"
$RequestsDir          = Join-Path $DeploymentsDir "requests"
$PendingDir           = Join-Path $RequestsDir "pending"
$ProcessingDir        = Join-Path $RequestsDir "processing"
$ProcessedDir         = Join-Path $RequestsDir "processed"
$RejectedDir          = Join-Path $RequestsDir "rejected"
$LedgerDir            = Join-Path $RequestsDir "ledger"
$WorkerLedgerPath     = Join-Path $LedgerDir "worker_executed_ledger.json"
$WebReplayLedgerPath  = Join-Path $LedgerDir "replay_ledger.json"
$StateJobsDir         = Join-Path $DeploymentsDir "state\deploy_jobs"
$WorkerHeartbeatPath  = Join-Path $DeploymentsDir "state\worker_heartbeat.json"
$CanonicalHeartbeatPath = Join-Path $StateDir "worker_heartbeat.json"
if ([string]::IsNullOrWhiteSpace($LockFilePath)) {
    $LockFilePath = if ($useUnifiedV14Layout) { Join-Path $StateDir "lifecycle.lock" } else { Join-Path $DeploymentsDir "lifecycle.lock" }
}
if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $v14Policy = Join-Path $DeploymentsDir "Policy\approved-releases.json"
    $prodPolicy = Join-Path $DeploymentsDir "approved-releases.json"
    if (Test-Path -LiteralPath $v14Policy) {
        $ApprovedReleasesPath = $v14Policy
    } elseif (Test-Path -LiteralPath $prodPolicy) {
        $ApprovedReleasesPath = $prodPolicy
    } else {
        $ApprovedReleasesPath = Join-Path $AppDir "approved-releases.json"
    }
}
$isDryRunMode = ($DryRun -or $WhatIfPreference)

$bootstrapHelper = Join-Path $WorkerDir "scripts\BootstrapRuntime.ps1"
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    $bootstrapHelper = Join-Path $PSScriptRoot "BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    $bootstrapHelper = Join-Path $PSScriptRoot "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    $bootstrapHelper = Join-Path $AppDir "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

$lifecycleLockModule = Join-Path $WorkerDir "scripts\LifecycleLock.ps1"
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    $lifecycleLockModule = Join-Path $PSScriptRoot "LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    $lifecycleLockModule = Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "UpdateWorker.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Resolve-SamAttWindowsServiceAccount",
    "Resolve-SamAttPrincipalSecurityIdentifier",
    "Test-SamAttServiceIdentityIsolation",
    "Test-SamAttDirectoryAccessRulesCompliant",
    "Test-SamAttServiceIdentityLockProbe",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Assert-SamAttScannerOperationsQuiescent",
    "Assert-SamAttScannerTimeCliIntegrity",
    "Resolve-SamAttNodeRuntime",
    "Write-SamAttNodeRuntimeSummary",
    "Resolve-SamAttTrustedVerifierRuntime",
    "Invoke-SamAttCliStage",
    "Invoke-SamAttForwardAncestryCheck",
    "ConvertTo-SamAttNodeFileUri",
    "Invoke-SamAttNativeCommand",
    "Acquire-AtomicLifecycleLock",
    "Release-AtomicLifecycleLock"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

if ($isDryRunMode) {
    Write-Host "[DRY-RUN] UpdateWorker would validate reparse-points & replay ledgers under '$LedgerDir', inspect '$PendingDir', move requests through '$ProcessingDir', verify staged releases in '$StagingDir', and activate via '$WorkerDir\Deploy_Sam_Att.ps1 -ActivateOnly' with zero disk mutations." -ForegroundColor Yellow
    exit 0
}

$rootResolverHelper = ""
foreach ($rrCand in @(
    (Join-Path $WorkerDir "scripts\RootResolver.ps1"),
    (Join-Path $PSScriptRoot "RootResolver.ps1"),
    (Join-Path $PSScriptRoot "scripts\RootResolver.ps1"),
    (Join-Path $SamAttRoot "scripts\RootResolver.ps1")
)) {
    if (Test-Path -LiteralPath $rrCand -PathType Leaf) { $rootResolverHelper = $rrCand; break }
}
if (-not [string]::IsNullOrWhiteSpace($rootResolverHelper)) {
    . $rootResolverHelper
}

function Write-WorkerHeartbeatFile {
    param(
        [string]$Status = "ONLINE",
        [string]$ActiveJobId = "",
        [string]$ActiveRequestId = "",
        [string]$Message = "",
        [string]$LastExecutionResult = "IDLE"
    )
    try {
        $policyValidFlag = $false
        if (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf) {
            try {
                $pObj = [System.IO.File]::ReadAllText($ApprovedReleasesPath, $utf8NoBom) | ConvertFrom-Json
                if ($null -ne $pObj -and $null -ne $pObj.PSObject.Properties["autoUpdate"] -and ([bool]$pObj.autoUpdate -eq $false)) {
                    $policyValidFlag = $true
                }
            } catch {}
        }
        $identityName = ""
        try {
            $identityName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        } catch {
            $identityName = [Environment]::UserName
        }
        $hbObj = [ordered]@{
            schemaVersion        = 2
            architectureStandard = "SAM-DEV V1.4"
            serviceName          = "SamAttUpdateWorker"
            taskName             = "SamAttUpdateWorker"
            applicationRoot      = $SamAttRoot
            workerScriptPath     = $MyInvocation.MyCommand.Path
            workerDir            = $WorkerDir
            identity             = $identityName
            workerStatus         = $Status
            lastHeartbeatAt      = (Get-Date).ToUniversalTime().ToString("o")
            lastExecutionResult  = $LastExecutionResult
            securityBoundaryOk   = $true
            policyPath           = $ApprovedReleasesPath
            policyValid          = $policyValidFlag
            autoUpdate           = $false
            pid                  = $PID
            activeJobId          = if ([string]::IsNullOrWhiteSpace($ActiveJobId)) { $null } else { $ActiveJobId }
            activeRequestId      = if ([string]::IsNullOrWhiteSpace($ActiveRequestId)) { $null } else { $ActiveRequestId }
            message              = if ([string]::IsNullOrWhiteSpace($Message)) { $null } else { $Message }
        }
        $hbJson = ($hbObj | ConvertTo-Json -Depth 5) + "`n"
        $hbTargets = New-Object System.Collections.Generic.List[string]
        [void]$hbTargets.Add($WorkerHeartbeatPath)
        if ($useUnifiedV14Layout -and (-not $CanonicalHeartbeatPath.Equals($WorkerHeartbeatPath, [System.StringComparison]::OrdinalIgnoreCase))) {
            [void]$hbTargets.Add($CanonicalHeartbeatPath)
        }
        foreach ($hbTarget in $hbTargets) {
            $hbDir = Split-Path -Parent $hbTarget
            if (-not (Test-Path -LiteralPath $hbDir)) {
                New-Item -ItemType Directory -Path $hbDir -Force | Out-Null
            }
            Assert-NoReparsePoint -TargetPath $hbDir
            [System.IO.File]::WriteAllText($hbTarget, $hbJson, $utf8NoBom)
        }
    } catch {
        # Best-effort heartbeat write
    }
}

function Write-UpdateHistoryEntry {
    param(
        [string]$JobId,
        [string]$RequestId,
        [string]$Operation,
        [string]$Status,
        [string]$ReleaseId = "",
        [string]$TargetCommit = "",
        [string]$Detail = ""
    )
    try {
        if (-not (Test-Path -LiteralPath $HistoryDir -PathType Container)) {
            New-Item -ItemType Directory -Path $HistoryDir -Force | Out-Null
        }
        Assert-NoReparsePoint -TargetPath $HistoryDir
        $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmssfff")
        $safeJob = if ([string]::IsNullOrWhiteSpace($JobId)) { "unknown" } else { ($JobId -replace '[^a-zA-Z0-9_-]', '_') }
        $histFile = Join-Path $HistoryDir ("history_{0}_{1}.json" -f $stamp, $safeJob)
        $entry = [ordered]@{
            schemaVersion = 1
            recordedAt    = (Get-Date).ToUniversalTime().ToString("o")
            jobId         = $JobId
            requestId     = $RequestId
            operation     = $Operation
            status        = $Status
            releaseId     = $ReleaseId
            targetCommit  = $TargetCommit
            detail        = $Detail
            autoUpdate    = $false
        }
        [System.IO.File]::WriteAllText($histFile, (($entry | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
    } catch {
        # Best-effort audit history write
    }
}

function Resolve-NodeExecutableSafe {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath -PathType Leaf)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: -NodeExecutablePath '$ExplicitPath' does not exist."
        }
        return (Resolve-Path -LiteralPath $ExplicitPath).ProviderPath
    }
    if (-not [string]::IsNullOrWhiteSpace($env:NODE_EXECUTABLE_PATH)) {
        if (-not (Test-Path -LiteralPath $env:NODE_EXECUTABLE_PATH -PathType Leaf)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: NODE_EXECUTABLE_PATH '$($env:NODE_EXECUTABLE_PATH)' does not exist."
        }
        return (Resolve-Path -LiteralPath $env:NODE_EXECUTABLE_PATH).ProviderPath
    }
    $privateNode = Join-Path $SamAttRoot "Runtime\Node\node.exe"
    if (Test-Path -LiteralPath $privateNode -PathType Leaf) {
        return (Resolve-Path -LiteralPath $privateNode).ProviderPath
    }
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $cmd) { $cmd = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1 }
    if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source) -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
        return (Resolve-Path -LiteralPath $cmd.Source).ProviderPath
    }
    foreach ($cand in @("C:\Program Files\nodejs\node.exe", "D:\Program Files\nodejs\node.exe")) {
        if (Test-Path -LiteralPath $cand -PathType Leaf) { return $cand }
    }
    return $null
}

function Update-DeployJobStateFile {
    param(
        [string]$JobId,
        [string]$Status,
        [string]$ErrorCode = "",
        [string]$ErrorMessage = "",
        [string]$CommitAfter = "",
        [string]$SnapshotDir = "",
        [int]$ProgressPercent = 50,
        [int]$CurrentStepNumber = 1,
        [string]$CurrentStepName = ""
    )
    if ([string]::IsNullOrWhiteSpace($JobId)) { return }
    if (-not (Test-Path -LiteralPath $StateJobsDir)) {
        New-Item -ItemType Directory -Path $StateJobsDir -Force | Out-Null
    }
    Assert-NoReparsePoint -TargetPath $StateJobsDir
    $jobFile = Join-Path $StateJobsDir ("job_{0}.json" -f $JobId)
    $latestFile = Join-Path $StateJobsDir "latest_job.json"
    Assert-NoReparsePoint -TargetPath $jobFile
    Assert-NoReparsePoint -TargetPath $latestFile
    $nowIso = (Get-Date).ToUniversalTime().ToString("o")

    $jobObj = $null
    if (Test-Path -LiteralPath $jobFile) {
        try {
            $jobObj = Get-Content -LiteralPath $jobFile -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            $jobObj = $null
        }
    }
    if ($null -eq $jobObj) {
        $jobObj = [PSCustomObject]@{
            jobId                = $JobId
            jobType              = "APP_UPDATE"
            status               = $Status
            actorUsername        = "UpdateWorker"
            startedAt            = $nowIso
            updatedAt            = $nowIso
            completedAt          = $null
            pid                  = $PID
            currentStepNumber    = $CurrentStepNumber
            currentStepName      = $CurrentStepName
            currentStepLabelThai = $CurrentStepName
            progressPercent      = $ProgressPercent
            commitBefore         = $null
            targetCommit         = $null
            commitAfter          = $null
            snapshotDir          = $null
            rolledBack           = $false
            rollbackSnapshotDir  = $null
            errorCode            = $null
            errorMessage         = $null
            historyRecorded      = $false
            logFilePath          = $null
            logTail              = @()
            steps                = @()
        }
    }

    $jobObj.status = $Status
    $jobObj.updatedAt = $nowIso
    $jobObj.pid = $PID
    $jobObj.currentStepNumber = $CurrentStepNumber
    if (-not [string]::IsNullOrWhiteSpace($CurrentStepName)) {
        $jobObj.currentStepName = $CurrentStepName
    }
    $jobObj.progressPercent = $ProgressPercent
    if (-not [string]::IsNullOrWhiteSpace($CommitAfter)) { $jobObj.commitAfter = $CommitAfter }
    if (-not [string]::IsNullOrWhiteSpace($SnapshotDir)) { $jobObj.rollbackSnapshotDir = $SnapshotDir }
    if (-not [string]::IsNullOrWhiteSpace($ErrorCode)) { $jobObj.errorCode = $ErrorCode }
    if (-not [string]::IsNullOrWhiteSpace($ErrorMessage)) { $jobObj.errorMessage = $ErrorMessage }
    if ($Status -in @("SUCCESS", "FAILED", "ROLLED_BACK", "NO_CHANGES")) {
        $jobObj.completedAt = $nowIso
    }

    $jsonOut = ($jobObj | ConvertTo-Json -Depth 6) + "`n"
    [System.IO.File]::WriteAllText($jobFile, $jsonOut, $utf8NoBom)
    [System.IO.File]::WriteAllText($latestFile, $jsonOut, $utf8NoBom)
}

function Move-RequestFileWithReason {
    param(
        [Parameter(Mandatory = $true)][string]$SourcePath,
        [Parameter(Mandatory = $true)][string]$TargetDir,
        [string]$ReasonCode = "",
        [string]$ReasonDetail = ""
    )
    if (-not (Test-Path -LiteralPath $TargetDir)) {
        New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
    }
    Assert-NoReparsePoint -TargetPath $TargetDir
    $fileName = [System.IO.Path]::GetFileName($SourcePath)
    $destPath = Join-Path $TargetDir $fileName
    if (Test-Path -LiteralPath $destPath) {
        $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmssfff")
        $destPath = Join-Path $TargetDir ("{0}_{1}.json" -f ([System.IO.Path]::GetFileNameWithoutExtension($fileName)), $stamp)
    }
    Move-Item -LiteralPath $SourcePath -Destination $destPath -Force
    if (-not [string]::IsNullOrWhiteSpace($ReasonCode)) {
        $errObj = [ordered]@{
            processedAt  = (Get-Date).ToUniversalTime().ToString("o")
            reasonCode   = $ReasonCode
            reasonDetail = $ReasonDetail
        }
        $errJson = ($errObj | ConvertTo-Json -Depth 4) + "`n"
        [System.IO.File]::WriteAllText("$destPath.result.json", $errJson, $utf8NoBom)
    }
    return $destPath
}

function Read-LedgerStrict {
    param([Parameter(Mandatory = $true)][string]$LedgerPath)
    if (-not (Test-Path -LiteralPath $LedgerPath)) {
        return @()
    }
    Assert-NoReparsePoint -TargetPath $LedgerPath
    $raw = Get-Content -LiteralPath $LedgerPath -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($raw)) {
        throw "CORRUPT_REPLAY_LEDGER: Ledger file '$LedgerPath' is empty."
    }
    $parsed = $null
    try {
        $parsed = $raw | ConvertFrom-Json
    } catch {
        throw "CORRUPT_REPLAY_LEDGER: Ledger file '$LedgerPath' contains invalid JSON ($($_.Exception.Message))."
    }
    if ($null -eq $parsed -or $null -eq $parsed.entries -or ($parsed.entries -isnot [System.Collections.IEnumerable])) {
        throw "CORRUPT_REPLAY_LEDGER: Ledger file '$LedgerPath' is missing 'entries' array."
    }
    $list = @($parsed.entries)
    foreach ($entry in $list) {
        if ([string]::IsNullOrWhiteSpace([string]$entry.requestId) -or [string]::IsNullOrWhiteSpace([string]$entry.nonce)) {
            throw "CORRUPT_REPLAY_LEDGER: Ledger entry in '$LedgerPath' is missing requestId or nonce."
        }
    }
    return $list
}

function Read-WorkerReplayLedger {
    $all = @()
    $all += @(Read-LedgerStrict -LedgerPath $WorkerLedgerPath)
    $all += @(Read-LedgerStrict -LedgerPath $WebReplayLedgerPath)
    return $all
}

function Append-WorkerReplayLedger {
    param(
        [string]$RequestId,
        [string]$Nonce,
        [string]$Outcome
    )
    if (-not (Test-Path -LiteralPath $LedgerDir)) {
        New-Item -ItemType Directory -Path $LedgerDir -Force | Out-Null
    }
    Assert-NoReparsePoint -TargetPath $LedgerDir

    foreach ($targetLedger in @($WorkerLedgerPath, $WebReplayLedgerPath)) {
        $entries = @(Read-LedgerStrict -LedgerPath $targetLedger)
        $entries += [PSCustomObject]@{
            requestId  = $RequestId
            nonce      = $Nonce
            outcome    = $Outcome
            executedAt = (Get-Date).ToUniversalTime().ToString("o")
        }
        if ($entries.Count -gt 500) {
            $entries = @($entries | Select-Object -Last 500)
        }
        $payload = [ordered]@{ entries = @($entries) }
        $jsonText = ($payload | ConvertTo-Json -Depth 5) + "`n"
        [System.IO.File]::WriteAllText($targetLedger, $jsonText, $utf8NoBom)
    }
}

function Test-RequestHashValid {
    param(
        [Parameter(Mandatory = $true)]$ReqObj,
        [Parameter(Mandatory = $true)][string]$NodeExe
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or -not (Test-Path -LiteralPath $NodeExe)) {
        throw "NODE_NOT_FOUND: Node.js executable is required to verify SHA-256 requestHash (fail-closed)."
    }
    if ([string]::IsNullOrWhiteSpace([string]$ReqObj.requestHash)) {
        return $false
    }
    $expectedHash = ([string]$ReqObj.requestHash).Trim().ToLowerInvariant()
    if ($expectedHash -notmatch '^[a-f0-9]{64}$') {
        return $false
    }
    $scriptBody = @'
const crypto = require('crypto');
const fs = require('fs');
const raw = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
const core = {
  schemaVersion: raw.schemaVersion,
  requestId: raw.requestId,
  jobId: raw.jobId,
  operation: raw.operation,
  approvedReleaseId: raw.approvedReleaseId,
  repository: raw.repository,
  branch: raw.branch,
  targetCommitSha: raw.targetCommitSha,
  expectedVersion: raw.expectedVersion,
  expectedArtifactSha256: raw.expectedArtifactSha256 ?? null,
  snapshotDir: raw.snapshotDir ?? null,
  requestedBy: raw.requestedBy,
  requestedAt: raw.requestedAt,
};
if (typeof raw.expiresAt === 'string' && raw.expiresAt.trim()) {
  core.expiresAt = raw.expiresAt;
}
if (raw.ancestryProof !== undefined && raw.ancestryProof !== null) {
  if (typeof raw.ancestryProof !== 'object' || Array.isArray(raw.ancestryProof)) {
    process.exit(2);
  }
  core.ancestryProof = {
    schemaVersion: raw.ancestryProof.schemaVersion,
    repository: raw.ancestryProof.repository,
    installedCommitSha: raw.ancestryProof.installedCommitSha,
    targetCommitSha: raw.ancestryProof.targetCommitSha,
    relation: raw.ancestryProof.relation,
    method: raw.ancestryProof.method,
    verifiedAt: raw.ancestryProof.verifiedAt,
    expiresAt: raw.ancestryProof.expiresAt,
    issuer: raw.ancestryProof.issuer,
    proofDigest: raw.ancestryProof.proofDigest,
    signature: raw.ancestryProof.signature,
  };
}
core.nonce = raw.nonce;
const digest = crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex').toLowerCase();
if (digest !== String(raw.requestHash || '').toLowerCase()) process.exit(2);
'@
    $tmpReq = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_reqhash_{0}.json" -f $PID)
    try {
        [System.IO.File]::WriteAllText($tmpReq, ($ReqObj | ConvertTo-Json -Depth 6), $utf8NoBom)
        $hashRes = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments @("-e", $scriptBody, $tmpReq) -WorkingDirectory ([System.IO.Path]::GetDirectoryName($tmpReq)) -AllowNonZeroExit -FailureCode "WORKER_REQHASH_EXEC_FAILED"
        $hashExit = [int]$hashRes.ExitCode
        if ($hashExit -ne 0 -and $hashExit -ne 2) {
            Write-Warning ("Test-RequestHashValid node execution exited unexpectedly with code {0}" -f $hashExit)
        }
        $global:LASTEXITCODE = 0
        return ($hashExit -eq 0)
    } finally {
        try {
            if (Test-Path -LiteralPath $tmpReq) {
                Remove-Item -LiteralPath $tmpReq -Force -ErrorAction Stop
            }
        } catch {
            Write-Warning ("Test-RequestHashValid temp file cleanup failed for '{0}': {1}" -f $tmpReq, $_.Exception.Message)
        }
    }
}

function Find-VerifiedStagedReleaseDir {
    param(
        [Parameter(Mandatory = $true)][string]$StagingRootDir,
        [Parameter(Mandatory = $true)][string]$ReleaseId,
        [Parameter(Mandatory = $true)][string]$CommitSha,
        [Parameter(Mandatory = $true)]$VerifierRuntime,
        [Parameter(Mandatory = $true)][string]$PolicyPath,
        [Parameter(Mandatory = $true)][string]$NodeExe
    )
    if (-not (Test-Path -LiteralPath $StagingRootDir)) { return $null }
    Assert-NoReparsePoint -TargetPath $StagingRootDir
    $candidates = @(Get-ChildItem -LiteralPath $StagingRootDir -Directory | Sort-Object LastWriteTimeUtc -Descending)
    foreach ($dir in $candidates) {
        if (($dir.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
        $verFile = Join-Path $dir.FullName "staged-verification.json"
        if (-not (Test-Path -LiteralPath $verFile)) { continue }
        try {
            $verObj = Get-Content -LiteralPath $verFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ([string]$verObj.approvedReleaseId -eq $ReleaseId -and ([string]$verObj.commitSha).Trim().ToLowerInvariant() -eq $CommitSha.ToLowerInvariant()) {
                [void](Invoke-SamAttCliStage -NodeExe $NodeExe -VerifierRuntime $VerifierRuntime -CliArgs @("verify-staged", "--policy", $PolicyPath, "--staged-dir", $dir.FullName, "--release-id", $ReleaseId) -FailureCode "STAGED_VERIFICATION_FAILED")
                return $dir.FullName
            }
        } catch {}
    }
    return $null
}

Assert-NoReparsePoint -TargetPath $DeploymentsDir
Assert-NoReparsePoint -TargetPath $RequestsDir
Assert-NoReparsePoint -TargetPath $PendingDir
Assert-NoReparsePoint -TargetPath $LedgerDir
Assert-NoReparsePoint -TargetPath $StagingDir

Write-WorkerHeartbeatFile -Status "ONLINE" -Message "SamAttUpdateWorker polling queue"

[object[]]$orphanedFiles = @()
if (Test-Path -LiteralPath $ProcessingDir) {
    Assert-NoReparsePoint -TargetPath $ProcessingDir
    $orphanedFiles = @(Get-ChildItem -LiteralPath $ProcessingDir -File -Filter "*.json" | Where-Object { $_.Name -notlike "*.result.json" })
}

if (-not (Test-Path -LiteralPath $PendingDir)) {
    if ($orphanedFiles.Length -eq 0) {
        exit 0
    }
}
[object[]]$pendingFiles = @()
if (Test-Path -LiteralPath $PendingDir) {
    $pendingFiles = @(Get-ChildItem -LiteralPath $PendingDir -File -Filter "*.json" | Where-Object { $_.Name -notlike "*.result.json" } | Sort-Object LastWriteTimeUtc, Name)
}
if ($pendingFiles.Length -eq 0 -and $orphanedFiles.Length -eq 0) {
    exit 0
}

if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "UpdateWorker.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Resolve-SamAttWindowsServiceAccount",
    "Resolve-SamAttPrincipalSecurityIdentifier",
    "Test-SamAttServiceIdentityIsolation",
    "Test-SamAttDirectoryAccessRulesCompliant",
    "Test-SamAttServiceIdentityLockProbe",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Assert-SamAttScannerOperationsQuiescent",
    "Assert-SamAttScannerTimeCliIntegrity",
    "Resolve-SamAttNodeRuntime",
    "Write-SamAttNodeRuntimeSummary",
    "Resolve-SamAttTrustedVerifierRuntime",
    "Invoke-SamAttCliStage",
    "ConvertTo-SamAttNodeFileUri",
    "Invoke-SamAttNativeCommand",
    "Acquire-AtomicLifecycleLock",
    "Release-AtomicLifecycleLock"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

$effectiveNodeExplicit = $NodeExecutablePath
if ([string]::IsNullOrWhiteSpace($effectiveNodeExplicit)) {
    $privateNodeCand = Join-Path $SamAttRoot "Runtime\Node\node.exe"
    if (Test-Path -LiteralPath $privateNodeCand -PathType Leaf) {
        Assert-NoReparsePoint -TargetPath $privateNodeCand
        $effectiveNodeExplicit = $privateNodeCand
    }
}
$nodeRuntime = Resolve-SamAttNodeRuntime -ExplicitPath $effectiveNodeExplicit
$resolvedNodeExe = $nodeRuntime.NodeExe
$nodeDir = $nodeRuntime.NodeDir
$env:NODE_EXECUTABLE_PATH = $resolvedNodeExe
$env:PATH = "${nodeDir};$($env:PATH)"
Write-SamAttNodeRuntimeSummary -NodeRuntime $nodeRuntime -Context "UpdateWorker"

$toolkitRoot = Split-Path -Parent $PSScriptRoot
$verifierRuntime = $null
$v14EngineVerifierCli = Join-Path $WorkerDir "verifier\backend\src\modules\deployment\cli-stage.ts"
$v14EngineVerifierTsx = Join-Path $WorkerDir "verifier\node_modules\tsx\dist\loader.mjs"
if ((Test-Path -LiteralPath $v14EngineVerifierCli -PathType Leaf) -and (Test-Path -LiteralPath $v14EngineVerifierTsx -PathType Leaf)) {
    Assert-NoReparsePoint -TargetPath $v14EngineVerifierCli
    Assert-NoReparsePoint -TargetPath $v14EngineVerifierTsx
    $verifierRuntime = [PSCustomObject]@{
        CliStagePath  = $v14EngineVerifierCli
        TsxLoaderPath = $v14EngineVerifierTsx
        VerifierRoot  = (Join-Path $WorkerDir "verifier")
        Source        = "UpdateEngineVerifier"
    }
}
if ($null -eq $verifierRuntime) {
    $verifierRuntime = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $toolkitRoot -PreferWorkerFirst
}
if ($null -eq $verifierRuntime) {
    throw "STAGE_CLI_MISSING: Could not locate a trusted verifier runtime (Update\Engine\verifier, worker\verifier, bootstrap\runtime, or AppDir)."
}

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "UPDATE_WORKER"
try {
    # Recover any orphaned requests left in processing\ from an interrupted worker crash (HF23-22, HF23-24)
    if (Test-Path -LiteralPath $ProcessingDir) {
        $orphansInLock = @(Get-ChildItem -LiteralPath $ProcessingDir -File -Filter "*.json" | Where-Object { $_.Name -notlike "*.result.json" })
        foreach ($orphan in $orphansInLock) {
            $orphanJobId = ""
            try {
                $orphanObj = Get-Content -LiteralPath $orphan.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
                $orphanJobId = [string]$orphanObj.jobId
            } catch {}
            [void](Move-RequestFileWithReason -SourcePath $orphan.FullName -TargetDir $RejectedDir -ReasonCode "WORKER_INTERRUPTED_RECOVERY_REQUIRED" -ReasonDetail "Recovered orphaned request from processing directory after previous worker interruption.")
            if (-not [string]::IsNullOrWhiteSpace($orphanJobId)) {
                Update-DeployJobStateFile -JobId $orphanJobId -Status "FAILED" -ErrorCode "RECOVERY_REQUIRED" -ErrorMessage "Previous worker execution was interrupted. Verify system health before retrying." -ProgressPercent 100
            }
        }
    }

    if ($pendingFiles.Count -eq 0) {
        Write-WorkerHeartbeatFile -Status "ONLINE" -Message "Recovered interrupted requests; queue empty"
        exit 0
    }

    Assert-NoReparsePoint -TargetPath $ApprovedReleasesPath
    if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
        throw "POLICY_MISSING: Approved release policy file '$ApprovedReleasesPath' not found."
    }
    $policyObj = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($policyObj.autoUpdate -eq $true) {
        throw "POLICY_AUTO_UPDATE_FORBIDDEN: approved-releases.json must keep autoUpdate=false."
    }
    $allowedRepo   = [string]$policyObj.allowedRepository
    $allowedBranch = [string]$policyObj.allowedBranch

    # Fail-closed check on ledger integrity BEFORE claiming any request
    $existingLedger = @(Read-WorkerReplayLedger)

    $canonicalPendingRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $PendingDir -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $canonicalBackupRoot  = if (Test-Path -LiteralPath $BackupRootDir) {
        Assert-NoReparsePoint -TargetPath $BackupRootDir
        [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $BackupRootDir -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    } else {
        [System.IO.Path]::GetFullPath($BackupRootDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    }

    foreach ($reqFile in $pendingFiles) {
        if (($reqFile.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "SYMLINK_OR_JUNCTION_FORBIDDEN: Request file '$($reqFile.FullName)' is a reparse point."
        }
        $fullReqPath = [System.IO.Path]::GetFullPath($reqFile.FullName)
        if (-not $fullReqPath.StartsWith($canonicalPendingRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            [void](Move-RequestFileWithReason -SourcePath $reqFile.FullName -TargetDir $RejectedDir -ReasonCode "PATH_TRAVERSAL_BLOCKED" -ReasonDetail "Request outside pending directory.")
            continue
        }

        # Atomically claim pending request into Worker-only processing\ folder BEFORE validation/execution
        $claimedPath = Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $ProcessingDir

        $req = $null
        try {
            $req = Get-Content -LiteralPath $claimedPath -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "INVALID_REQUEST_JSON" -ReasonDetail $_.Exception.Message)
            continue
        }

        $reqId  = [string]$req.requestId
        $jobId  = [string]$req.jobId
        $op     = ([string]$req.operation).Trim().ToUpperInvariant()
        $nonce  = [string]$req.nonce
        Write-WorkerHeartbeatFile -Status "BUSY" -ActiveJobId $jobId -ActiveRequestId $reqId -Message "Processing $op request $reqId"

        if ([string]::IsNullOrWhiteSpace($reqId) -or $reqId -notmatch '^[a-zA-Z0-9_-]{8,80}$' -or $nonce -notmatch '^[a-zA-Z0-9_-]{8,80}$') {
            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "INVALID_REQUEST_IDS" -ReasonDetail "Malformed requestId or nonce.")
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "INVALID_REQUEST_IDS" -ErrorMessage "Malformed requestId or nonce." -ProgressPercent 100
            continue
        }

        $existingLedger = @(Read-WorkerReplayLedger)
        if ($existingLedger | Where-Object { $_.requestId -eq $reqId -or $_.nonce -eq $nonce }) {
            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "REPLAY_DETECTED" -ReasonDetail "Duplicate requestId or nonce.")
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REPLAY_DETECTED" -ErrorMessage "Duplicate requestId or nonce." -ProgressPercent 100
            continue
        }

        if (-not (Test-RequestHashValid -ReqObj $req -NodeExe $resolvedNodeExe)) {
            Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_HASH"
            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "REQUEST_HASH_MISMATCH" -ReasonDetail "SHA-256 requestHash mismatch.")
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REQUEST_HASH_MISMATCH" -ErrorMessage "SHA-256 requestHash mismatch." -ProgressPercent 100
            continue
        }

        if ($null -ne $req.PSObject.Properties["expiresAt"] -and -not [string]::IsNullOrWhiteSpace([string]$req.expiresAt)) {
            $expTime = [datetimeoffset]::MinValue
            if (-not [datetimeoffset]::TryParse([string]$req.expiresAt, [ref]$expTime) -or $expTime.UtcDateTime -le (Get-Date).ToUniversalTime()) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_EXPIRED"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "REQUEST_EXPIRED" -ReasonDetail "Request '$reqId' expired at $($req.expiresAt).")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REQUEST_EXPIRED" -ErrorMessage "Request expired before worker execution." -ProgressPercent 100
                continue
            }
        }

        if ([string]$req.repository -ne $allowedRepo -or [string]$req.branch -ne $allowedBranch) {
            Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_POLICY"
            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "REPOSITORY_OR_BRANCH_REJECTED" -ReasonDetail "Repository or branch does not match approved-releases.json policy.")
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REPOSITORY_OR_BRANCH_REJECTED" -ErrorMessage "Repository or branch mismatch." -ProgressPercent 100
            continue
        }

        if ($op -eq "UPDATE") {
            $relId = [string]$req.approvedReleaseId
            $verObj = $null
            try {
                $verRaw = Invoke-SamAttCliStage -NodeExe $resolvedNodeExe -VerifierRuntime $verifierRuntime -CliArgs @("verify-release", "--policy", $ApprovedReleasesPath, "--release-id", $relId) -FailureCode "RELEASE_NOT_APPROVED"
                $verObj = ($verRaw | Out-String) | ConvertFrom-Json
            } catch {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_UNAPPROVED"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "RELEASE_NOT_APPROVED" -ReasonDetail "Release '$relId' rejected by policy verifier.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "RELEASE_NOT_APPROVED" -ErrorMessage "Release '$relId' is not approved or missing integrity metadata." -ProgressPercent 100
                continue
            }
            $matchedRelease = $verObj.approvedEntry
            $targetCommitSha = ([string]$matchedRelease.commitSha).Trim().ToLowerInvariant()
            if (([string]$req.targetCommitSha).Trim().ToLowerInvariant() -ne $targetCommitSha) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_COMMIT_MISMATCH"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "COMMIT_POLICY_MISMATCH" -ReasonDetail "Target commit does not match approved release.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "COMMIT_POLICY_MISMATCH" -ErrorMessage "Commit SHA mismatch." -ProgressPercent 100
                continue
            }

            if ($null -ne $matchedRelease.PSObject.Properties["releaseCapability"] -and [string]$matchedRelease.releaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_DOWNGRADE"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "DOWNGRADE_NOT_ALLOWED" -ReasonDetail "Approved release '$relId' is marked LEGACY_PRE_SCANNER_TIME and cannot be installed via forward update.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "DOWNGRADE_NOT_ALLOWED" -ErrorMessage "Downgrade not allowed; use dedicated Rollback instead." -ProgressPercent 100
                continue
            }

            try {
                [void](Invoke-SamAttForwardAncestryCheck `
                    -NodeExe $resolvedNodeExe `
                    -VerifierRuntime $verifierRuntime `
                    -ApprovedReleasesPath $ApprovedReleasesPath `
                    -AppDir $AppDir `
                    -ApprovedReleaseId $relId `
                    -TargetCommit $targetCommitSha `
                    -EnvFilePath $EnvFile `
                    -RequestFilePath $claimedPath)
            } catch {
                $ancErrMsg = $_.Exception.Message
                $ancErrCode = "ORDERING_UNPROVABLE"
                if ($ancErrMsg -match '^([A-Z0-9_]+):') {
                    $ancErrCode = $Matches[1]
                }
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome ("REJECTED_" + $ancErrCode)
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode $ancErrCode -ReasonDetail $ancErrMsg)
                $ancJobStatus = if ($ancErrCode -eq "NO_UPDATE_AVAILABLE") { "NO_CHANGES" } else { "FAILED" }
                Update-DeployJobStateFile -JobId $jobId -Status $ancJobStatus -ErrorCode $ancErrCode -ErrorMessage $ancErrMsg -ProgressPercent 100
                continue
            }

            if (Test-Path -LiteralPath $EnvFile) {
                $env:SAM_ATT_ENV_PATH = $EnvFile
            }
            Push-Location $AppDir
            try {
                $appTsxLoader = Join-Path $AppDir "node_modules\tsx\dist\loader.mjs"
                $preflightLoader = if (Test-Path -LiteralPath $appTsxLoader -PathType Leaf) { $appTsxLoader } else { $verifierRuntime.TsxLoaderPath }
                $preflightLoaderUri = ConvertTo-SamAttNodeFileUri -Path $preflightLoader
                $preflightRes = Invoke-SamAttNativeCommand -Executable $resolvedNodeExe -Arguments @("--import", $preflightLoaderUri, "backend/src/database/cli-preflight.ts", "--json") -WorkingDirectory $AppDir -AllowNonZeroExit -FailureCode "DB_PREFLIGHT_FAILED"
                if ($preflightRes.ExitCode -ne 0) {
                    Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_DB_PREFLIGHT"
                    [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "DB_PREFLIGHT_FAILED" -ReasonDetail "Read-only database preflight failed before activation.")
                    Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "DB_PREFLIGHT_FAILED" -ErrorMessage "Database preflight failed." -ProgressPercent 100
                    continue
                }
                $preflightObj = $preflightRes.StdOut | ConvertFrom-Json
                $hasWorkerPending = ($null -ne $preflightObj) -and ($null -ne $preflightObj.PSObject.Properties["pendingMigrations"]) -and ($null -ne $preflightObj.pendingMigrations) -and (@($preflightObj.pendingMigrations).Count -gt 0)
                if ($hasWorkerPending) {
                    Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_DB_SCHEMA"
                    [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "DB_SCHEMA_CHANGE_BLOCKED" -ReasonDetail "Pending database migrations block app-only activation.")
                    Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "DB_SCHEMA_CHANGE_BLOCKED" -ErrorMessage "Pending migrations detected." -ProgressPercent 100
                    continue
                }
            } finally {
                Pop-Location
            }

            $stagedReleaseDir = Find-VerifiedStagedReleaseDir -StagingRootDir $StagingDir -ReleaseId $relId -CommitSha $targetCommitSha -VerifierRuntime $verifierRuntime -PolicyPath $ApprovedReleasesPath -NodeExe $resolvedNodeExe
            if ([string]::IsNullOrWhiteSpace($stagedReleaseDir) -and (Test-Path -LiteralPath $DownloadsDir -PathType Container)) {
                $expectedPkgSha = ""
                if ($null -ne $matchedRelease.PSObject.Properties["artifactSha256"] -and -not [string]::IsNullOrWhiteSpace([string]$matchedRelease.artifactSha256)) {
                    $expectedPkgSha = ([string]$matchedRelease.artifactSha256).Trim().ToLowerInvariant()
                }
                if ($expectedPkgSha -match '^[a-f0-9]{64}$') {
                    $zipCandidates = @(Get-ChildItem -LiteralPath $DownloadsDir -Filter "*.zip" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
                    $matchedZipPath = $null
                    foreach ($zipCandidate in $zipCandidates) {
                        if (($zipCandidate.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                        $actualZipSha = (Get-FileHash -LiteralPath $zipCandidate.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
                        if ($actualZipSha -eq $expectedPkgSha) {
                            $matchedZipPath = $zipCandidate.FullName
                            break
                        }
                    }
                    if (-not [string]::IsNullOrWhiteSpace($matchedZipPath)) {
                        try {
                            Assert-NoReparsePoint -TargetPath $matchedZipPath
                            Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue
                            $zipReader = [System.IO.Compression.ZipFile]::OpenRead($matchedZipPath)
                            try {
                                foreach ($zEntry in $zipReader.Entries) {
                                    $normEntry = ($zEntry.FullName -replace '\\', '/')
                                    if ($normEntry.StartsWith("/") -or $normEntry -match '^[A-Za-z]:' -or $normEntry -match '(^|/)\.\.(/|$)') {
                                        throw "ZIP_SLIP_REJECTED: Unsafe ZIP entry '$($zEntry.FullName)'."
                                    }
                                    $unixMode = ($zEntry.ExternalAttributes -shr 16) -band 0xF000
                                    if ($unixMode -eq 0xA000) {
                                        throw "ZIP_SYMLINK_REJECTED: Symlink entry forbidden in update ZIP '$($zEntry.FullName)'."
                                    }
                                }
                            } finally {
                                $zipReader.Dispose()
                            }

                            if (-not (Test-Path -LiteralPath $StagingDir)) {
                                New-Item -ItemType Directory -Path $StagingDir -Force | Out-Null
                            }
                            Assert-NoReparsePoint -TargetPath $StagingDir
                            $safeRelToken = ($relId -replace '[^A-Za-z0-9._-]', '_')
                            $pkgStageDir = Join-Path $StagingDir ("pkg_{0}_{1}" -f $safeRelToken, $targetCommitSha.Substring(0, 8))
                            if (Test-Path -LiteralPath $pkgStageDir) {
                                Remove-Item -LiteralPath $pkgStageDir -Recurse -Force
                            }
                            New-Item -ItemType Directory -Path $pkgStageDir -Force | Out-Null
                            [System.IO.Compression.ZipFile]::ExtractToDirectory($matchedZipPath, $pkgStageDir)

                            # Reject any embedded policy attempting to enable autoUpdate=true
                            $embeddedPolicy = Join-Path $pkgStageDir "Update\Policy\approved-releases.json"
                            if (Test-Path -LiteralPath $embeddedPolicy -PathType Leaf) {
                                $embPolicyObj = Get-Content -LiteralPath $embeddedPolicy -Raw -Encoding UTF8 | ConvertFrom-Json
                                if ($embPolicyObj.autoUpdate -eq $true) {
                                    throw "POLICY_AUTO_UPDATE_FORBIDDEN: Embedded approved-releases.json must not set autoUpdate=true."
                                }
                            }

                            # Mandatory pre-update application backup before activating ZIP package
                            $backupScript = Join-Path $SamAttRoot "scripts\Backup.ps1"
                            if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
                                $backupScript = Join-Path $PSScriptRoot "Backup.ps1"
                            }
                            if (Test-Path -LiteralPath $backupScript -PathType Leaf) {
                                Update-DeployJobStateFile -JobId $jobId -Status "RUNNING" -ProgressPercent 30 -CurrentStepNumber 3 -CurrentStepName "Create Mandatory Pre-Update Backup"
                                & $backupScript -ApplicationRoot $SamAttRoot -BackupType Application -NoEncrypt
                                if ($LASTEXITCODE -ne 0) {
                                    throw "PRE_UPDATE_BACKUP_FAILED: Mandatory pre-update backup failed with exit code $LASTEXITCODE."
                                }
                            }

                            $verifiedPkgStage = Find-VerifiedStagedReleaseDir -StagingRootDir $StagingDir -ReleaseId $relId -CommitSha $targetCommitSha -VerifierRuntime $verifierRuntime -PolicyPath $ApprovedReleasesPath -NodeExe $resolvedNodeExe
                            if (-not [string]::IsNullOrWhiteSpace($verifiedPkgStage)) {
                                $stagedReleaseDir = $verifiedPkgStage
                            } else {
                                $pkgReleaseManifest = Join-Path $pkgStageDir "release-manifest.json"
                                if (Test-Path -LiteralPath $pkgReleaseManifest -PathType Leaf) {
                                    $pkgManifestObj = Get-Content -LiteralPath $pkgReleaseManifest -Raw -Encoding UTF8 | ConvertFrom-Json
                                    if (([string]$pkgManifestObj.commitSha).Trim().ToLowerInvariant() -eq $targetCommitSha) {
                                        $stagedReleaseDir = $pkgStageDir
                                    }
                                }
                            }
                        } catch {
                            $zipStageErr = $_.Exception.Message
                            Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_ZIP_STAGE"
                            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "ZIP_STAGING_FAILED" -ReasonDetail $zipStageErr)
                            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "ZIP_STAGING_FAILED" -ErrorMessage $zipStageErr -ProgressPercent 100
                            continue
                        }
                    }
                }
            }
            if ([string]::IsNullOrWhiteSpace($stagedReleaseDir)) {
                $buildTask = Get-ScheduledTask -TaskName $BuildTaskName -ErrorAction SilentlyContinue
                if ($null -ne $buildTask) {
                    Start-ScheduledTask -TaskName $BuildTaskName -ErrorAction SilentlyContinue
                    for ($waitIter = 0; $waitIter -lt 60; $waitIter++) {
                        Start-Sleep -Seconds 5
                        $stagedReleaseDir = Find-VerifiedStagedReleaseDir -StagingRootDir $StagingDir -ReleaseId $relId -CommitSha $targetCommitSha -VerifierRuntime $verifierRuntime -PolicyPath $ApprovedReleasesPath -NodeExe $resolvedNodeExe
                        if (-not [string]::IsNullOrWhiteSpace($stagedReleaseDir)) { break }
                    }
                }
            }
            if ([string]::IsNullOrWhiteSpace($stagedReleaseDir)) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_NOT_STAGED"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "STAGED_RELEASE_NOT_READY" -ReasonDetail "No verified staged release found in '$StagingDir' or verified ZIP in '$DownloadsDir' for '$relId'. Run Stage_Build_Sam_Att.ps1 or upload a verified release package first.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "STAGED_RELEASE_NOT_READY" -ErrorMessage "Staged release not found or unverified. Operator build staging or verified release ZIP required." -ProgressPercent 100
                continue
            }

            Update-DeployJobStateFile -JobId $jobId -Status "RUNNING" -ProgressPercent 40 -CurrentStepNumber 4 -CurrentStepName "Activate Verified Staged Release"
            Assert-SamAttScannerOperationsQuiescent -SamAttRoot $SamAttRoot -FailureCode "WORKER_BLOCKED_ACTIVE_SCANNER_OPERATION"
            [void](Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot -ServiceName $ServiceName)
            $deployScript = Join-Path $WorkerDir "Deploy_Sam_Att.ps1"
            if (-not (Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                $deployScript = Join-Path $PSScriptRoot "migration\Deploy_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                $deployScript = Join-Path $PSScriptRoot "scripts\migration\Deploy_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                $deployScript = Join-Path (Split-Path -Parent $PSScriptRoot) "Deploy_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                $deployScript = Join-Path $AppDir "scripts\migration\Deploy_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                $deployScript = Join-Path $AppDir "Deploy_Sam_Att.ps1"
            }

            $deployOk = $false
            $deployErrMsg = ""
            try {
                if (-not (Test-Path -LiteralPath $deployScript -PathType Leaf)) {
                    throw "DEPLOY_SCRIPT_NOT_FOUND: Could not locate Deploy_Sam_Att.ps1 in worker, scripts\migration, or AppDir."
                }
                & $deployScript -ActivateOnly -StagedReleaseDir $stagedReleaseDir -ApprovedReleaseId $relId -ApprovedReleasesPath $ApprovedReleasesPath -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -ServiceName $ServiceName -Branch $allowedBranch -TargetCommit $targetCommitSha -HostName $HostName -HttpsPort $HttpsPort -NodeExecutablePath $resolvedNodeExe -LockFilePath $LockFilePath -ParentLockId $lockHandle.LockId
                if ($LASTEXITCODE -eq 0) {
                    $deployOk = $true
                } else {
                    $deployErrMsg = "Deploy_Sam_Att.ps1 -ActivateOnly exited with code $LASTEXITCODE"
                }
            } catch {
                $deployErrMsg = $_.Exception.Message
            }

            if ($deployOk) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "SUCCESS"
                Update-DeployJobStateFile -JobId $jobId -Status "SUCCESS" -CommitAfter $targetCommitSha -ProgressPercent 100 -CurrentStepNumber 8 -CurrentStepName "Final Report"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $ProcessedDir -ReasonCode "SUCCESS" -ReasonDetail "Activated verified commit $targetCommitSha from $stagedReleaseDir.")
                Write-UpdateHistoryEntry -JobId $jobId -RequestId $reqId -Operation "UPDATE" -Status "SUCCESS" -ReleaseId $relId -TargetCommit $targetCommitSha -Detail ("Activated verified release from " + $stagedReleaseDir)
                Write-WorkerHeartbeatFile -Status "ONLINE" -Message ("Last UPDATE succeeded: " + $relId) -LastExecutionResult "SUCCESS"
            } else {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "FAILED"
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "WORKER_DEPLOY_FAILED" -ErrorMessage $deployErrMsg -ProgressPercent 100 -CurrentStepNumber 8 -CurrentStepName "Final Report"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "WORKER_DEPLOY_FAILED" -ReasonDetail $deployErrMsg)
                Write-UpdateHistoryEntry -JobId $jobId -RequestId $reqId -Operation "UPDATE" -Status "FAILED" -ReleaseId $relId -TargetCommit $targetCommitSha -Detail $deployErrMsg
                Write-WorkerHeartbeatFile -Status "ONLINE" -Message ("Last UPDATE failed: " + $relId) -LastExecutionResult "FAILED"
            }
        } elseif ($op -eq "ROLLBACK") {
            $snapDir = [string]$req.snapshotDir
            if ([string]::IsNullOrWhiteSpace($snapDir)) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_INVALID_SNAP"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "INVALID_SNAPSHOT_DIR" -ReasonDetail "Missing snapshotDir in rollback request.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "INVALID_SNAPSHOT_DIR" -ErrorMessage "Missing snapshotDir." -ProgressPercent 100
                continue
            }
            $canonicalSnap = [System.IO.Path]::GetFullPath($snapDir)
            if (-not $canonicalSnap.StartsWith($canonicalBackupRoot, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $canonicalSnap)) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_TRAVERSAL"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "SNAPSHOT_PATH_TRAVERSAL_REJECTED" -ReasonDetail "Snapshot directory outside BackupRootDir or missing.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "SNAPSHOT_PATH_TRAVERSAL_REJECTED" -ErrorMessage "Snapshot outside BackupRootDir." -ProgressPercent 100
                continue
            }
            Assert-NoReparsePoint -TargetPath $canonicalSnap

            try {
                [void](Invoke-SamAttCliStage -NodeExe $resolvedNodeExe -VerifierRuntime $verifierRuntime -CliArgs @("verify-rollback", "--policy", $ApprovedReleasesPath, "--snapshot-dir", $canonicalSnap) -FailureCode "ROLLBACK_NOT_APPROVED")
            } catch {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_UNAPPROVED_ROLLBACK"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "ROLLBACK_NOT_APPROVED" -ReasonDetail "Rollback snapshot '$canonicalSnap' is not an approved known-good release.")
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "ROLLBACK_NOT_APPROVED" -ErrorMessage "Rollback snapshot is not approved for rollback in approved-releases.json." -ProgressPercent 100
                continue
            }

            Update-DeployJobStateFile -JobId $jobId -Status "RUNNING" -ProgressPercent 30 -CurrentStepNumber 2 -CurrentStepName "Stop Sam_Att Process" -SnapshotDir $canonicalSnap
            Assert-SamAttScannerOperationsQuiescent -SamAttRoot $SamAttRoot -FailureCode "WORKER_BLOCKED_ACTIVE_SCANNER_OPERATION"
            [void](Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot -ServiceName $ServiceName)
            $rollbackScript = Join-Path $WorkerDir "Rollback_Sam_Att.ps1"
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path $PSScriptRoot "migration\Rollback_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path $PSScriptRoot "scripts\migration\Rollback_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path (Split-Path -Parent $PSScriptRoot) "Rollback_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path $AppDir "scripts\migration\Rollback_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path $AppDir "Rollback_Sam_Att.ps1"
            }

            $rbOk = $false
            $rbErr = ""
            try {
                if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                    throw "ROLLBACK_SCRIPT_NOT_FOUND: Could not locate Rollback_Sam_Att.ps1 in worker, scripts\migration, or AppDir."
                }
                & $rollbackScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -SnapshotDir $canonicalSnap -ServiceName $ServiceName -HostName $HostName -HttpsPort $HttpsPort -LockFilePath $LockFilePath -ParentLockId $lockHandle.LockId -RequireApprovedRelease -ApprovedReleasesPath $ApprovedReleasesPath
                if ($LASTEXITCODE -eq 0) {
                    $rbOk = $true
                } else {
                    $rbErr = "Rollback_Sam_Att.ps1 exited with code $LASTEXITCODE"
                }
            } catch {
                $rbErr = $_.Exception.Message
            }

            if ($rbOk) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "SUCCESS"
                Update-DeployJobStateFile -JobId $jobId -Status "SUCCESS" -SnapshotDir $canonicalSnap -ProgressPercent 100 -CurrentStepNumber 5 -CurrentStepName "Health Check & Report"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $ProcessedDir -ReasonCode "SUCCESS" -ReasonDetail "Rolled back safely to approved snapshot $canonicalSnap.")
                Write-UpdateHistoryEntry -JobId $jobId -RequestId $reqId -Operation "ROLLBACK" -Status "SUCCESS" -Detail ("Rolled back safely to " + $canonicalSnap)
                Write-WorkerHeartbeatFile -Status "ONLINE" -Message "Last ROLLBACK succeeded" -LastExecutionResult "SUCCESS"
            } else {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "FAILED"
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "WORKER_ROLLBACK_FAILED" -ErrorMessage $rbErr -SnapshotDir $canonicalSnap -ProgressPercent 100 -CurrentStepNumber 5 -CurrentStepName "Health Check & Report"
                [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "WORKER_ROLLBACK_FAILED" -ReasonDetail $rbErr)
                Write-UpdateHistoryEntry -JobId $jobId -RequestId $reqId -Operation "ROLLBACK" -Status "FAILED" -Detail $rbErr
                Write-WorkerHeartbeatFile -Status "ONLINE" -Message "Last ROLLBACK failed" -LastExecutionResult "FAILED"
            }
        } else {
            Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "REJECTED_OP"
            [void](Move-RequestFileWithReason -SourcePath $claimedPath -TargetDir $RejectedDir -ReasonCode "UNSUPPORTED_OPERATION" -ReasonDetail "Operation '$op' is not allowed.")
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "UNSUPPORTED_OPERATION" -ErrorMessage "Unsupported operation '$op'." -ProgressPercent 100
        }
    }
    exit 0
} finally {
    Write-WorkerHeartbeatFile -Status "ONLINE" -Message "SamAttUpdateWorker idle" -LastExecutionResult "IDLE"
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
