<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Update Worker Registration, Repair, Verify & Unregister Tool
.DESCRIPTION
    Hardened Windows PowerShell 5.1 script implementing SAM-DEV V1.4 privilege separation
    for the Web Update Center without mutating SAM_ATT_WEB_UPDATE_ENABLED or autoUpdate:
    - Dynamic ApplicationRoot support (any drive/path including spaces; zero hardcoded drive assumptions).
    - Actions:
        Register   : Sync trusted worker/verifier files into <ApplicationRoot>\Update\Engine,
                     apply SID-based least-privilege ACLs, verify Security Boundary fail-closed,
                     and register Scheduled Task 'SamAttUpdateWorker' using absolute PS 5.1 host
                     and Private Node.js Runtime.
        Repair     : Idempotently repair Update\Engine files, verifier, SID ACLs, and task definition
                     on an existing installation without full re-migration.
        Verify     : Read-only audit of Update\Engine, verifier, SID ACLs, Security Boundary,
                     Approved Policy (autoUpdate=false), Scheduled Task, Heartbeat, and DB Dump tool.
        Unregister : Safely remove the Scheduled Task and mark worker-registration.json unregistered.
    - Enforces P0-04 create-only queue ACLs (OI)(CI)(RX,W) on Update\Requests\pending and read-only
      Update\Policy\approved-releases.json using canonical SIDs (never localized account names).
    - Supports optional unprivileged build task 'SamAttBuildStage' under account 'SamAttBuilder'.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("Register", "Repair", "Verify", "Unregister")]
    [string]$Action = "Register",
    [string]$ApplicationRoot = "",
    [string]$SamAttRoot = "",
    [string]$DeploymentsDir = "",
    [string]$BackupRootDir = "",
    [string]$SourceRoot = "",
    [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
    [string]$BuildAccount = "SamAttBuilder",
    [string]$ServiceName = "SamAttV2Standalone",
    [int]$HttpsPort = 4101,
    [string]$TaskName = "SamAttUpdateWorker",
    [string]$BuildTaskName = "SamAttBuildStage",
    [string]$NodeExecutablePath = "",
    [switch]$RegisterBuildTask,
    [switch]$AllowLegacySystemRuntime,
    [switch]$SkipTaskRegistration,
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$scriptDir = if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$isDryRun = ($DryRun -or $WhatIfPreference)

# Locate BootstrapRuntime.ps1 and RootResolver.ps1 dynamically (supports repo scripts\, installed root\scripts\, and Update\Engine\)
$bootstrapCandidates = @(
    (Join-Path $scriptDir "BootstrapRuntime.ps1"),
    (Join-Path $scriptDir "scripts\BootstrapRuntime.ps1"),
    (Join-Path (Split-Path -Parent $scriptDir) "scripts\BootstrapRuntime.ps1")
)
$rootResolverCandidates = @(
    (Join-Path $scriptDir "RootResolver.ps1"),
    (Join-Path $scriptDir "scripts\RootResolver.ps1"),
    (Join-Path (Split-Path -Parent $scriptDir) "scripts\RootResolver.ps1")
)

$bootstrapPath = ""
foreach ($c in $bootstrapCandidates) {
    if (Test-Path -LiteralPath $c -PathType Leaf) { $bootstrapPath = $c; break }
}
$rootResolverPath = ""
foreach ($c in $rootResolverCandidates) {
    if (Test-Path -LiteralPath $c -PathType Leaf) { $rootResolverPath = $c; break }
}

if ([string]::IsNullOrWhiteSpace($bootstrapPath)) {
    throw "BOOTSTRAP_MISSING: Could not locate scripts\BootstrapRuntime.ps1 from '$scriptDir'."
}
if ([string]::IsNullOrWhiteSpace($rootResolverPath)) {
    throw "ROOT_RESOLVER_MISSING: Could not locate scripts\RootResolver.ps1 from '$scriptDir'."
}

. $bootstrapPath
. $rootResolverPath

# Resolve effective ApplicationRoot dynamically (SAM-DEV V1.4)
$effectiveRootInput = if (-not [string]::IsNullOrWhiteSpace($ApplicationRoot)) {
    $ApplicationRoot
} elseif (-not [string]::IsNullOrWhiteSpace($SamAttRoot)) {
    $SamAttRoot
} else {
    ""
}
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $effectiveRootInput -CallerScriptRoot $scriptDir

# Allow explicit DeploymentsDir/BackupRootDir overrides for legacy compatibility while defaulting to V1.4 unified layout
$effectiveDeploymentsDir = if (-not [string]::IsNullOrWhiteSpace($DeploymentsDir)) {
    [System.IO.Path]::GetFullPath($DeploymentsDir).TrimEnd('\', '/')
} else {
    $paths.UpdateDir
}
$effectiveBackupRootDir = if (-not [string]::IsNullOrWhiteSpace($BackupRootDir)) {
    [System.IO.Path]::GetFullPath($BackupRootDir).TrimEnd('\', '/')
} else {
    $paths.BackupsDir
}

$effectiveSourceRoot = if (-not [string]::IsNullOrWhiteSpace($SourceRoot)) {
    [System.IO.Path]::GetFullPath($SourceRoot).TrimEnd('\', '/')
} elseif (Test-Path -LiteralPath (Join-Path $paths.ApplicationRoot "scripts\UpdateWorker.ps1") -PathType Leaf) {
    $paths.ApplicationRoot
} elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $scriptDir) "scripts\UpdateWorker.ps1") -PathType Leaf) {
    Split-Path -Parent $scriptDir
} else {
    $paths.ApplicationRoot
}

$ps51Exe = Join-Path $PSHOME "powershell.exe"
if (-not (Test-Path -LiteralPath $ps51Exe -PathType Leaf)) {
    throw "PS51_HOST_MISSING: Windows PowerShell 5.1 executable not found at '$ps51Exe'."
}
Assert-SamAttUnifiedNoReparsePoint -TargetPath $ps51Exe -FailureCode "PS51_HOST_SYMLINK_FORBIDDEN"

function Write-WorkerRegistrationStateFile {
    param(
        [Parameter(Mandatory = $true)][string]$StateFilePath,
        [Parameter(Mandatory = $true)][bool]$Registered,
        [string]$TaskNameValue = "SamAttUpdateWorker",
        [string]$ApplicationRootValue = "",
        [string]$WorkerScriptValue = "",
        [string]$PowerShellHostValue = "",
        [string]$NodeExeValue = "",
        [bool]$NodeIsPrivateValue = $false,
        [bool]$VerifierPresentValue = $false,
        [string]$ServiceAccountSidValue = "",
        [bool]$SecurityBoundaryPassedValue = $false,
        [string]$ActionTaken = "Register"
    )
    $parentDir = Split-Path -Parent $StateFilePath
    if (-not (Test-Path -LiteralPath $parentDir -PathType Container)) {
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
    }
    $stateObj = [ordered]@{
        schemaVersion           = 1
        architectureStandard    = "SAM-DEV V1.4"
        registered              = $Registered
        taskName                = $TaskNameValue
        action                  = $ActionTaken
        applicationRoot         = $ApplicationRootValue
        workerScriptPath        = $WorkerScriptValue
        powerShellHost          = $PowerShellHostValue
        nodeExecutablePath      = $NodeExeValue
        nodeIsPrivate           = $NodeIsPrivateValue
        verifierPresent         = $VerifierPresentValue
        serviceAccountSid       = $ServiceAccountSidValue
        securityBoundaryPassed  = $SecurityBoundaryPassedValue
        autoUpdate              = $false
        webUpdateEnabledByScript = $false
        updatedAt               = (Get-Date).ToUniversalTime().ToString("o")
    }
    $tmpPath = $StateFilePath + ".tmp." + $PID
    [System.IO.File]::WriteAllText($tmpPath, (($stateObj | ConvertTo-Json -Depth 5) + "`n"), $utf8NoBom)
    Move-Item -LiteralPath $tmpPath -Destination $StateFilePath -Force
}

function Get-SamAttScheduledTaskSnapshot {
    param([Parameter(Mandatory = $true)][string]$Name)
    $exists = $false
    $state = "NOT_REGISTERED"
    $principalUserId = ""
    $executePath = ""
    $argumentsText = ""
    try {
        if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) {
            $t = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
            if ($null -ne $t) {
                $exists = $true
                $state = [string]$t.State
                if ($null -ne $t.Principal) {
                    $principalUserId = [string]$t.Principal.UserId
                }
                if ($null -ne $t.Actions -and @($t.Actions).Count -gt 0) {
                    $firstAct = @($t.Actions)[0]
                    $executePath = [string]$firstAct.Execute
                    $argumentsText = [string]$firstAct.Arguments
                }
            }
        }
    } catch {
        $state = "QUERY_ERROR"
    }
    return [PSCustomObject]@{
        Exists          = $exists
        State           = $state
        PrincipalUserId = $principalUserId
        ExecutePath     = $executePath
        Arguments       = $argumentsText
    }
}

$runtimeConsts = Get-SamAttRuntimeConstants
$expectedNodeVersion = $runtimeConsts.TargetNodeVersion
$expectedNodeArch = $runtimeConsts.TargetNodeArch
$requirePrivate = (-not $AllowLegacySystemRuntime)
$stepsExecuted = New-Object System.Collections.Generic.List[string]

$result = [ordered]@{
    architectureStandard     = "SAM-DEV V1.4"
    action                   = $Action
    applicationRoot          = $paths.ApplicationRoot
    deploymentsDir           = $effectiveDeploymentsDir
    backupRootDir            = $effectiveBackupRootDir
    updateEngineDir          = $paths.UpdateEngineDir
    workerScriptPath         = $paths.UpdateWorkerScriptPath
    approvedReleasesPath     = $paths.ApprovedReleasesPath
    taskName                 = $TaskName
    buildTaskName            = $BuildTaskName
    powerShellHost           = $ps51Exe
    serviceAccount           = $ServiceAccount
    serviceAccountSid        = ""
    runtimeVerified          = $false
    expectedNodeVersion      = $expectedNodeVersion
    expectedNodeArch         = $expectedNodeArch
    nodeExecutablePath       = ""
    nodeVersion              = ""
    nodeArch                 = ""
    nodeIsPrivate            = $false
    nodeComplianceMode       = "UNAVAILABLE"
    verifierStaged           = $false
    taskRegistered           = $false
    taskRegistrationPlanned  = $false
    taskState                = "NOT_REGISTERED"
    securityBoundaryAudited  = $false
    securityBoundaryPlanned  = $false
    securityBoundaryPassed   = $false
    securityViolations       = @()
    databaseDumpToolFound    = $false
    databaseDumpToolSource   = "NONE"
    autoUpdate               = $false
    webUpdateEnabledByScript = $false
    dryRun                   = $isDryRun
    productionReady          = $false
    stepsExecuted            = @()
    ok                       = $false
}

# ============================================================================
# ACTION: VERIFY (Strictly Read-Only Audit)
# ============================================================================
if ($Action -eq "Verify") {
    $svcPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"
    $result.serviceAccountSid = $svcPrincipal.SidValue

    $boundary = Test-SamAttWorkerSecurityBoundary `
        -Paths $paths `
        -ServiceAccount $ServiceAccount `
        -NodeExecutablePath $NodeExecutablePath `
        -RequireVerifier:$requirePrivate `
        -RequirePrivateRuntime:$requirePrivate `
        -AllowLegacySystemRuntime:$AllowLegacySystemRuntime `
        -ExpectedNodeVersion $expectedNodeVersion

    $taskSnap = Get-SamAttScheduledTaskSnapshot -Name $TaskName
    $dbToolRes = Resolve-SamAttDatabaseToolPath -Paths $paths -ToolKind "Dump"

    $hbPresent = $false
    $hbPathFound = ""
    foreach ($hbCand in @($paths.WorkerHeartbeatPath, $paths.UpdateWorkerHeartbeatPath)) {
        if (Test-Path -LiteralPath $hbCand -PathType Leaf) {
            $hbPresent = $true
            $hbPathFound = $hbCand
            break
        }
    }

    $result.runtimeVerified = [bool]$boundary.RuntimeVerified
    $result.nodeExecutablePath = $boundary.NodeExecutable
    $result.nodeVersion = $boundary.NodeVersion
    $result.nodeArch = $boundary.NodeArchitecture
    $result.nodeIsPrivate = $boundary.NodeIsPrivate
    $result.nodeComplianceMode = $boundary.NodeComplianceMode
    $result.verifierStaged = $boundary.VerifierPresent
    $result.securityBoundaryAudited = $true
    $result.securityBoundaryPlanned = $false
    $result.securityBoundaryPassed = $boundary.Passed
    $result.securityViolations = $boundary.Violations
    $result.taskRegistered = $taskSnap.Exists
    $result.taskRegistrationPlanned = $false
    $result.taskState = $taskSnap.State
    $result.databaseDumpToolFound = $dbToolRes.Found
    $result.databaseDumpToolSource = $dbToolRes.Source
    $result["heartbeatPresent"] = $hbPresent
    $result["heartbeatPath"] = $hbPathFound
    $result["workerRegistrationFileExists"] = (Test-Path -LiteralPath $paths.WorkerRegistrationPath -PathType Leaf)
    $result.productionReady = ($boundary.Passed -and $boundary.NodeIsPrivate -and $taskSnap.Exists)
    $result.stepsExecuted = @("VERIFY_SECURITY_BOUNDARY", "VERIFY_SCHEDULED_TASK", "VERIFY_DB_TOOL_READINESS")
    $result.ok = $boundary.Passed

    if ($Json) {
        $result | ConvertTo-Json -Depth 6
    } else {
        Write-Host ("Worker Verify [" + $paths.ApplicationRoot + "]: BoundaryPassed=" + $boundary.Passed + " TaskRegistered=" + $taskSnap.Exists + " Verifier=" + $boundary.VerifierPresent + " Heartbeat=" + $hbPresent + " DbDumpTool=" + $dbToolRes.Found) -ForegroundColor $(if ($boundary.Passed) { "Green" } else { "Yellow" })
        foreach ($v in $boundary.Violations) {
            Write-Host ("  [VIOLATION] " + $v) -ForegroundColor Red
        }
    }
    if (-not $boundary.Passed) { exit 1 }
    exit 0
}

# ============================================================================
# ACTION: UNREGISTER
# ============================================================================
if ($Action -eq "Unregister") {
    $svcPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"
    $result.serviceAccountSid = $svcPrincipal.SidValue

    if (-not $isDryRun) {
        foreach ($tName in @($TaskName, $BuildTaskName)) {
            if ([string]::IsNullOrWhiteSpace($tName)) { continue }
            if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) {
                $existingT = Get-ScheduledTask -TaskName $tName -ErrorAction SilentlyContinue
                if ($null -ne $existingT) {
                    Unregister-ScheduledTask -TaskName $tName -Confirm:$false -ErrorAction Stop
                    [void]$stepsExecuted.Add(("UNREGISTER_TASK:" + $tName))
                }
            }
        }
        if (Test-Path -LiteralPath $paths.StateDir -PathType Container) {
            Write-WorkerRegistrationStateFile `
                -StateFilePath $paths.WorkerRegistrationPath `
                -Registered $false `
                -TaskNameValue $TaskName `
                -ApplicationRootValue $paths.ApplicationRoot `
                -WorkerScriptValue $paths.UpdateWorkerScriptPath `
                -PowerShellHostValue $ps51Exe `
                -ServiceAccountSidValue $svcPrincipal.SidValue `
                -SecurityBoundaryPassedValue $false `
                -ActionTaken "Unregister"
            [void]$stepsExecuted.Add("UPDATE_WORKER_REGISTRATION_STATE")
        }
    } else {
        [void]$stepsExecuted.Add("DRYRUN_UNREGISTER_PLANNED")
    }

    $result.taskRegistered = $false
    $result.taskRegistrationPlanned = $false
    $result.taskState = if ($isDryRun) { "DRYRUN_UNREGISTER_PLANNED" } else { "UNREGISTERED" }
    $result.productionReady = $false
    $result.stepsExecuted = $stepsExecuted.ToArray()
    $result.ok = $true
    if ($Json) {
        $result | ConvertTo-Json -Depth 6
    } else {
        Write-Host ("[OK] Unregistered task '" + $TaskName + "' cleanly (DryRun=" + $isDryRun + ").") -ForegroundColor Green
    }
    exit 0
}

# ============================================================================
# ACTION: REGISTER / REPAIR
# ============================================================================
# Resolve service identity SID up front (fail closed on unresolvable account)
$servicePrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"
$result.serviceAccountSid = $servicePrincipal.SidValue

# Validate required source scripts exist (must include scripts\ReleaseIdentity.ps1 for standalone worker Rollback/Backup)
$requiredWorkerSourceCheck = @(
    (Join-Path $effectiveSourceRoot "scripts\UpdateWorker.ps1"),
    (Join-Path $effectiveSourceRoot "scripts\BootstrapRuntime.ps1"),
    (Join-Path $effectiveSourceRoot "scripts\RootResolver.ps1"),
    (Join-Path $effectiveSourceRoot "scripts\LifecycleLock.ps1"),
    (Join-Path $effectiveSourceRoot "scripts\ReleaseIdentity.ps1")
)
foreach ($reqSrc in $requiredWorkerSourceCheck) {
    if (-not (Test-Path -LiteralPath $reqSrc -PathType Leaf)) {
        throw "WORKER_SOURCE_MISSING: Required worker script not found at '$reqSrc'."
    }
}

# Resolve Node.js runtime (prefers Private Runtime\Node\node.exe with runtime-manifest.json verification; fails closed unless -AllowLegacySystemRuntime is explicitly specified)
$nodeRes = Resolve-SamAttPreferredNodeRuntime `
    -Paths $paths `
    -ExplicitNodeExe $NodeExecutablePath `
    -RequirePrivateRuntime:$requirePrivate `
    -AllowLegacySystemRuntime:$AllowLegacySystemRuntime `
    -ExpectedArch $expectedNodeArch `
    -ExpectedVersion $expectedNodeVersion `
    -VerifyManifest:$requirePrivate

if (-not $nodeRes.Found) {
    throw ("WORKER_NODE_RUNTIME_MISSING: Could not resolve verified Node.js runtime (" + $nodeRes.FailureReason + ").")
}
$result.runtimeVerified = $true
$result.nodeExecutablePath = $nodeRes.ExecutablePath
$result.nodeVersion = $nodeRes.Version
$result.nodeArch = $nodeRes.Architecture
$result.nodeIsPrivate = $nodeRes.IsPrivate
$result.nodeComplianceMode = $nodeRes.ComplianceMode

$dbToolAudit = Resolve-SamAttDatabaseToolPath -Paths $paths -ToolKind "Dump"
$result.databaseDumpToolFound = $dbToolAudit.Found
$result.databaseDumpToolSource = $dbToolAudit.Source

if ($isDryRun) {
    [void]$stepsExecuted.Add("DRYRUN_VALIDATE_IDENTITY_AND_RUNTIME")
    [void]$stepsExecuted.Add("DRYRUN_PLAN_SYNC_UPDATE_ENGINE")
    [void]$stepsExecuted.Add("DRYRUN_PLAN_SID_ACLS_CREATE_ONLY_QUEUE")
    [void]$stepsExecuted.Add("DRYRUN_PLAN_SECURITY_BOUNDARY_AUDIT")
    if (-not $SkipTaskRegistration) {
        [void]$stepsExecuted.Add(("DRYRUN_PLAN_REGISTER_TASK:" + $TaskName))
    }
    $result.securityBoundaryAudited = $false
    $result.securityBoundaryPlanned = $true
    $result.securityBoundaryPassed = $false
    $result.taskRegistered = $false
    $result.taskRegistrationPlanned = (-not $SkipTaskRegistration)
    $result.taskState = "DRYRUN_PLANNED"
    $result.productionReady = $false
    $result.stepsExecuted = $stepsExecuted.ToArray()
    $result.ok = $true
    if ($Json) {
        $result | ConvertTo-Json -Depth 6
    } else {
        Write-Host ("[DRY-RUN] Register_UpdateWorker (" + $Action + ") planned for '" + $paths.ApplicationRoot + "' using Node='" + $nodeRes.ExecutablePath + "' (" + $nodeRes.Version + "/" + $nodeRes.Architecture + ", Private=" + $nodeRes.IsPrivate + ") and SID='" + $servicePrincipal.SidValue + "' (SecurityBoundary=PLANNED_NOT_AUDITED, TaskRegistered=false, ProductionReady=false, zero mutations).") -ForegroundColor Yellow
    }
    exit 0
}

# 1. Ensure unified directory tree exists (zero reparse points)
[void](Initialize-SamAttUnifiedDirectoryTree -Paths $paths)
[void]$stepsExecuted.Add("INITIALIZE_UNIFIED_DIRECTORIES")

# 2. Sync trusted worker & verifier files into <ApplicationRoot>\Update\Engine
$syncRes = Sync-SamAttUpdateEngineFiles -Paths $paths -SourceRoot $effectiveSourceRoot
$result.verifierStaged = $syncRes.VerifierStaged
[void]$stepsExecuted.Add(("SYNC_UPDATE_ENGINE:" + $syncRes.CopiedFilesCount + "_files"))
if ($requirePrivate -and (-not $syncRes.VerifierStaged)) {
    $verFailCode = if (-not [string]::IsNullOrWhiteSpace($syncRes.VerifierFailureCode)) { $syncRes.VerifierFailureCode } else { "WORKER_VERIFIER_MISSING" }
    $verMissingDesc = if ($null -ne $syncRes.VerifierMissing -and $syncRes.VerifierMissing.Count -gt 0) { ($syncRes.VerifierMissing -join ", ") } else { "Update\Engine\verifier incomplete" }
    throw ($verFailCode + ": Failed to stage complete Update\Engine\verifier: " + $verMissingDesc)
}

# 3. Preserve existing Update\Policy\approved-releases.json (never overwrite existing approvals or allow autoUpdate=true)
if (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf)) {
    $policyTemplate = Join-Path $effectiveSourceRoot "approved-releases.json"
    if (Test-Path -LiteralPath $policyTemplate -PathType Leaf) {
        Copy-Item -LiteralPath $policyTemplate -Destination $paths.ApprovedReleasesPath -Force
        [void]$stepsExecuted.Add("INITIALIZE_DEFAULT_APPROVED_POLICY")
    }
}

# 4. Apply SID-based least-privilege ACLs (enforces (OI)(CI)(RX,W) on Update\Requests\pending and read-only Update\Policy)
if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
    $aclApplied = Set-SamAttScopedSecurityAcls -Paths $paths -ServiceAccount $ServiceAccount -IncludeCurrentUser
    if ($LASTEXITCODE -ne 0 -or (-not $aclApplied.VerifiedBySid)) {
        throw "WORKER_ACL_APPLY_FAILED: SID-based ACL enforcement failed for '$($paths.ApplicationRoot)'."
    }

    # Explicitly reinforce create-only (OI)(CI)(RX,W) on Update\Requests\pending for non-SYSTEM ServiceAccount
    if ($servicePrincipal.SidValue -ne "S-1-5-18" -and $servicePrincipal.SidValue -ne "S-1-5-32-544") {
        $currSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $pendingArgs = @(
            "/inheritance:r",
            "/grant:r", "*S-1-5-18:(OI)(CI)F",
            "/grant:r", "*S-1-5-32-544:(OI)(CI)F",
            "/grant:r", ("*" + $currSid + ":(OI)(CI)F"),
            "/grant:r", ($servicePrincipal.IcaclsSid + ":(OI)(CI)(RX,W)")
        )
        [void](Invoke-SamAttIcaclsSafe -TargetPath $paths.UpdatePendingDir -Arguments $pendingArgs -FailureCode "WORKER_PENDING_ACL_FAILED")
        if ($LASTEXITCODE -ne 0) {
            throw "WORKER_PENDING_ACL_FAILED: icacls returned non-zero LASTEXITCODE=$LASTEXITCODE."
        }
    }

    # Optional unprivileged build account ACL on Update\Staging when RegisterBuildTask is requested
    if ($RegisterBuildTask -and (-not [string]::IsNullOrWhiteSpace($BuildAccount))) {
        $buildPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $BuildAccount -FailureCode "BUILD_ACCOUNT_IDENTITY_UNRESOLVED"
        $stagingGrant = @("/grant:r", ($buildPrincipal.IcaclsSid + ":(OI)(CI)M"))
        [void](Invoke-SamAttIcaclsSafe -TargetPath $paths.UpdateStagingDir -Arguments $stagingGrant -FailureCode "BUILD_STAGING_ACL_FAILED")
    }
    [void]$stepsExecuted.Add(("APPLY_SID_ACLS:" + $aclApplied.AppliedZones.Count + "_zones"))
}

# 5. FAIL-CLOSED Security Boundary Audit BEFORE registering any elevated Scheduled Task
$boundaryCheck = Test-SamAttWorkerSecurityBoundary `
    -Paths $paths `
    -ServiceAccount $ServiceAccount `
    -NodeExecutablePath $nodeRes.ExecutablePath `
    -RequireVerifier:$requirePrivate `
    -RequirePrivateRuntime:$requirePrivate `
    -AllowLegacySystemRuntime:$AllowLegacySystemRuntime `
    -ExpectedNodeVersion $expectedNodeVersion

$result.securityBoundaryAudited = $true
$result.securityBoundaryPlanned = $false
$result.securityBoundaryPassed = $boundaryCheck.Passed
$result.securityViolations = $boundaryCheck.Violations
if (-not $boundaryCheck.Passed) {
    throw ("WORKER_SECURITY_BOUNDARY_FAILED: Refusing to register privileged task '$TaskName': " + ($boundaryCheck.Violations -join " | "))
}
[void]$stepsExecuted.Add("VERIFY_SECURITY_BOUNDARY_PASS")

# 6. Register Scheduled Task SamAttUpdateWorker (NT AUTHORITY\SYSTEM -> absolute PS 5.1 -> Update\Engine\UpdateWorker.ps1)
if (-not $SkipTaskRegistration) {
    $workerArgs = @(
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", ('"' + $paths.UpdateWorkerScriptPath + '"'),
        "-ApplicationRoot", ('"' + $paths.ApplicationRoot + '"'),
        "-DeploymentsDir", ('"' + $effectiveDeploymentsDir + '"'),
        "-BackupRootDir", ('"' + $effectiveBackupRootDir + '"'),
        "-ApprovedReleasesPath", ('"' + $paths.ApprovedReleasesPath + '"'),
        "-NodeExecutablePath", ('"' + $nodeRes.ExecutablePath + '"'),
        "-ServiceName", ('"' + $ServiceName + '"'),
        "-HttpsPort", ([string]$HttpsPort),
        "-SingleRun"
    ) -join " "

    $taskAction = New-ScheduledTaskAction -Execute $ps51Exe -Argument $workerArgs -WorkingDirectory $paths.UpdateEngineDir
    $triggerStartup = New-ScheduledTaskTrigger -AtStartup
    $triggerRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
    $taskPrincipal = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\SYSTEM" -LogonType ServiceAccount -RunLevel Highest
    $taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable

    Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger @($triggerStartup, $triggerRepeat) -Principal $taskPrincipal -Settings $taskSettings -Description "Sam_Att V2 Standalone SAM-DEV V1.4 Controlled Update Activation Worker (autoUpdate=false)" -Force | Out-Null
    [void]$stepsExecuted.Add(("REGISTER_TASK:" + $TaskName))

    if ($RegisterBuildTask) {
        $stageScriptDest = Join-Path $paths.UpdateEngineDir "Stage_Build_Sam_Att.ps1"
        if (Test-Path -LiteralPath $stageScriptDest -PathType Leaf) {
            $buildArgs = @(
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy", "Bypass",
                "-File", ('"' + $stageScriptDest + '"'),
                "-DeploymentsDir", ('"' + $effectiveDeploymentsDir + '"'),
                "-ApprovedReleasesPath", ('"' + $paths.ApprovedReleasesPath + '"')
            ) -join " "
            $buildAction = New-ScheduledTaskAction -Execute $ps51Exe -Argument $buildArgs -WorkingDirectory $paths.UpdateEngineDir
            $buildPrincipalObj = New-ScheduledTaskPrincipal -UserId $BuildAccount -LogonType ServiceAccount -RunLevel Limited
            Register-ScheduledTask -TaskName $BuildTaskName -Action $buildAction -Principal $buildPrincipalObj -Settings $taskSettings -Description "Sam_Att V2 Standalone Unprivileged Build & Staging Task (SamAttBuilder)" -Force | Out-Null
            [void]$stepsExecuted.Add(("REGISTER_BUILD_TASK:" + $BuildTaskName))
        }
    }

    $verifiedTask = Get-SamAttScheduledTaskSnapshot -Name $TaskName
    $result.taskRegistered = $verifiedTask.Exists
    $result.taskState = $verifiedTask.State

    Write-WorkerRegistrationStateFile `
        -StateFilePath $paths.WorkerRegistrationPath `
        -Registered $verifiedTask.Exists `
        -TaskNameValue $TaskName `
        -ApplicationRootValue $paths.ApplicationRoot `
        -WorkerScriptValue $paths.UpdateWorkerScriptPath `
        -PowerShellHostValue $ps51Exe `
        -NodeExeValue $nodeRes.ExecutablePath `
        -NodeIsPrivateValue $nodeRes.IsPrivate `
        -VerifierPresentValue $syncRes.VerifierStaged `
        -ServiceAccountSidValue $servicePrincipal.SidValue `
        -SecurityBoundaryPassedValue $true `
        -ActionTaken $Action
    [void]$stepsExecuted.Add("WRITE_WORKER_REGISTRATION_STATE")
} else {
    [void]$stepsExecuted.Add("TASK_REGISTRATION_SKIPPED_BY_SWITCH")
}

$result.taskRegistrationPlanned = $false
$result.productionReady = ($boundaryCheck.Passed -and $nodeRes.IsPrivate -and (-not $SkipTaskRegistration) -and $result.taskRegistered)
$result.stepsExecuted = $stepsExecuted.ToArray()
$result.ok = $true

if ($Json) {
    $result | ConvertTo-Json -Depth 6
} else {
    Write-Host ("[OK] Register_UpdateWorker (" + $Action + ") completed for '" + $paths.ApplicationRoot + "' (TaskRegistered=" + $result.taskRegistered + ", NodeIsPrivate=" + $result.nodeIsPrivate + ", ProductionReady=" + $result.productionReady + ", autoUpdate=false, SAM_ATT_WEB_UPDATE_ENABLED unchanged).") -ForegroundColor Green
}
exit 0
