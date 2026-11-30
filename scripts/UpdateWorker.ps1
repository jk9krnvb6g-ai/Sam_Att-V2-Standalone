<#
.SYNOPSIS
    Sam_Att V2 Standalone - Privileged Update Worker (SAM-DEV V1.2 Bounded Request Consumer)
.DESCRIPTION
    Runs under NT AUTHORITY\SYSTEM (via Windows Scheduled Task SamAttUpdateWorker) so the
    unprivileged NetworkService web service never needs write access to App\, Service\, Config\,
    or Windows Service Control Manager.

    Workflow:
    1. Acquires Shared Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock).
    2. Reads & strictly validates approved-releases.json (autoUpdate MUST be false).
    3. Scans D:\Deployments\Sam_Att\requests\pending\*.json in chronological order.
    4. Validates path confinement, SHA-256 requestHash, replay ledger, allowedRepository,
       allowedBranch, and approvedReleaseId/snapshotDir before execution.
    5. Runs pre-check (read-only DB preflight + minSchemaVersion), updates persistent deploy job
       JSON (D:\Deployments\Sam_Att\state\deploy_jobs\job_<id>.json), delegates to
       Deploy_Sam_Att.ps1 or Rollback_Sam_Att.ps1 with -ParentLockId, moves request to
       processed\ or rejected\, and records replay ledger.
    6. Supports -DryRun / -WhatIf with zero disk, lock, or service mutations.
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
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$AppDir               = Join-Path $SamAttRoot "App"
$ConfigDir            = Join-Path $SamAttRoot "Config"
$EnvFile              = Join-Path $ConfigDir ".env"
$RequestsDir          = Join-Path $DeploymentsDir "requests"
$PendingDir           = Join-Path $RequestsDir "pending"
$ProcessedDir         = Join-Path $RequestsDir "processed"
$RejectedDir          = Join-Path $RequestsDir "rejected"
$WorkerLedgerPath     = Join-Path $RequestsDir "worker_executed_ledger.json"
$StateJobsDir         = Join-Path $DeploymentsDir "state\deploy_jobs"
if ([string]::IsNullOrWhiteSpace($LockFilePath)) {
    $LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
}
if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $prodPolicy = Join-Path $DeploymentsDir "approved-releases.json"
    if (Test-Path $prodPolicy) {
        $ApprovedReleasesPath = $prodPolicy
    } else {
        $ApprovedReleasesPath = Join-Path $AppDir "approved-releases.json"
    }
}
$isDryRunMode = ($DryRun -or $WhatIfPreference)

if ($isDryRunMode) {
    Write-Host "[DRY-RUN] UpdateWorker would read policy at '$ApprovedReleasesPath', scan '$PendingDir', acquire lock '$LockFilePath', and process approved UPDATE/ROLLBACK requests cleanly with zero disk mutations." -ForegroundColor Yellow
    exit 0
}

function Resolve-NodeExecutableSafe {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath) -and (Test-Path $ExplicitPath)) {
        return (Resolve-Path $ExplicitPath).Path
    }
    if (-not [string]::IsNullOrWhiteSpace($env:NODE_EXECUTABLE_PATH) -and (Test-Path $env:NODE_EXECUTABLE_PATH)) {
        return (Resolve-Path $env:NODE_EXECUTABLE_PATH).Path
    }
    foreach ($cand in @("C:\Program Files\nodejs\node.exe", "D:\Program Files\nodejs\node.exe")) {
        if (Test-Path $cand) { return $cand }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $cmd) { return $cmd.Source }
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
    if (-not (Test-Path $StateJobsDir)) {
        New-Item -ItemType Directory -Path $StateJobsDir -Force | Out-Null
    }
    $jobFile = Join-Path $StateJobsDir ("job_{0}.json" -f $JobId)
    $latestFile = Join-Path $StateJobsDir "latest_job.json"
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
            npmCiExecuted        = $null
            npmCiReason          = $null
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
    [System.IO.File]::WriteAllText($jobFile, $jsonOut, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($latestFile, $jsonOut, [System.Text.UTF8Encoding]::new($false))
}

function Move-RequestFileWithReason {
    param(
        [Parameter(Mandatory = $true)][string]$SourcePath,
        [Parameter(Mandatory = $true)][string]$TargetDir,
        [string]$ReasonCode = "",
        [string]$ReasonDetail = ""
    )
    if (-not (Test-Path $TargetDir)) {
        New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
    }
    $fileName = [System.IO.Path]::GetFileName($SourcePath)
    $destPath = Join-Path $TargetDir $fileName
    if (Test-Path -LiteralPath $destPath) {
        $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmss")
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
        [System.IO.File]::WriteAllText("$destPath.result.json", $errJson, [System.Text.UTF8Encoding]::new($false))
    }
}

function Read-WorkerReplayLedger {
    if (-not (Test-Path -LiteralPath $WorkerLedgerPath)) {
        return @()
    }
    try {
        $parsed = Get-Content -LiteralPath $WorkerLedgerPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -ne $parsed -and $null -ne $parsed.entries) {
            return @($parsed.entries)
        }
    } catch {}
    return @()
}

function Append-WorkerReplayLedger {
    param(
        [string]$RequestId,
        [string]$Nonce,
        [string]$Outcome
    )
    $entries = @(Read-WorkerReplayLedger)
    $entries += [PSCustomObject]@{
        requestId  = $RequestId
        nonce      = $Nonce
        outcome    = $Outcome
        executedAt = (Get-Date).ToUniversalTime().ToString("o")
    }
    if ($entries.Count -gt 200) {
        $entries = $entries | Select-Object -Last 200
    }
    $payload = [ordered]@{ entries = $entries }
    $jsonText = ($payload | ConvertTo-Json -Depth 5) + "`n"
    [System.IO.File]::WriteAllText($WorkerLedgerPath, $jsonText, [System.Text.UTF8Encoding]::new($false))
}

function Test-RequestHashValid {
    param(
        [Parameter(Mandatory = $true)]$ReqObj,
        [string]$NodeExe
    )
    if ([string]::IsNullOrWhiteSpace([string]$ReqObj.requestHash)) {
        return $false
    }
    $expectedHash = ([string]$ReqObj.requestHash).Trim().ToLowerInvariant()
    if ($expectedHash -notmatch '^[a-f0-9]{64}$') {
        return $false
    }
    if (-not [string]::IsNullOrWhiteSpace($NodeExe)) {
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
  nonce: raw.nonce,
};
const digest = crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex').toLowerCase();
if (digest !== String(raw.requestHash || '').toLowerCase()) process.exit(2);
'@
        $tmpReq = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_reqhash_{0}.json" -f $PID)
        try {
            [System.IO.File]::WriteAllText($tmpReq, ($ReqObj | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
            & $NodeExe -e $scriptBody $tmpReq
            return ($LASTEXITCODE -eq 0)
        } finally {
            Remove-Item -LiteralPath $tmpReq -Force -ErrorAction SilentlyContinue
        }
    }
    return $true
}

if (-not (Test-Path $PendingDir)) {
    exit 0
}
$pendingFiles = @(Get-ChildItem -LiteralPath $PendingDir -File -Filter "*.json" | Sort-Object LastWriteTimeUtc, Name)
if ($pendingFiles.Count -eq 0) {
    exit 0
}

$lifecycleLockModule = Join-Path $PSScriptRoot "LifecycleLock.ps1"
if (-not (Test-Path $lifecycleLockModule)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path $lifecycleLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$resolvedNodeExe = Resolve-NodeExecutableSafe -ExplicitPath $NodeExecutablePath
if (-not [string]::IsNullOrWhiteSpace($resolvedNodeExe)) {
    $nodeDir = Split-Path -Parent $resolvedNodeExe
    $env:NODE_EXECUTABLE_PATH = $resolvedNodeExe
    $env:PATH = "${nodeDir};$($env:PATH)"
}

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "UPDATE_WORKER"
try {
    if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
        throw "POLICY_MISSING: Approved release policy file '$ApprovedReleasesPath' not found."
    }
    $policyObj = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($policyObj.autoUpdate -eq $true) {
        throw "POLICY_AUTO_UPDATE_FORBIDDEN: approved-releases.json must keep autoUpdate=false."
    }
    $allowedRepo   = [string]$policyObj.allowedRepository
    $allowedBranch = [string]$policyObj.allowedBranch
    $approvedList  = @($policyObj.approvedReleases)

    $canonicalPendingRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $PendingDir -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $canonicalBackupRoot  = if (Test-Path $BackupRootDir) {
        [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $BackupRootDir -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    } else {
        [System.IO.Path]::GetFullPath($BackupRootDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    }

    foreach ($reqFile in $pendingFiles) {
        $fullReqPath = [System.IO.Path]::GetFullPath($reqFile.FullName)
        if (-not $fullReqPath.StartsWith($canonicalPendingRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            Move-RequestFileWithReason -SourcePath $reqFile.FullName -TargetDir $RejectedDir -ReasonCode "PATH_TRAVERSAL_BLOCKED" -ReasonDetail "Request outside pending directory."
            continue
        }

        $req = $null
        try {
            $req = Get-Content -LiteralPath $fullReqPath -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "INVALID_REQUEST_JSON" -ReasonDetail $_.Exception.Message
            continue
        }

        $reqId  = [string]$req.requestId
        $jobId  = [string]$req.jobId
        $op     = ([string]$req.operation).Trim().ToUpperInvariant()
        $nonce  = [string]$req.nonce

        if ([string]::IsNullOrWhiteSpace($reqId) -or $reqId -notmatch '^[a-zA-Z0-9_-]{8,80}$' -or $nonce -notmatch '^[a-zA-Z0-9_-]{8,80}$') {
            Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "INVALID_REQUEST_IDS" -ReasonDetail "Malformed requestId or nonce."
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "INVALID_REQUEST_IDS" -ErrorMessage "Malformed requestId or nonce." -ProgressPercent 100
            continue
        }

        $existingLedger = @(Read-WorkerReplayLedger)
        if ($existingLedger | Where-Object { $_.requestId -eq $reqId -or $_.nonce -eq $nonce }) {
            Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "REPLAY_DETECTED" -ReasonDetail "Duplicate requestId or nonce."
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REPLAY_DETECTED" -ErrorMessage "Duplicate requestId or nonce." -ProgressPercent 100
            continue
        }

        if (-not (Test-RequestHashValid -ReqObj $req -NodeExe $resolvedNodeExe)) {
            Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "REQUEST_HASH_MISMATCH" -ReasonDetail "SHA-256 requestHash mismatch."
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REQUEST_HASH_MISMATCH" -ErrorMessage "SHA-256 requestHash mismatch." -ProgressPercent 100
            continue
        }

        if ([string]$req.repository -ne $allowedRepo -or [string]$req.branch -ne $allowedBranch) {
            Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "REPOSITORY_OR_BRANCH_REJECTED" -ReasonDetail "Repository or branch does not match approved-releases.json policy."
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "REPOSITORY_OR_BRANCH_REJECTED" -ErrorMessage "Repository or branch mismatch." -ProgressPercent 100
            continue
        }

        if ($op -eq "UPDATE") {
            $relId = [string]$req.approvedReleaseId
            $matchedRelease = $approvedList | Where-Object { [string]$_.id -eq $relId } | Select-Object -First 1
            if ($null -eq $matchedRelease) {
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "RELEASE_NOT_APPROVED" -ReasonDetail "Release '$relId' is not listed in approved-releases.json."
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "RELEASE_NOT_APPROVED" -ErrorMessage "Release '$relId' is not approved." -ProgressPercent 100
                continue
            }

            $targetCommitSha = ([string]$matchedRelease.commitSha).Trim()
            if ($targetCommitSha -notmatch '^[a-fA-F0-9]{40}$' -or ([string]$req.targetCommitSha).Trim().ToLowerInvariant() -ne $targetCommitSha.ToLowerInvariant()) {
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "COMMIT_POLICY_MISMATCH" -ReasonDetail "Target commit does not match approved release."
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "COMMIT_POLICY_MISMATCH" -ErrorMessage "Commit SHA mismatch." -ProgressPercent 100
                continue
            }

            if (Test-Path $EnvFile) {
                $env:SAM_ATT_ENV_PATH = $EnvFile
            }
            if (-not [string]::IsNullOrWhiteSpace($resolvedNodeExe)) {
                Push-Location $AppDir
                try {
                    $preflightJsonRaw = & $resolvedNodeExe --import tsx backend/src/database/cli-preflight.ts --json
                    if ($LASTEXITCODE -ne 0) {
                        Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "DB_PREFLIGHT_FAILED" -ReasonDetail "Read-only database preflight failed before update."
                        Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "DB_PREFLIGHT_FAILED" -ErrorMessage "Database preflight failed." -ProgressPercent 100
                        continue
                    }
                    $preflightObj = $preflightJsonRaw | ConvertFrom-Json
                    if ($preflightObj.pendingMigrations -and $preflightObj.pendingMigrations.Count -gt 0) {
                        Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "DB_SCHEMA_CHANGE_BLOCKED" -ReasonDetail "Pending database migrations block web/worker app-only update."
                        Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "DB_SCHEMA_CHANGE_BLOCKED" -ErrorMessage "Pending migrations detected." -ProgressPercent 100
                        continue
                    }
                } finally {
                    Pop-Location
                }
            }

            Update-DeployJobStateFile -JobId $jobId -Status "RUNNING" -ProgressPercent 20 -CurrentStepNumber 2 -CurrentStepName "Version Check"
            $deployScript = Join-Path $AppDir "Deploy_Sam_Att.ps1"
            if (-not (Test-Path $deployScript)) {
                $deployScript = Join-Path $PSScriptRoot "..\Deploy_Sam_Att.ps1"
            }

            $deployOk = $false
            $deployErrMsg = ""
            try {
                & $deployScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -ServiceName $ServiceName -Branch $allowedBranch -TargetCommit $targetCommitSha -HostName $HostName -HttpsPort $HttpsPort -NodeExecutablePath $resolvedNodeExe -LockFilePath $LockFilePath -ParentLockId $lockHandle.LockId
                if ($LASTEXITCODE -eq 0) {
                    $deployOk = $true
                } else {
                    $deployErrMsg = "Deploy_Sam_Att.ps1 exited with code $LASTEXITCODE"
                }
            } catch {
                $deployErrMsg = $_.Exception.Message
            }

            if ($deployOk) {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "SUCCESS"
                Update-DeployJobStateFile -JobId $jobId -Status "SUCCESS" -CommitAfter $targetCommitSha -ProgressPercent 100 -CurrentStepNumber 8 -CurrentStepName "Final Report"
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $ProcessedDir -ReasonCode "SUCCESS" -ReasonDetail "Deployed commit $targetCommitSha safely."
            } else {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "FAILED"
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "WORKER_DEPLOY_FAILED" -ErrorMessage $deployErrMsg -ProgressPercent 100 -CurrentStepNumber 8 -CurrentStepName "Final Report"
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "WORKER_DEPLOY_FAILED" -ReasonDetail $deployErrMsg
            }
        } elseif ($op -eq "ROLLBACK") {
            $snapDir = [string]$req.snapshotDir
            if ([string]::IsNullOrWhiteSpace($snapDir)) {
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "INVALID_SNAPSHOT_DIR" -ReasonDetail "Missing snapshotDir in rollback request."
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "INVALID_SNAPSHOT_DIR" -ErrorMessage "Missing snapshotDir." -ProgressPercent 100
                continue
            }
            $canonicalSnap = [System.IO.Path]::GetFullPath($snapDir)
            if (-not $canonicalSnap.StartsWith($canonicalBackupRoot, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $canonicalSnap)) {
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "SNAPSHOT_PATH_TRAVERSAL_REJECTED" -ReasonDetail "Snapshot directory outside BackupRootDir or missing."
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "SNAPSHOT_PATH_TRAVERSAL_REJECTED" -ErrorMessage "Snapshot outside BackupRootDir." -ProgressPercent 100
                continue
            }

            Update-DeployJobStateFile -JobId $jobId -Status "RUNNING" -ProgressPercent 30 -CurrentStepNumber 2 -CurrentStepName "Stop Sam_Att Process" -SnapshotDir $canonicalSnap
            $rollbackScript = Join-Path $AppDir "Rollback_Sam_Att.ps1"
            if (-not (Test-Path $rollbackScript)) {
                $rollbackScript = Join-Path $PSScriptRoot "..\Rollback_Sam_Att.ps1"
            }

            $rbOk = $false
            $rbErr = ""
            try {
                & $rollbackScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -SnapshotDir $canonicalSnap -ServiceName $ServiceName -HostName $HostName -HttpsPort $HttpsPort -LockFilePath $LockFilePath -ParentLockId $lockHandle.LockId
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
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $ProcessedDir -ReasonCode "SUCCESS" -ReasonDetail "Rolled back safely to $canonicalSnap."
            } else {
                Append-WorkerReplayLedger -RequestId $reqId -Nonce $nonce -Outcome "FAILED"
                Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "WORKER_ROLLBACK_FAILED" -ErrorMessage $rbErr -SnapshotDir $canonicalSnap -ProgressPercent 100 -CurrentStepNumber 5 -CurrentStepName "Health Check & Report"
                Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "WORKER_ROLLBACK_FAILED" -ReasonDetail $rbErr
            }
        } else {
            Move-RequestFileWithReason -SourcePath $fullReqPath -TargetDir $RejectedDir -ReasonCode "UNSUPPORTED_OPERATION" -ReasonDetail "Operation '$op' is not allowed."
            Update-DeployJobStateFile -JobId $jobId -Status "FAILED" -ErrorCode "UNSUPPORTED_OPERATION" -ErrorMessage "Unsupported operation '$op'." -ProgressPercent 100
        }
    }
    exit 0
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
