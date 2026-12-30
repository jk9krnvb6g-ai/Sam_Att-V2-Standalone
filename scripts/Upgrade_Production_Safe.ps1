<#
.SYNOPSIS
    Sam_Att V2 Standalone - Production Safe Prebuilt/Self-Contained Upgrade Script (SAM-DEV V1.4 / V1.0.1)
.DESCRIPTION
    Standalone-safe production upgrade script compatible with existing installations running older
    updaters (including commit cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4) when deploying verified
    prebuilt or Windows self-contained packages (CI #153+):
    - Refuses NT AUTHORITY\SYSTEM execution (BUILD_AS_SYSTEM_FORBIDDEN) and floating refs.
    - Real read-only -DryRun mode verifies all 12 preconditions (approved policy, release ID & commit SHA,
      artifact SHA-256, ZIP path safety, package classification, release-manifest, build provenance +
      archive-bound sidecar, file-integrity-manifest, dist/index.html + assets, private Node + WinSW
      manifests, migration inventory & read-only DB preflight, and read-only LifecycleLock status) with
      ZERO mutations to App, Worker, Bootstrap, Database, Service, Logs, or lifecycle.lock.
    - Explicit 9-step deployment & Migration 008 flow:
      1. Verify artifact, policy, provenance, integrity manifest, and forward-only commit ancestry.
      2. Inspect current DB schema & migration history (read-only).
      3. Determine whether Migration 008 is already applied or pending.
      4. Verify migration compatibility & DB connectivity.
      5. Enforce explicit operator approval (-ApproveSchemaMigration + -ApprovedMigrations + explicit
         -DatabaseBackupVerified or -AcknowledgeNoDatabaseBackup when DB backup is skipped).
      6. Execute approved Migration 008 via trusted backend/src/database/cli-migrate.ts (NEVER in DryRun).
      7. Verify all expected tables, columns, indexes, and schema version 008 post-apply + DB preflight.
      8. Snapshot BOTH Worker and Bootstrap with full SHA-256 manifests, refresh helpers, run
         Stage_Build_Sam_Att.ps1 (Path B, strict DB_SCHEMA_CHANGE_BLOCKED guard intact) and
         Deploy_Sam_Att.ps1 -ActivateOnly (preserving Config\.env, Certs\*, and Database).
      9. Verify protected files untouched and strict HealthCheck passed. On ANY failure, restore BOTH
         Worker and Bootstrap and verify every restored file's SHA-256 hash and exact file set.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [AllowEmptyString()][string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [AllowEmptyString()][string]$BackupRootDir = "D:\Backups\Sam_Att",
    [AllowEmptyString()][string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [AllowEmptyString()][string]$SourceArchivePath = "",
    [AllowEmptyString()][string]$ApprovedReleaseId = "",
    [AllowEmptyString()][string]$ApprovedReleasesPath = "",
    [AllowEmptyString()][string]$TargetCommit = "",
    [AllowEmptyString()][string]$NodeExecutablePath = "",
    [AllowEmptyString()][string]$AncestryProofPath = "",
    [AllowEmptyString()][string]$GitRepoDir = "",
    [switch]$NoGitHubCompare,
    [AllowEmptyString()][string]$LogFilePath = "",
    [switch]$ApproveSchemaMigration,
    [string[]]$ApprovedMigrations = @("008_department_shift_submissions.sql"),
    [switch]$DatabaseBackupVerified,
    [switch]$AcknowledgeNoDatabaseBackup,
    [string]$FaultInjectStage = "",
    [switch]$AllowTestFaultInjection,
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"
$isDryRunMode = ($DryRun -or $WhatIfPreference)
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$prevJsonStdoutSuppress = $env:SAM_ATT_JSON_STDOUT_SUPPRESS
$jsonStdoutSuppressActive = $false
if ($Json) {
    $env:SAM_ATT_JSON_STDOUT_SUPPRESS = "1"
    $jsonStdoutSuppressActive = $true
}

function Restore-SamAttUpgradeJsonStdoutSuppress {
    if ($script:jsonStdoutSuppressActive) {
        if ([string]::IsNullOrEmpty($script:prevJsonStdoutSuppress)) {
            Remove-Item Env:SAM_ATT_JSON_STDOUT_SUPPRESS -ErrorAction SilentlyContinue
        } else {
            $env:SAM_ATT_JSON_STDOUT_SUPPRESS = $script:prevJsonStdoutSuppress
        }
        $script:jsonStdoutSuppressActive = $false
    }
}

function Protect-SamAttUpgradeOutputText {
    param([string]$Text = "")
    if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
    $s = [string]$Text
    if ($null -ne (Get-Command -Name "Protect-SamAttLogText" -CommandType Function -ErrorAction SilentlyContinue)) {
        try {
            $s = Protect-SamAttLogText -Text $s
        } catch {}
    }
    $s = [regex]::Replace($s, '(?i)(JWT_SECRET|SAM_ATT_DB_PASSWORD|DB_PASSWORD|SAM_ATT_ANCESTRY_PROOF_SECRET|GITHUB_TOKEN|API_KEY|PASSWORD|SECRET|TOKEN)\s*([=:])\s*("[^"]*"|''[^'']*''|[^\s,;]+)', '$1$2[REDACTED]')
    $s = [regex]::Replace($s, '(?i)(Authorization\s*:\s*Bearer\s+)[^\s,;"]+', '$1[REDACTED]')
    return $s
}

function New-SamAttEmptyPreconditionChecks {
    param(
        [string]$Status = "NOT_RUN",
        [string]$Detail = ""
    )
    $safeDetail = Protect-SamAttUpgradeOutputText -Text $Detail
    return [ordered]@{
        approvedReleasePolicy          = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        releaseIdAndCommitSha          = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        artifactSha256                 = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        archiveStructureAndPathSafety  = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        packageClassification          = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        releaseManifest                = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        buildProvenance                = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        fileIntegrityManifest          = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        distAssets                     = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        privateRuntimeAndWinSW         = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        migrationInventoryAndPreflight = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
        lifecycleLockAvailability      = [ordered]@{ ok = $false; status = $Status; detail = $safeDetail }
    }
}

function ConvertTo-SamAttSafeStringArray {
    param([object]$Items)
    $list = New-Object System.Collections.Generic.List[string]
    if ($null -ne $Items) {
        foreach ($it in @($Items)) {
            if ($null -ne $it) {
                $sv = [string]$it
                if (-not [string]::IsNullOrWhiteSpace($sv)) {
                    [void]$list.Add($sv)
                }
            }
        }
    }
    return ,([string[]]$list.ToArray())
}

function Write-SamAttDryRunResultAndExit {
    param(
        [bool]$Ok,
        [bool]$AllPreconditionsVerified,
        [bool]$ReadOnlyVerified,
        [AllowEmptyCollection()][string[]]$ReadOnlyMutations = @(),
        [AllowEmptyCollection()][string[]]$FailedChecks = @(),
        $Checks = $null,
        [AllowEmptyString()][AllowNull()][string]$ErrorCode = "",
        [AllowEmptyString()][AllowNull()][string]$ErrorMessage = "",
        [AllowEmptyString()][AllowNull()][string]$LoadedBootstrapPath = "",
        [AllowEmptyString()][AllowNull()][string]$ExpectedCommit = "",
        [AllowEmptyString()][AllowNull()][string]$PackageMode = "UNVERIFIED",
        [AllowEmptyString()][AllowNull()][string]$CurrentSchemaVersion = "",
        [AllowEmptyCollection()][string[]]$PendingMigrations = @(),
        [AllowEmptyString()][AllowNull()][string]$Migration008Status = "UNKNOWN",
        [AllowEmptyString()][AllowNull()][string]$DatabaseBackupRiskStatus = "NOT_EVALUATED"
    )
    $safeError = Protect-SamAttUpgradeOutputText -Text $ErrorMessage
    if ($null -eq $Checks) {
        $Checks = New-SamAttEmptyPreconditionChecks -Status "BLOCKED" -Detail $safeError
    } else {
        foreach ($ckKey in @($Checks.Keys)) {
            if ($null -ne $Checks[$ckKey] -and $Checks[$ckKey].Contains("detail")) {
                $Checks[$ckKey]["detail"] = Protect-SamAttUpgradeOutputText -Text ([string]$Checks[$ckKey]["detail"])
            }
        }
    }

    $mutArr = ConvertTo-SamAttSafeStringArray -Items $ReadOnlyMutations
    $failList = New-Object System.Collections.Generic.List[string]
    foreach ($fcItem in (ConvertTo-SamAttSafeStringArray -Items $FailedChecks)) {
        if (-not $failList.Contains($fcItem)) {
            [void]$failList.Add($fcItem)
        }
    }
    if ((-not $ReadOnlyVerified) -and ($mutArr.Count -gt 0)) {
        $Ok = $false
        $AllPreconditionsVerified = $false
        if (-not $failList.Contains("readOnlyIntegrity")) {
            [void]$failList.Add("readOnlyIntegrity")
        }
        if ([string]::IsNullOrWhiteSpace($ErrorCode)) {
            $ErrorCode = "DRYRUN_READONLY_VIOLATION"
        }
        if ([string]::IsNullOrWhiteSpace($safeError)) {
            $safeError = ("DRYRUN_READONLY_VIOLATION: Host paths mutated during DryRun: {0}" -f ($mutArr -join ", "))
        }
    }

    $effectiveAllOk = ($Ok -and $AllPreconditionsVerified -and $ReadOnlyVerified -and ($failList.Count -eq 0))
    if (-not $effectiveAllOk) {
        $Ok = $false
        $AllPreconditionsVerified = $false
        if ($failList.Count -eq 0) {
            [void]$failList.Add("dryRunPreValidation")
        }
        if ([string]::IsNullOrWhiteSpace($ErrorCode)) {
            $ErrorCode = "DRYRUN_PRECONDITIONS_FAILED"
        }
        if ([string]::IsNullOrWhiteSpace($safeError)) {
            $firstFailed = $failList[0]
            $firstDetail = ""
            if ($Checks.Contains($firstFailed) -and $null -ne $Checks[$firstFailed] -and $Checks[$firstFailed].Contains("detail")) {
                $firstDetail = [string]$Checks[$firstFailed]["detail"]
            }
            $safeError = if (-not [string]::IsNullOrWhiteSpace($firstDetail)) {
                $firstDetail
            } else {
                ("DRYRUN_PRECONDITIONS_FAILED: Preconditions failed: {0}" -f ($failList.ToArray() -join ", "))
            }
        }
    } else {
        $ErrorCode = ""
        $safeError = ""
    }

    $failedArr = [string[]]$failList.ToArray()
    $pendingArr = ConvertTo-SamAttSafeStringArray -Items $PendingMigrations
    $approvedMigArr = ConvertTo-SamAttSafeStringArray -Items $ApprovedMigrations

    $dryResult = [ordered]@{
        ok                       = [bool]$effectiveAllOk
        dryRun                   = [bool]$true
        standaloneSafe           = [bool]$true
        readOnlyVerified         = [bool]$ReadOnlyVerified
        readOnlyMutations        = [string[]]$mutArr
        allPreconditionsVerified = [bool]$effectiveAllOk
        failedChecks             = [string[]]$failedArr
        errorCode                = [string]$ErrorCode
        error                    = [string]$safeError
        loadedBootstrapPath      = [string]$LoadedBootstrapPath
        samAttRoot               = [string]$SamAttRoot
        deploymentsDir           = [string]$DeploymentsDir
        backupRootDir            = [string]$BackupRootDir
        sourceArchivePath        = [string]$SourceArchivePath
        approvedReleaseId        = [string]$ApprovedReleaseId
        approvedReleasesPath     = [string]$ApprovedReleasesPath
        targetCommit             = if (-not [string]::IsNullOrWhiteSpace($ExpectedCommit)) { [string]$ExpectedCommit } else { [string]$TargetCommit }
        packageMode              = [string]$PackageMode
        migrationPlan            = [ordered]@{
            currentSchemaVersion     = [string]$CurrentSchemaVersion
            pendingMigrations        = [string[]]$pendingArr
            migration008Status       = [string]$Migration008Status
            approvalRequired         = [bool]($pendingArr.Count -gt 0)
            approvalProvided         = [bool]$ApproveSchemaMigration
            approvedMigrations       = [string[]]$approvedMigArr
            databaseBackupRiskStatus = [string]$DatabaseBackupRiskStatus
            willExecuteMigration008  = [bool]($pendingArr -contains "008_department_shift_submissions.sql")
            executedInDryRun         = [bool]$false
        }
        preservesProtected       = [string[]]@("Config\.env", "Certs\server.crt", "Certs\server.key", "Database (read-only in DryRun)")
        checks                   = $Checks
    }

    if ($Json) {
        Write-Output ($dryResult | ConvertTo-Json -Depth 10)
    } else {
        if ($effectiveAllOk) {
            Write-Host ("[DRY-RUN PASS] All 12 preconditions verified read-only (Mode=$($dryResult.packageMode), Schema=$CurrentSchemaVersion, Pending=$($pendingArr -join ',')).") -ForegroundColor Green
        } else {
            Write-Host ("[DRY-RUN FAIL] Preconditions failed: $($failedArr -join ', ')") -ForegroundColor Red
            if (-not [string]::IsNullOrWhiteSpace($safeError)) {
                Write-Host ("  - error: {0}" -f $safeError) -ForegroundColor Red
            }
            foreach ($fc in $failedArr) {
                if ($Checks.Contains($fc) -and $null -ne $Checks[$fc] -and $Checks[$fc].Contains("detail") -and (-not [string]::IsNullOrWhiteSpace([string]$Checks[$fc]["detail"]))) {
                    Write-Host ("  - {0}: {1}" -f $fc, $Checks[$fc]["detail"]) -ForegroundColor Red
                }
            }
        }
    }

    Restore-SamAttUpgradeJsonStdoutSuppress
    if ($effectiveAllOk) {
        exit 0
    }
    exit 1
}

function Exit-SamAttPreValidationFailure {
    param(
        [Parameter(Mandatory = $true)][string]$FailureCode,
        [Parameter(Mandatory = $true)][string]$Message,
        [string]$LoadedBootstrapPath = ""
    )
    $fullMsg = "${FailureCode}: ${Message}"
    if ($isDryRunMode) {
        $blockedChecks = New-SamAttEmptyPreconditionChecks -Status "BLOCKED" -Detail $fullMsg
        $earlyFailed = New-Object System.Collections.Generic.List[string]
        [void]$earlyFailed.Add("preValidation")
        foreach ($bk in $blockedChecks.Keys) {
            [void]$earlyFailed.Add([string]$bk)
        }
        Write-SamAttDryRunResultAndExit `
            -Ok $false `
            -AllPreconditionsVerified $false `
            -ReadOnlyVerified $false `
            -ReadOnlyMutations @() `
            -FailedChecks ([string[]]$earlyFailed.ToArray()) `
            -Checks $blockedChecks `
            -ErrorCode $FailureCode `
            -ErrorMessage $fullMsg `
            -LoadedBootstrapPath $LoadedBootstrapPath
    }
    if ($Json) {
        $safePreErr = Protect-SamAttUpgradeOutputText -Text $fullMsg
        $preErrObj = [ordered]@{
            ok          = $false
            errorCode   = $FailureCode
            error       = $safePreErr
            recovery    = $null
            logFilePath = $LogFilePath
        }
        Write-Output ($preErrObj | ConvertTo-Json -Depth 8)
        Restore-SamAttUpgradeJsonStdoutSuppress
        exit 1
    }
    Restore-SamAttUpgradeJsonStdoutSuppress
    throw $fullMsg
}

function Test-SamAttUpgradeIsSystemIdentity {
    try {
        $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
        if ($null -ne $id) {
            if ($null -ne $id.User -and $id.User.Value -eq "S-1-5-18") {
                return $true
            }
            if ($id.Name -match '(?i)^NT AUTHORITY\\SYSTEM$') {
                return $true
            }
        }
    } catch {}
    if ($env:USERNAME -match '(?i)^SYSTEM$' -or $env:USER -match '(?i)^SYSTEM$') {
        return $true
    }
    return $false
}

if (Test-SamAttUpgradeIsSystemIdentity) {
    Exit-SamAttPreValidationFailure -FailureCode "BUILD_AS_SYSTEM_FORBIDDEN" -Message "Upgrade_Production_Safe.ps1 must never run as NT AUTHORITY\SYSTEM (S-1-5-18). Run as unprivileged operator or SamAttBuilder."
}

foreach ($candidateRef in @($TargetCommit, $ApprovedReleaseId)) {
    if (-not [string]::IsNullOrWhiteSpace($candidateRef)) {
        $trimmedRef = $candidateRef.Trim()
        if ($trimmedRef -match '^(?i)(main|master|latest|head|origin/main|origin/master|prod|production|develop|dev)$') {
            Exit-SamAttPreValidationFailure -FailureCode "FLOATING_REF_FORBIDDEN" -Message "Production upgrade prohibits floating reference '$trimmedRef'."
        }
    }
}

if ([string]::IsNullOrWhiteSpace($SamAttRoot)) {
    Exit-SamAttPreValidationFailure -FailureCode "INVALID_REQUIRED_PATH" -Message "-SamAttRoot must be a non-empty valid directory path."
}
if ([string]::IsNullOrWhiteSpace($DeploymentsDir)) {
    Exit-SamAttPreValidationFailure -FailureCode "INVALID_REQUIRED_PATH" -Message "-DeploymentsDir must be a non-empty valid directory path."
}
if ([string]::IsNullOrWhiteSpace($BackupRootDir)) {
    Exit-SamAttPreValidationFailure -FailureCode "INVALID_REQUIRED_PATH" -Message "-BackupRootDir must be a non-empty valid directory path."
}

try {
    $unifiedUpdateDir = Join-Path $SamAttRoot "Update"
    $unifiedBackupsDir = Join-Path $SamAttRoot "Backups"
    $unifiedManifest = Join-Path $SamAttRoot "application-manifest.json"
    $useUnifiedLayout = (Test-Path -LiteralPath $unifiedManifest -PathType Leaf) -or ((Test-Path -LiteralPath $unifiedUpdateDir -PathType Container) -and ($DeploymentsDir -eq "D:\Deployments\Sam_Att"))
    if ($useUnifiedLayout) {
        if ($DeploymentsDir -eq "D:\Deployments\Sam_Att") { $DeploymentsDir = $unifiedUpdateDir }
        if ($BackupRootDir -eq "D:\Backups\Sam_Att") { $BackupRootDir = $unifiedBackupsDir }
    }

    if (-not [string]::IsNullOrWhiteSpace($FaultInjectStage)) {
        $normRootCheck = [System.IO.Path]::GetFullPath($SamAttRoot).TrimEnd('\', '/')
        if ((-not $AllowTestFaultInjection) -or ($normRootCheck -ieq "D:\WebApps\Sam_Att")) {
            Exit-SamAttPreValidationFailure -FailureCode "FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION" -Message "-FaultInjectStage is strictly prohibited for production root '$SamAttRoot'."
        }
    }

    $AppDir       = Join-Path $SamAttRoot "App"
    $ConfigDir    = Join-Path $SamAttRoot "Config"
    $CertsDir     = Join-Path $SamAttRoot "Certs"
    $EnvFile      = Join-Path $ConfigDir ".env"
    $CertFile     = Join-Path $CertsDir "server.crt"
    $KeyFile      = Join-Path $CertsDir "server.key"
    $LogsRootDir  = Join-Path $DeploymentsDir "logs"
    $WorkerDir    = Join-Path $DeploymentsDir "worker"
    $BootstrapDir = Join-Path $DeploymentsDir "bootstrap\runtime"
    $LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
} catch {
    Exit-SamAttPreValidationFailure -FailureCode "INVALID_REQUIRED_PATH" -Message ("Failed to initialize deployment paths: {0}" -f $_.Exception.Message)
}

$isInScriptsDir = ((Split-Path -Leaf $PSScriptRoot) -ieq "scripts")
$scriptsDir = if ($isInScriptsDir) { $PSScriptRoot } else { Join-Path $PSScriptRoot "scripts" }

# Load local RootResolver / BootstrapRuntime when present (tolerates older cd04898 BootstrapRuntime.ps1)
$loadedBootstrapPath = ""
$trustedLockModule = ""
try {
    foreach ($rrCand in @((Join-Path $scriptsDir "RootResolver.ps1"), (Join-Path $WorkerDir "scripts\RootResolver.ps1"), (Join-Path $AppDir "scripts\RootResolver.ps1"))) {
        if (Test-Path -LiteralPath $rrCand -PathType Leaf) {
            . $rrCand
            break
        }
    }
    foreach ($brCand in @((Join-Path $scriptsDir "BootstrapRuntime.ps1"), (Join-Path $WorkerDir "scripts\BootstrapRuntime.ps1"), (Join-Path $AppDir "scripts\BootstrapRuntime.ps1"))) {
        if (Test-Path -LiteralPath $brCand -PathType Leaf) {
            . $brCand
            $loadedBootstrapPath = $brCand
            break
        }
    }
    # Load trusted host LifecycleLock module early (read-only inspection uses it in DryRun too)
    foreach ($lmCand in @(
        (Join-Path $scriptsDir "LifecycleLock.ps1"),
        (Join-Path $WorkerDir "scripts\LifecycleLock.ps1"),
        (Join-Path $AppDir "scripts\LifecycleLock.ps1")
    )) {
        if (Test-Path -LiteralPath $lmCand -PathType Leaf) {
            $trustedLockModule = $lmCand
            break
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($trustedLockModule)) {
        . $trustedLockModule
    }
} catch {
    Exit-SamAttPreValidationFailure -FailureCode "BOOTSTRAP_MODULE_LOAD_FAILED" -Message ("Failed to load helper modules: {0}" -f $_.Exception.Message) -LoadedBootstrapPath $loadedBootstrapPath
}

# Always enforce strict stdout hygiene in -Json mode and strict zero-write hygiene in -DryRun mode
function Write-SamAttDeployLog {
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [string]$LogFilePath = "",
        [string]$Level = "INFO"
    )
    $safeMsg = Protect-SamAttUpgradeOutputText -Text $Message
    $line = ("[{0}] [{1}] {2}" -f (Get-Date).ToUniversalTime().ToString("o"), $Level, $safeMsg)
    if ((-not $isDryRunMode) -and (-not [string]::IsNullOrWhiteSpace($LogFilePath))) {
        try {
            $logDir = Split-Path -Parent $LogFilePath
            if (-not [string]::IsNullOrWhiteSpace($logDir) -and (-not (Test-Path -LiteralPath $logDir))) {
                New-Item -ItemType Directory -Path $logDir -Force | Out-Null
            }
            [System.IO.File]::AppendAllText($LogFilePath, ($line + "`r`n"), $utf8NoBom)
        } catch {}
    }
    if (-not $Json) {
        Write-Host $line
    }
}

if ($null -eq (Get-Command -Name "Assert-SamAttPathNoReparsePointHierarchy" -CommandType Function -ErrorAction SilentlyContinue)) {
    function Assert-SamAttPathNoReparsePointHierarchy {
        param(
            [Parameter(Mandatory = $true)][string]$TargetPath,
            [string]$FailureCode = "SYMLINK_OR_JUNCTION_FORBIDDEN"
        )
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
}

if ($null -eq (Get-Command -Name "Assert-SamAttCoHostedIsolation" -CommandType Function -ErrorAction SilentlyContinue)) {
    function Assert-SamAttCoHostedIsolation {
        param(
            [string]$CandidatePath = "",
            [string]$ServiceName = "SamAttV2Standalone",
            [int]$HttpsPort = 4101
        )
        if ($ServiceName -match '(?i)(hosoffice|mysql|mariadb|iis|w3svc)') {
            throw "COHOSTED_ISOLATION_VIOLATION: ServiceName '$ServiceName' conflicts with co-hosted hospital services."
        }
        if ($HttpsPort -in @(80, 443, 3306)) {
            throw "COHOSTED_ISOLATION_VIOLATION: HttpsPort $HttpsPort is reserved for co-hosted services."
        }
        if (-not [string]::IsNullOrWhiteSpace($CandidatePath) -and $CandidatePath -match '(?i)(hosoffice|inetpub)') {
            throw "COHOSTED_ISOLATION_VIOLATION: Path '$CandidatePath' overlaps co-hosted hospital system directories."
        }
    }
}

if ($null -eq (Get-Command -Name "Assert-SamAttZipEntriesSafe" -CommandType Function -ErrorAction SilentlyContinue)) {
    function Assert-SamAttZipEntriesSafe {
        param(
            [Parameter(Mandatory = $true)][string]$ZipPath,
            [string]$FailureCode = "UPGRADE_ZIP_UNSAFE"
        )
        Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue
        $reservedRe = '^(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)'
        $seenLower = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
        $count = 0
        try {
            foreach ($entry in $zip.Entries) {
                $name = ([string]$entry.FullName).Replace('\', '/')
                if ([string]::IsNullOrWhiteSpace($name)) { continue }
                if ($name.StartsWith("/") -or $name -match '^[a-zA-Z]:' -or $name.IndexOf([char]0) -ge 0) {
                    throw "${FailureCode}: Absolute or NUL ZIP entry '$name'."
                }
                foreach ($seg in ($name.TrimEnd('/') -split '/')) {
                    if ($seg -eq ".." -or $seg -eq ".") {
                        throw "${FailureCode}: Path traversal segment in ZIP entry '$name'."
                    }
                    if ($seg -match $reservedRe) {
                        throw "${FailureCode}: Windows reserved device name '$seg' in ZIP entry '$name'."
                    }
                }
                if (-not $name.EndsWith("/")) {
                    if (-not $seenLower.Add($name)) {
                        throw "${FailureCode}: Duplicate or case-colliding ZIP entry '$name'."
                    }
                    $count++
                }
            }
        } finally {
            $zip.Dispose()
        }
        return [PSCustomObject]@{ Ok = $true; FileCount = $count }
    }
}

if ($null -eq (Get-Command -Name "Invoke-SamAttRobocopyMirror" -CommandType Function -ErrorAction SilentlyContinue)) {
    function Invoke-SamAttRobocopyMirror {
        param(
            [Parameter(Mandatory = $true)][string]$SourceDir,
            [Parameter(Mandatory = $true)][string]$DestDir,
            [ValidateSet("AppRoot", "SourceSubtree")]
            [string]$CopyScope = "AppRoot",
            [switch]$Mirror,
            [switch]$IncludeApprovedConfigTemplates,
            [string[]]$ExcludeFilePatterns = @(".env", ".env.local", ".env.production", "*.key", "*.crt", "*.pem", "*.pfx", "*.p12", "id_rsa", "*.sqlite", "*.sqlite-wal", "*.sqlite-shm"),
            [string]$LogFilePath = "",
            [string]$FailureCode = "ROBOCOPY_FAILED"
        )
        if (-not (Test-Path -LiteralPath $DestDir)) {
            New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
        }
        $srcCan = [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\', '/')
        $dstCan = [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\', '/')
        $exclNames = @(".git", ".github")
        if ($CopyScope -eq "AppRoot") {
            $exclNames = @(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests", "State")
        }
        $xdList = @()
        foreach ($en in $exclNames) {
            $xdList += (Join-Path $srcCan $en)
            $xdList += (Join-Path $dstCan $en)
        }
        $rcArgs = @($srcCan, $dstCan)
        if ($Mirror) { $rcArgs += "/MIR" } else { $rcArgs += "/E" }
        $rcArgs += @("/XJ", "/R:2", "/W:1")
        if ($xdList.Count -gt 0) { $rcArgs += @("/XD") + $xdList }
        if ($null -ne $ExcludeFilePatterns -and $ExcludeFilePatterns.Count -gt 0) { $rcArgs += @("/XF") + $ExcludeFilePatterns }
        $rcArgs += @("/NFL", "/NDL", "/NJH", "/NJS", "/NP")
        & robocopy.exe @rcArgs | Out-Null
        if ($LASTEXITCODE -gt 7) {
            throw "${FailureCode}: robocopy exited with code $LASTEXITCODE ($SourceDir -> $DestDir)."
        }
        $global:LASTEXITCODE = 0
    }
}

function Read-SamAttJsonFileNoBom {
    param([Parameter(Mandatory = $true)][string]$Path)
    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    if ($raw.Length -gt 0 -and $raw[0] -eq [char]0xFEFF) {
        $raw = $raw.Substring(1)
    }
    return ($raw | ConvertFrom-Json)
}

function Get-OptionalSha256 {
    param([string]$FilePath)
    if ([string]::IsNullOrWhiteSpace($FilePath) -or (-not (Test-Path -LiteralPath $FilePath -PathType Leaf))) {
        return ""
    }
    return (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Resolve-SamAttUpgradeCanonicalLongPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    if ($null -ne (Get-Command -Name "Resolve-SamAttCanonicalLongPath" -CommandType Function -ErrorAction SilentlyContinue)) {
        return (Resolve-SamAttCanonicalLongPath -Path $Path)
    }
    $full = [System.IO.Path]::GetFullPath($Path)
    $isWin = ($PSVersionTable.PSVersion.Major -le 5) -or ($env:OS -eq "Windows_NT") -or ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
    if (-not $isWin) {
        return $full
    }
    if (-not ([System.Management.Automation.PSTypeName]'SamAttWin32PathUtil').Type) {
        $win32Src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SamAttWin32PathUtil {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint GetLongPathNameW(string lpszShortPath, StringBuilder lpszLongPath, uint cchBuffer);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint GetShortPathNameW(string lpszLongPath, StringBuilder lpszShortPath, uint cchBuffer);
}
"@
        Add-Type -TypeDefinition $win32Src -Language CSharp -ErrorAction Stop | Out-Null
    }
    $probePath = $full
    $suffixParts = New-Object System.Collections.Generic.List[string]
    while (-not [string]::IsNullOrWhiteSpace($probePath) -and (-not (Test-Path -LiteralPath $probePath))) {
        $leaf = Split-Path -Leaf $probePath
        $parent = Split-Path -Parent $probePath
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $probePath) { break }
        [void]$suffixParts.Add($leaf)
        $probePath = $parent
    }
    $expandedBase = $probePath
    if (-not [string]::IsNullOrWhiteSpace($probePath) -and (Test-Path -LiteralPath $probePath)) {
        $cap = [uint32]4096
        $sb = New-Object System.Text.StringBuilder([int]$cap)
        $needed = [SamAttWin32PathUtil]::GetLongPathNameW($probePath, $sb, $cap)
        if ($needed -gt $cap) {
            $sb = New-Object System.Text.StringBuilder([int]($needed + 16))
            $needed = [SamAttWin32PathUtil]::GetLongPathNameW($probePath, $sb, [uint32]($needed + 16))
        }
        if ($needed -gt 0) { $expandedBase = $sb.ToString() }
    }
    $resultPath = $expandedBase
    for ($i = $suffixParts.Count - 1; $i -ge 0; $i--) {
        $resultPath = Join-Path $resultPath $suffixParts[$i]
    }
    return [System.IO.Path]::GetFullPath($resultPath)
}

function Get-SamAttUpgradeRelativePath {
    param(
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [Parameter(Mandatory = $true)][string]$FullPath,
        [string]$FailureCode = "RELATIVE_PATH_BASE_MISMATCH"
    )
    if ($null -ne (Get-Command -Name "Get-SamAttCanonicalRelativePath" -CommandType Function -ErrorAction SilentlyContinue)) {
        return (Get-SamAttCanonicalRelativePath -BaseDir $BaseDir -FullPath $FullPath -FailureCode $FailureCode)
    }
    $canonicalBase = (Resolve-SamAttUpgradeCanonicalLongPath -Path $BaseDir).TrimEnd('\', '/')
    $canonicalFull = (Resolve-SamAttUpgradeCanonicalLongPath -Path $FullPath).TrimEnd('\', '/')
    $basePrefix = $canonicalBase + [System.IO.Path]::DirectorySeparatorChar
    if (-not $canonicalFull.StartsWith($basePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "${FailureCode}: Path '$canonicalFull' is outside base directory '$canonicalBase'."
    }
    $rel = $canonicalFull.Substring($basePrefix.Length).Replace('\', '/')
    if ([string]::IsNullOrWhiteSpace($rel) -or $rel.StartsWith("/") -or $rel.Contains(":") -or ($rel -split '/' | Where-Object { $_ -eq "" -or $_ -eq "." -or $_ -eq ".." })) {
        throw "${FailureCode}: Normalized relative path '$rel' is invalid."
    }
    return $rel
}

function ConvertTo-SamAttUpgradeNodeFileUri {
    param([Parameter(Mandatory = $true)][string]$Path)
    if ($null -ne (Get-Command -Name "ConvertTo-SamAttNodeFileUri" -CommandType Function -ErrorAction SilentlyContinue)) {
        return (ConvertTo-SamAttNodeFileUri -Path $Path)
    }
    if ([string]::IsNullOrWhiteSpace($Path) -or (-not (Test-Path -LiteralPath $Path -PathType Leaf))) {
        throw "NODE_IMPORT_FILE_NOT_FOUND: Resolved --import module file '$Path' does not exist."
    }
    $normalized = Resolve-SamAttUpgradeCanonicalLongPath -Path $Path
    $encodedUri = ""
    if ($normalized -match '^\\\\([^\\]+)\\(.+)$') {
        $uncHost = $Matches[1]
        $uncRest = $Matches[2] -replace '\\', '/'
        $segs = @($uncRest.Split('/') | Where-Object { $_ -ne "" }) | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $encodedUri = "file://$uncHost/" + ($segs -join "/")
    } elseif ($normalized -match '^([A-Za-z]:)[\\/](.*)$') {
        $drive = $Matches[1]
        $rest = $Matches[2] -replace '\\', '/'
        $segs = @($rest.Split('/') | Where-Object { $_ -ne "" }) | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $encodedUri = "file:///$drive/" + ($segs -join "/")
    } elseif ($normalized.StartsWith('/')) {
        $segs = @($normalized.TrimStart('/').Split('/') | Where-Object { $_ -ne "" }) | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $encodedUri = "file:///" + ($segs -join "/")
    } else {
        $encodedUri = (New-Object System.Uri($normalized)).AbsoluteUri
    }
    $uriObj = New-Object System.Uri($encodedUri)
    if (-not $uriObj.IsAbsoluteUri -or -not $uriObj.IsFile) {
        throw "NODE_IMPORT_INVALID_URI: Failed to build valid file:// URI for '$normalized'."
    }
    return $uriObj.AbsoluteUri
}

function Get-SamAttDirectoryFileHashMap {
    param([Parameter(Mandatory = $true)][string]$DirectoryPath)
    $map = [ordered]@{}
    if (-not (Test-Path -LiteralPath $DirectoryPath -PathType Container)) {
        return $map
    }
    $rootFull = (Resolve-SamAttUpgradeCanonicalLongPath -Path $DirectoryPath).TrimEnd('\', '/')
    $files = @(Get-ChildItem -LiteralPath $rootFull -Recurse -File -Force | Sort-Object FullName)
    foreach ($f in $files) {
        $rel = Get-SamAttUpgradeRelativePath -BaseDir $rootFull -FullPath $f.FullName -FailureCode "SNAPSHOT_RELPATH_ERROR"
        $map[$rel] = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    return $map
}

function New-SamAttDirectoryHashSnapshot {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][string]$SourceDirectory,
        [Parameter(Mandatory = $true)][string]$BackupDirectory,
        [Parameter(Mandatory = $true)][string]$ManifestPath,
        [string]$LogFilePath = ""
    )
    $existed = Test-Path -LiteralPath $SourceDirectory -PathType Container
    $fileMap = [ordered]@{}
    if ($existed) {
        $fileMap = Get-SamAttDirectoryFileHashMap -DirectoryPath $SourceDirectory
        Invoke-SamAttRobocopyMirror -SourceDir $SourceDirectory -DestDir $BackupDirectory -Mirror -LogFilePath $LogFilePath -FailureCode ("{0}_SNAPSHOT_BACKUP_FAILED" -f $Label.ToUpperInvariant())
        # Verify backup copy matches source hashes 1:1 BEFORE we ever touch live directory
        $backupMap = Get-SamAttDirectoryFileHashMap -DirectoryPath $BackupDirectory
        if ($backupMap.Count -ne $fileMap.Count) {
            throw ("{0}_SNAPSHOT_VERIFY_FAILED: Backup file count ({1}) != source file count ({2})." -f $Label.ToUpperInvariant(), $backupMap.Count, $fileMap.Count)
        }
        foreach ($k in $fileMap.Keys) {
            if ((-not $backupMap.Contains($k)) -or ($backupMap[$k] -ne $fileMap[$k])) {
                throw ("{0}_SNAPSHOT_VERIFY_FAILED: Backup SHA-256 verification failed for '{1}'." -f $Label.ToUpperInvariant(), $k)
            }
        }
    }
    $manifestObj = [ordered]@{
        schemaVersion   = 1
        label           = $Label
        algorithm       = "SHA-256"
        capturedAtUtc   = (Get-Date).ToUniversalTime().ToString("o")
        sourceDirectory = $SourceDirectory
        backupDirectory = $BackupDirectory
        existed         = $existed
        fileCount       = $fileMap.Count
        files           = $fileMap
    }
    $manParent = Split-Path -Parent $ManifestPath
    if (-not [string]::IsNullOrWhiteSpace($manParent) -and (-not (Test-Path -LiteralPath $manParent))) {
        New-Item -ItemType Directory -Path $manParent -Force | Out-Null
    }
    [System.IO.File]::WriteAllText($ManifestPath, (($manifestObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
    return [PSCustomObject]@{
        Label           = $Label
        Existed         = $existed
        SourceDirectory = $SourceDirectory
        BackupDirectory = $BackupDirectory
        ManifestPath    = $ManifestPath
        FileCount       = $fileMap.Count
        Files           = $fileMap
    }
}

function Restore-SamAttDirectoryHashSnapshot {
    param(
        [Parameter(Mandatory = $true)]$Snapshot,
        [string]$LogFilePath = ""
    )
    $errors = New-Object System.Collections.Generic.List[string]
    $missingFiles = New-Object System.Collections.Generic.List[string]
    $mismatchedFiles = New-Object System.Collections.Generic.List[string]
    $extraFiles = New-Object System.Collections.Generic.List[string]
    $verifiedCount = 0
    $targetDir = [string]$Snapshot.SourceDirectory

    try {
        if (-not $Snapshot.Existed) {
            if (Test-Path -LiteralPath $targetDir) {
                Remove-Item -LiteralPath $targetDir -Recurse -Force -ErrorAction Stop
            }
            if (Test-Path -LiteralPath $targetDir) {
                [void]$errors.Add("Target directory '$targetDir' still exists after non-existent snapshot cleanup.")
            }
        } else {
            if (-not (Test-Path -LiteralPath $Snapshot.BackupDirectory -PathType Container)) {
                [void]$errors.Add("Backup directory '$($Snapshot.BackupDirectory)' is missing.")
            } else {
                Invoke-SamAttRobocopyMirror -SourceDir $Snapshot.BackupDirectory -DestDir $targetDir -Mirror -LogFilePath $LogFilePath -FailureCode ("{0}_RESTORE_MIRROR_FAILED" -f ([string]$Snapshot.Label).ToUpperInvariant())
                $postMap = Get-SamAttDirectoryFileHashMap -DirectoryPath $targetDir
                foreach ($k in $Snapshot.Files.Keys) {
                    if (-not $postMap.Contains($k)) {
                        [void]$missingFiles.Add($k)
                    } elseif ($postMap[$k] -ne $Snapshot.Files[$k]) {
                        [void]$mismatchedFiles.Add($k)
                    } else {
                        $verifiedCount++
                    }
                }
                foreach ($pk in $postMap.Keys) {
                    if (-not $Snapshot.Files.Contains($pk)) {
                        [void]$extraFiles.Add($pk)
                    }
                }
                if ($missingFiles.Count -gt 0) {
                    [void]$errors.Add("Missing restored files ($($missingFiles.Count)): $($missingFiles -join ', ')")
                }
                if ($mismatchedFiles.Count -gt 0) {
                    [void]$errors.Add("SHA-256 mismatched restored files ($($mismatchedFiles.Count)): $($mismatchedFiles -join ', ')")
                }
                if ($extraFiles.Count -gt 0) {
                    [void]$errors.Add("Unexpected extra files remained after restore ($($extraFiles.Count)): $($extraFiles -join ', ')")
                }
            }
        }
    } catch {
        [void]$errors.Add($_.Exception.Message)
    }

    $restoreOk = ($errors.Count -eq 0 -and $missingFiles.Count -eq 0 -and $mismatchedFiles.Count -eq 0 -and $extraFiles.Count -eq 0)
    return [ordered]@{
        label             = $Snapshot.Label
        ok                = $restoreOk
        existedBefore     = [bool]$Snapshot.Existed
        expectedFileCount = [int]$Snapshot.FileCount
        verifiedFileCount = $verifiedCount
        missingFiles      = @($missingFiles)
        mismatchedFiles   = @($mismatchedFiles)
        extraFiles        = @($extraFiles)
        manifestPath      = $Snapshot.ManifestPath
        errors            = @($errors)
    }
}

function ConvertTo-SamAttProcessArgString {
    param([AllowEmptyString()][AllowEmptyCollection()][string[]]$Arguments = @())
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($arg in $Arguments) {
        if ($null -eq $arg) {
            [void]$parts.Add('""')
            continue
        }
        $s = [string]$arg
        if ($s.Length -eq 0) {
            [void]$parts.Add('""')
        } elseif ($s -match '[\s"]') {
            $escaped = $s -replace '(\\*)"', '$1$1\"'
            $escaped = $escaped -replace '(\\+)$', '$1$1'
            [void]$parts.Add('"' + $escaped + '"')
        } else {
            [void]$parts.Add($s)
        }
    }
    return ($parts -join ' ')
}

function Invoke-SamAttNodeCliWithEnv {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [string]$EnvFilePath = ""
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $NodeExe
    $psi.Arguments = ConvertTo-SamAttProcessArgString -Arguments $Arguments
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $scrubTargets = @("SAM_ATT_AUTO_MIGRATE", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION", "SAM_ATT_DATA_MODE", "SAM_ATT_ENV_PATH", "DOTENV_CONFIG_PATH")
    $existingPsiKeys = @($psi.EnvironmentVariables.Keys)
    foreach ($ek in $existingPsiKeys) {
        $ekStr = [string]$ek
        foreach ($scrubKey in $scrubTargets) {
            if ([string]::Equals($ekStr, $scrubKey, [System.StringComparison]::OrdinalIgnoreCase)) {
                $psi.EnvironmentVariables.Remove($ekStr)
                break
            }
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($EnvFilePath) -and (Test-Path -LiteralPath $EnvFilePath -PathType Leaf)) {
        $psi.EnvironmentVariables["SAM_ATT_ENV_PATH"] = $EnvFilePath
        $rawEnv = [System.IO.File]::ReadAllText($EnvFilePath, [System.Text.Encoding]::UTF8)
        $nodeEnvKeys = @($psi.EnvironmentVariables.Keys | Where-Object { [string]::Equals([string]$_, "NODE_ENV", [System.StringComparison]::OrdinalIgnoreCase) })
        foreach ($nek in $nodeEnvKeys) {
            $psi.EnvironmentVariables.Remove([string]$nek)
        }
        if (-not ($rawEnv -match '(?m)^\s*NODE_ENV\s*=')) {
            $psi.EnvironmentVariables["NODE_ENV"] = "production"
        }
    }

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdOutTask = $proc.StandardOutput.ReadToEndAsync()
    $stdErrTask = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()
    return [PSCustomObject]@{
        ExitCode = $proc.ExitCode
        StdOut   = $stdOutTask.GetAwaiter().GetResult()
        StdErr   = $stdErrTask.GetAwaiter().GetResult()
    }
}

function ConvertFrom-SamAttUpgradeStrictJson {
    param(
        [AllowNull()][object]$ProcessResult = $null,
        [AllowEmptyString()][AllowNull()][string]$Text = "",
        [string]$Context = "UpgradeCli"
    )
    if ($null -ne (Get-Command -Name "ConvertFrom-SamAttStrictJsonOutput" -CommandType Function -ErrorAction SilentlyContinue)) {
        return ConvertFrom-SamAttStrictJsonOutput -ProcessResult $ProcessResult -Text $Text -RequireObject -Context $Context -FailureCode "INVALID_CLI_JSON_OUTPUT"
    }
    $rawText = if ($null -ne $ProcessResult -and $null -ne $ProcessResult.PSObject.Properties["StdOut"]) {
        [string]$ProcessResult.StdOut
    } else {
        [string]$Text
    }
    $exitCode = if ($null -ne $ProcessResult -and $null -ne $ProcessResult.PSObject.Properties["ExitCode"] -and $null -ne $ProcessResult.ExitCode) {
        [int]$ProcessResult.ExitCode
    } else {
        $null
    }
    if ([string]::IsNullOrWhiteSpace($rawText)) {
        throw "INVALID_CLI_JSON_OUTPUT_EMPTY (${Context}): Command produced empty stdout (ExitCode=$exitCode)."
    }
    $trimmed = $rawText.Trim()
    if (-not ($trimmed.StartsWith("{") -and $trimmed.EndsWith("}"))) {
        $safePreview = Protect-SamAttUpgradeOutputText -Text $trimmed
        if ($safePreview.Length -gt 240) { $safePreview = $safePreview.Substring(0, 240) + "..." }
        throw "INVALID_CLI_JSON_OUTPUT_MIXED_STDOUT (${Context}): Stdout contains non-JSON text or mixed console output: $safePreview"
    }
    try {
        $parsed = $trimmed | ConvertFrom-Json -ErrorAction Stop
    } catch {
        throw "INVALID_CLI_JSON_OUTPUT_MALFORMED (${Context}): Failed to parse single valid JSON object from stdout: $($_.Exception.Message)"
    }
    if ($null -eq $parsed) {
        throw "INVALID_CLI_JSON_OUTPUT_NULL (${Context}): Parsed JSON payload is null."
    }
    if (($null -ne $exitCode) -and ($exitCode -eq 0) -and ($null -ne $parsed.PSObject.Properties["ok"]) -and ($parsed.ok -is [bool]) -and (-not $parsed.ok)) {
        throw "INVALID_CLI_JSON_OUTPUT_EXIT_OK_MISMATCH (${Context}): Process exited 0 while JSON reported ok=false."
    }
    return $parsed
}

function Resolve-SamAttUpgradeNodeRuntime {
    param(
        [string]$ExplicitNodeExe = "",
        [string]$PackageRoot = ""
    )
    if (-not [string]::IsNullOrWhiteSpace($ExplicitNodeExe) -and (Test-Path -LiteralPath $ExplicitNodeExe -PathType Leaf)) {
        return $ExplicitNodeExe
    }
    if (-not [string]::IsNullOrWhiteSpace($PackageRoot)) {
        $privateCandidate = Join-Path $PackageRoot "Runtime\Node\node.exe"
        if ((Test-Path -LiteralPath $privateCandidate -PathType Leaf) -and ((Get-Item -LiteralPath $privateCandidate -Force).Length -gt 1048576)) {
            return $privateCandidate
        }
    }
    if ($null -ne (Get-Command -Name "Resolve-SamAttNodeRuntime" -CommandType Function -ErrorAction SilentlyContinue)) {
        try {
            $rtResolved = Resolve-SamAttNodeRuntime
            if ($null -ne $rtResolved -and (-not [string]::IsNullOrWhiteSpace($rtResolved.NodeExe)) -and (Test-Path -LiteralPath $rtResolved.NodeExe -PathType Leaf)) {
                return $rtResolved.NodeExe
            }
        } catch {}
    }
    return ""
}

function Invoke-SamAttUpgradeVerifyDistAssets {
    param([Parameter(Mandatory = $true)][string]$PackageRoot)
    $distIndex = Join-Path $PackageRoot "dist\index.html"
    if (-not (Test-Path -LiteralPath $distIndex -PathType Leaf) -or (Get-Item -LiteralPath $distIndex -Force).Length -le 0) {
        throw "PREBUILT_DIST_INDEX_MISSING: Missing or empty dist\index.html."
    }
    $html = [System.IO.File]::ReadAllText($distIndex, [System.Text.Encoding]::UTF8)
    $distDirFull = [System.IO.Path]::GetFullPath((Join-Path $PackageRoot "dist")).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $checkedCount = 0
    foreach ($m in [regex]::Matches($html, '(?i)<(?:script|link)\b[^>]*(?:src|href)\s*=\s*(?:"([^"]+)"|''([^'']+)'')[^>]*>')) {
        $rawVal = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
        if ([string]::IsNullOrWhiteSpace($rawVal)) { continue }
        $lw = $rawVal.Trim().ToLowerInvariant()
        if ($lw.StartsWith("http://") -or $lw.StartsWith("https://") -or $lw.StartsWith("//") -or $lw.StartsWith("data:") -or $lw.StartsWith("blob:") -or $lw.StartsWith("#")) { continue }
        $relA = (($rawVal -split '[?#]')[0].Trim()).Replace('\', '/')
        if ($relA.StartsWith("/Sam_Att/", [System.StringComparison]::OrdinalIgnoreCase)) { $relA = $relA.Substring(9) }
        elseif ($relA.StartsWith("./")) { $relA = $relA.Substring(2) }
        elseif ($relA.StartsWith("/")) { $relA = $relA.Substring(1) }
        if ([string]::IsNullOrWhiteSpace($relA)) { continue }
        $assetFull = [System.IO.Path]::GetFullPath((Join-Path (Join-Path $PackageRoot "dist") ($relA.Replace('/', '\'))))
        if (-not $assetFull.StartsWith($distDirFull, [System.StringComparison]::OrdinalIgnoreCase) -or (-not (Test-Path -LiteralPath $assetFull -PathType Leaf))) {
            throw "PREBUILT_DIST_ASSET_MISSING: Missing referenced dist asset '$relA'."
        }
        $checkedCount++
    }
    return [PSCustomObject]@{ Ok = $true; CheckedAssets = $checkedCount }
}

function Invoke-SamAttUpgradeVerifyFileIntegrity {
    param([Parameter(Mandatory = $true)][string]$PackageRoot)
    if ($null -ne (Get-Command -Name "Assert-SamAttFileIntegrityManifestValid" -CommandType Function -ErrorAction SilentlyContinue)) {
        $delegatedRes = Assert-SamAttFileIntegrityManifestValid -RootDir $PackageRoot
        $vCount = 0
        if ($null -ne $delegatedRes) {
            if ($null -ne $delegatedRes.PSObject.Properties["VerifiedFileCount"]) {
                $vCount = [int]$delegatedRes.VerifiedFileCount
            } elseif ($null -ne $delegatedRes.PSObject.Properties["FileCount"]) {
                $vCount = [int]$delegatedRes.FileCount
            }
        }
        if ($vCount -le 0) {
            throw "INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json verified 0 file entries (must be > 0)."
        }
        return [PSCustomObject]@{ Ok = $true; FileCount = $vCount; VerifiedFileCount = $vCount }
    }
    $intPath = Join-Path $PackageRoot "file-integrity-manifest.json"
    if (-not (Test-Path -LiteralPath $intPath -PathType Leaf)) {
        throw "INVALID_INTEGRITY_MANIFEST: Missing file-integrity-manifest.json."
    }
    $intObj = Read-SamAttJsonFileNoBom -Path $intPath
    if ([int]$intObj.schemaVersion -ne 1 -or [string]$intObj.algorithm -ne "SHA-256" -or $null -eq $intObj.files) {
        throw "INVALID_INTEGRITY_MANIFEST: Invalid file-integrity-manifest.json header."
    }
    $rootCanonical = (Resolve-SamAttUpgradeCanonicalLongPath -Path $PackageRoot).TrimEnd('\', '/')
    $rootPrefix = $rootCanonical + [System.IO.Path]::DirectorySeparatorChar
    $props = @($intObj.files.PSObject.Properties)
    if ($props.Count -le 0 -or ($null -ne $intObj.PSObject.Properties["fileCount"] -and ([int]$intObj.fileCount -le 0 -or [int]$intObj.fileCount -ne $props.Count))) {
        throw "INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json fileCount mismatch or empty manifest."
    }
    $seenCi = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $verifiedCount = 0
    foreach ($p in $props) {
        $relF = ([string]$p.Name).Replace('\', '/')
        $expH = ([string]$p.Value).Trim().ToLowerInvariant()
        if ([string]::IsNullOrWhiteSpace($relF) -or $relF -ne $relF.Trim() -or $relF.Contains("..") -or $relF.StartsWith("/") -or $relF.EndsWith("/") -or $relF.StartsWith("./") -or $relF.Contains("//") -or $relF -match '^[a-zA-Z]:' -or $expH -notmatch '^[a-f0-9]{64}$') {
            throw "INVALID_INTEGRITY_MANIFEST: Unsafe entry '$relF' in file-integrity-manifest.json."
        }
        if (-not $seenCi.Add($relF)) {
            throw "INVALID_INTEGRITY_MANIFEST: Duplicate normalized path '$relF' in file-integrity-manifest.json."
        }
        if ($relF -match '(?i)(^|/)\.env(\.production|\.local)?$|\.(pem|key|pfx|p12)$|(^|/)id_rsa$') {
            throw "UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT: Forbidden secret path '$relF' in file-integrity-manifest.json."
        }
        $fullF = Resolve-SamAttUpgradeCanonicalLongPath -Path (Join-Path $rootCanonical ($relF.Replace('/', '\')))
        if (-not $fullF.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or (-not (Test-Path -LiteralPath $fullF -PathType Leaf))) {
            throw "PREBUILT_INTEGRITY_HASH_MISMATCH: Listed file '$relF' missing."
        }
        $actH = (Get-FileHash -LiteralPath $fullF -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actH -ne $expH) {
            throw "PREBUILT_INTEGRITY_HASH_MISMATCH: SHA-256 mismatch for '$relF'."
        }
        $verifiedCount++
    }
    if ($verifiedCount -le 0 -or $verifiedCount -ne $props.Count) {
        throw "INVALID_INTEGRITY_MANIFEST: Verified file count ($verifiedCount) does not match manifest count ($($props.Count))."
    }
    return [PSCustomObject]@{ Ok = $true; FileCount = $verifiedCount; VerifiedFileCount = $verifiedCount }
}

function Invoke-SamAttUpgradeVerifyPrivateRuntime {
    param([Parameter(Mandatory = $true)][string]$PackageRoot)
    if ($null -ne (Get-Command -Name "Assert-SamAttPrivateRuntimeManifestValid" -CommandType Function -ErrorAction SilentlyContinue)) {
        $rtRes = Assert-SamAttPrivateRuntimeManifestValid -RootDir $PackageRoot
        foreach ($nmPkg in @("dotenv", "express", "mysql2", "tsx")) {
            if (-not (Test-Path -LiteralPath (Join-Path $PackageRoot ("node_modules\" + $nmPkg + "\package.json")) -PathType Leaf)) {
                throw "PREBUILT_RUNTIME_MODULES_MISSING: Missing node_modules\$nmPkg\package.json."
            }
        }
        return $rtRes
    }
    $nodeP = Join-Path $PackageRoot "Runtime\Node\node.exe"
    $rtMP  = Join-Path $PackageRoot "Runtime\Node\runtime-manifest.json"
    $winP  = Join-Path $PackageRoot "Service\WinSW\SamAttV2Standalone.exe"
    if ((-not (Test-Path -LiteralPath $nodeP -PathType Leaf)) -or (-not (Test-Path -LiteralPath $rtMP -PathType Leaf)) -or (-not (Test-Path -LiteralPath $winP -PathType Leaf))) {
        throw "PRIVATE_RUNTIME_MISSING: Missing Runtime\Node\node.exe, runtime-manifest.json, or Service\WinSW\SamAttV2Standalone.exe."
    }
    $rtO = Read-SamAttJsonFileNoBom -Path $rtMP
    $expNode = ([string]$rtO.nodeExeSha256).Trim().ToLowerInvariant()
    $actNode = (Get-FileHash -LiteralPath $nodeP -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expNode -notmatch '^[a-f0-9]{64}$' -or $actNode -ne $expNode) {
        throw "PRIVATE_RUNTIME_HASH_MISMATCH: Runtime\Node\node.exe SHA-256 mismatch."
    }
    $actWin = (Get-FileHash -LiteralPath $winP -Algorithm SHA256).Hash.ToLowerInvariant()
    $expWin = ""
    if ($null -ne $rtO.PSObject.Properties["winsw"] -and $null -ne $rtO.winsw -and $null -ne $rtO.winsw.PSObject.Properties["sha256"]) {
        $expWin = ([string]$rtO.winsw.sha256).Trim().ToLowerInvariant()
    } elseif ($null -ne $rtO.PSObject.Properties["winswSha256"]) {
        $expWin = ([string]$rtO.winswSha256).Trim().ToLowerInvariant()
    }
    if (-not [string]::IsNullOrWhiteSpace($expWin) -and $actWin -ne $expWin) {
        throw "PRIVATE_RUNTIME_HASH_MISMATCH: Service\WinSW\SamAttV2Standalone.exe SHA-256 mismatch."
    }
    foreach ($nmPkg in @("dotenv", "express", "mysql2", "tsx")) {
        if (-not (Test-Path -LiteralPath (Join-Path $PackageRoot ("node_modules\" + $nmPkg + "\package.json")) -PathType Leaf)) {
            throw "PREBUILT_RUNTIME_MODULES_MISSING: Missing node_modules\$nmPkg\package.json."
        }
    }
    return [PSCustomObject]@{ Ok = $true; NodeExeSha256 = $actNode; WinswSha256 = $actWin }
}

function Invoke-SamAttReadOnlyLifecycleLockCheck {
    param([Parameter(Mandatory = $true)][string]$LockPath)
    if (-not (Test-Path -LiteralPath $LockPath -PathType Leaf)) {
        return [ordered]@{
            ok        = $true
            status    = "AVAILABLE"
            lockPath  = $LockPath
            lockFound = $false
            detail    = "No active lifecycle.lock present (read-only check)."
        }
    }
    $metaData = $null
    if ($null -ne (Get-Command -Name "Read-LifecycleLockMetadataSafe" -CommandType Function -ErrorAction SilentlyContinue)) {
        $lockRead = Read-LifecycleLockMetadataSafe -LockFilePath $LockPath
        if ($null -ne $lockRead -and [string]$lockRead.status -eq "VALID" -and $null -ne $lockRead.data) {
            $metaData = $lockRead.data
        }
    } else {
        try {
            $metaData = Read-SamAttJsonFileNoBom -Path $LockPath
        } catch {}
    }
    if ($null -eq $metaData) {
        return [ordered]@{
            ok        = $false
            status    = "UNREADABLE_LOCK"
            lockPath  = $LockPath
            lockFound = $true
            detail    = "LIFECYCLE_LOCK_UNREADABLE: Existing lifecycle.lock could not be parsed cleanly (read-only check; not modified)."
        }
    }
    $lockOwnerPid = 0
    if ($null -ne $metaData.PSObject.Properties["pid"] -and $null -ne $metaData.pid) {
        $lockOwnerPid = [int]$metaData.pid
    } elseif ($null -ne $metaData.PSObject.Properties["ownerPid"] -and $null -ne $metaData.ownerPid) {
        $lockOwnerPid = [int]$metaData.ownerPid
    }
    if ($lockOwnerPid -le 0) {
        return [ordered]@{
            ok        = $false
            status    = "UNREADABLE_LOCK"
            lockPath  = $LockPath
            lockFound = $true
            detail    = "LIFECYCLE_LOCK_UNREADABLE: Existing lifecycle.lock is missing a valid owner PID (read-only check; not modified)."
        }
    }
    $lockOwnerStart = ""
    if ($null -ne $metaData.PSObject.Properties["ownerStartTimeUtc"] -and $null -ne $metaData.ownerStartTimeUtc) {
        $lockOwnerStart = [string]$metaData.ownerStartTimeUtc
    }
    $lockOperation = ""
    if ($null -ne $metaData.PSObject.Properties["operation"] -and $null -ne $metaData.operation) {
        $lockOperation = [string]$metaData.operation
    }
    $ownerAlive = $false
    if ($null -ne (Get-Command -Name "Test-LockOwnerProcessAlive" -CommandType Function -ErrorAction SilentlyContinue)) {
        $ownerAlive = Test-LockOwnerProcessAlive -OwnerPid $lockOwnerPid -RecordedStartTimeUtc $lockOwnerStart
    } else {
        try {
            $pObj = Get-Process -Id $lockOwnerPid -ErrorAction SilentlyContinue
            $ownerAlive = ($null -ne $pObj)
        } catch {
            $ownerAlive = $false
        }
    }
    if ($ownerAlive) {
        return [ordered]@{
            ok        = $false
            status    = "LOCKED_BY_ACTIVE_PROCESS"
            lockPath  = $LockPath
            lockFound = $true
            ownerPid  = $lockOwnerPid
            operation = $lockOperation
            detail    = ("LIFECYCLE_LOCK_ACTIVE: Active lifecycle lock held by PID {0} (Operation={1})." -f $lockOwnerPid, $lockOperation)
        }
    }
    return [ordered]@{
        ok        = $true
        status    = "STALE_LOCK_DETECTED_RECLAIMABLE"
        lockPath  = $LockPath
        lockFound = $true
        ownerPid  = $lockOwnerPid
        operation = $lockOperation
        detail    = "Stale lifecycle.lock detected (owner PID not alive); left untouched during read-only check."
    }
}

function Invoke-SamAttVerifyAllPreconditions {
    param(
        [Parameter(Mandatory = $true)][string]$TempExtractRoot,
        [switch]$IsDryRun
    )
    $checks = [ordered]@{
        approvedReleasePolicy          = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        releaseIdAndCommitSha          = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        artifactSha256                 = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        archiveStructureAndPathSafety  = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        packageClassification          = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        releaseManifest                = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        buildProvenance                = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        fileIntegrityManifest          = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        distAssets                     = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        privateRuntimeAndWinSW         = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        migrationInventoryAndPreflight = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
        lifecycleLockAvailability      = [ordered]@{ ok = $false; status = "NOT_RUN"; detail = "" }
    }

    $ctx = [ordered]@{
        approvedEntry            = $null
        expectedCommit           = ""
        expectedZipSha           = ""
        actualZipSha             = ""
        pkgRoot                  = ""
        classification           = $null
        nodeExeResolved          = ""
        migrationFiles           = @()
        appliedVersions          = @()
        currentSchemaVersion     = ""
        pendingMigrations        = @()
        checksumMismatches       = @()
        migration008Status       = "UNKNOWN"
        databaseBackupRiskStatus = "NOT_EVALUATED"
        preflightResult          = $null
        checkOnlyResult          = $null
        checks                   = $checks
    }

    # Check 12 (read-only lock check can always run independently)
    $checks.lifecycleLockAvailability = Invoke-SamAttReadOnlyLifecycleLockCheck -LockPath $LockFilePath

    # Check 1: Approved Release Policy
    try {
        if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath) -or (-not (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf))) {
            throw "POLICY_MISSING: Approved release policy '$ApprovedReleasesPath' not found."
        }
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $ApprovedReleasesPath -FailureCode "UPGRADE_PATH_UNSAFE"
        $policyObj = Read-SamAttJsonFileNoBom -Path $ApprovedReleasesPath
        if ($null -eq $policyObj -or $policyObj.autoUpdate -eq $true) {
            throw "POLICY_AUTO_UPDATE_FORBIDDEN: approved-releases.json must keep autoUpdate=false."
        }
        if ([string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
            throw "APPROVED_RELEASE_ID_REQUIRED: Specify -ApprovedReleaseId matching approved-releases.json."
        }
        $approvedEntry = @($policyObj.approvedReleases) | Where-Object { ([string]$_.id) -eq $ApprovedReleaseId.Trim() } | Select-Object -First 1
        if ($null -eq $approvedEntry) {
            throw "RELEASE_NOT_APPROVED: ReleaseId '$ApprovedReleaseId' is not present in approved-releases.json."
        }
        $entryProv = ""
        if ($null -ne $approvedEntry.PSObject.Properties["provenance"] -and $null -ne $approvedEntry.provenance) {
            $entryProv = ([string]$approvedEntry.provenance).Trim()
        }
        if ($entryProv.Length -lt 3) {
            throw "INVALID_RELEASE_PROVENANCE: Approved release '$ApprovedReleaseId' is missing valid provenance in approved-releases.json."
        }
        $ctx.approvedEntry = $approvedEntry
        $checks.approvedReleasePolicy = [ordered]@{
            ok                = $true
            status            = "PASS"
            policyPath        = $ApprovedReleasesPath
            autoUpdate        = $false
            approvedReleaseId = $ApprovedReleaseId.Trim()
            provenance        = $entryProv
            detail            = "Approved release policy valid, provenance present, and autoUpdate=false."
        }
    } catch {
        $checks.approvedReleasePolicy = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
    }

    # Check 2: Release ID, Commit SHA & Installed Host Forward-Only Ancestry
    if ($checks.approvedReleasePolicy.ok) {
        try {
            $expCommit = ([string]$ctx.approvedEntry.commitSha).Trim().ToLowerInvariant()
            if ($expCommit -notmatch '^[a-f0-9]{40}$') {
                throw "INVALID_APPROVED_COMMIT: Release '$ApprovedReleaseId' has invalid commitSha '$expCommit'."
            }
            if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -and ($TargetCommit.Trim().ToLowerInvariant() -ne $expCommit)) {
                throw "COMMIT_MISMATCH: Specified -TargetCommit '$TargetCommit' != approved '$expCommit'."
            }
            $ctx.expectedCommit = $expCommit

            $ancestryDetail = "No existing installed release-manifest.json; initial/fresh baseline."
            $ancestryRelation = "INITIAL_INSTALL"
            $ancestryMethod = "INITIAL_INSTALL"
            $installedManifestPath = Join-Path $AppDir "release-manifest.json"
            if (Test-Path -LiteralPath $installedManifestPath -PathType Leaf) {
                $toolkitParentDir = Split-Path -Parent $scriptsDir
                $ancCmd = Get-Command -Name "Invoke-SamAttForwardAncestryCheck" -CommandType Function -ErrorAction SilentlyContinue
                if (
                    ($null -ne (Get-Command -Name "Resolve-SamAttTrustedVerifierRuntime" -CommandType Function -ErrorAction SilentlyContinue)) -and
                    ($null -ne $ancCmd)
                ) {
                    $hostVerifier = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $toolkitParentDir -PreferWorkerFirst
                    if ($null -eq $hostVerifier) {
                        throw "ORDERING_UNPROVABLE: Existing App\release-manifest.json found, but no trusted verifier runtime is available to prove forward-only commit ancestry."
                    }
                    $hostNodeExe = Resolve-SamAttUpgradeNodeRuntime -ExplicitNodeExe $NodeExecutablePath
                    if ([string]::IsNullOrWhiteSpace($hostNodeExe)) {
                        throw "ORDERING_UNPROVABLE: Existing App\release-manifest.json found, but no verified Node.js runtime is available to prove forward-only commit ancestry."
                    }
                    if (-not [string]::IsNullOrWhiteSpace($GitRepoDir)) {
                        if (-not (Test-Path -LiteralPath $GitRepoDir -PathType Container)) {
                            throw "ORDERING_UNPROVABLE: Specified -GitRepoDir '$GitRepoDir' does not exist."
                        }
                        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $GitRepoDir -FailureCode "ORDERING_UNPROVABLE"
                        if (-not (Test-Path -LiteralPath (Join-Path $GitRepoDir ".git"))) {
                            throw "ORDERING_UNPROVABLE: Specified -GitRepoDir '$GitRepoDir' does not contain a valid .git directory."
                        }
                    }
                    $ancInvokeParams = @{
                        NodeExe              = $hostNodeExe
                        VerifierRuntime      = $hostVerifier
                        ApprovedReleasesPath = $ApprovedReleasesPath
                        AppDir               = $AppDir
                        TargetCommit         = $expCommit
                        ApprovedReleaseId    = $ApprovedReleaseId
                        EnvFilePath          = $EnvFile
                        ProofFilePath        = $AncestryProofPath
                        LogFilePath          = $(if ($IsDryRun) { "" } else { $LogFilePath })
                    }
                    if ($ancCmd.Parameters.ContainsKey("GitRepoDir") -and (-not [string]::IsNullOrWhiteSpace($GitRepoDir))) {
                        $ancInvokeParams["GitRepoDir"] = $GitRepoDir
                    }
                    if ($ancCmd.Parameters.ContainsKey("NoGitHubCompare") -and $NoGitHubCompare) {
                        $ancInvokeParams["NoGitHubCompare"] = $true
                    }
                    $ancRes = Invoke-SamAttForwardAncestryCheck @ancInvokeParams
                    $ancestryRelation = [string]$ancRes.relation
                    $ancestryMethod = [string]$ancRes.method
                    $ancestryDetail = ("Forward-only ancestry verified via installed verifier ({0}, method={1})." -f $ancestryRelation, $ancestryMethod)
                } else {
                    throw "ORDERING_UNPROVABLE: Existing App\release-manifest.json found, but forward-only ancestry verification functions are unavailable."
                }
            }
            $checks.releaseIdAndCommitSha = [ordered]@{
                ok                    = $true
                status                = "PASS"
                releaseId             = $ApprovedReleaseId.Trim()
                commitSha             = $expCommit
                ancestryRelation      = $ancestryRelation
                ancestryMethod        = $ancestryMethod
                customGitRepoUsed     = (-not [string]::IsNullOrWhiteSpace($GitRepoDir))
                githubCompareDisabled = [bool]$NoGitHubCompare
                detail                = $ancestryDetail
            }
        } catch {
            $checks.releaseIdAndCommitSha = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }
    } else {
        $checks.releaseIdAndCommitSha = [ordered]@{ ok = $false; status = "BLOCKED"; detail = "Skipped because approvedReleasePolicy failed." }
    }

    # Check 3: Artifact SHA-256
    if ([string]::IsNullOrWhiteSpace($SourceArchivePath) -or (-not (Test-Path -LiteralPath $SourceArchivePath -PathType Leaf))) {
        $checks.artifactSha256 = [ordered]@{
            ok     = $false
            status = "FAIL"
            detail = "ARTIFACT_ARCHIVE_REQUIRED: Specify -SourceArchivePath pointing to the verified release ZIP package."
        }
    } elseif ($checks.approvedReleasePolicy.ok) {
        try {
            Assert-SamAttPathNoReparsePointHierarchy -TargetPath $SourceArchivePath -FailureCode "UPGRADE_PATH_UNSAFE"
            Assert-SamAttPathNoReparsePointHierarchy -TargetPath $SamAttRoot -FailureCode "UPGRADE_PATH_UNSAFE"
            $expZipSha = ([string]$ctx.approvedEntry.artifactSha256).Trim().ToLowerInvariant()
            if ($expZipSha -notmatch '^[a-f0-9]{64}$') {
                throw "INVALID_ARTIFACT_SHA256: Approved entry '$ApprovedReleaseId' missing valid 64-hex artifactSha256."
            }
            $actZipSha = (Get-FileHash -LiteralPath $SourceArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actZipSha -ne $expZipSha) {
                throw "ARTIFACT_SHA256_MISMATCH: Expected archive SHA-256 '$expZipSha', got '$actZipSha'."
            }
            $ctx.expectedZipSha = $expZipSha
            $ctx.actualZipSha = $actZipSha
            $checks.artifactSha256 = [ordered]@{
                ok             = $true
                status         = "PASS"
                artifactSha256 = $actZipSha
                detail         = "Archive SHA-256 matches approved-releases.json."
            }
        } catch {
            $checks.artifactSha256 = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }
    } else {
        $checks.artifactSha256 = [ordered]@{ ok = $false; status = "BLOCKED"; detail = "Skipped because approvedReleasePolicy failed." }
    }

    # Check 4: Archive structure & ZIP safety + isolated temp extract (OS %TEMP% only)
    if ($checks.artifactSha256.ok) {
        try {
            $zipScan = Assert-SamAttZipEntriesSafe -ZipPath $SourceArchivePath -FailureCode "UPGRADE_ZIP_UNSAFE"
            New-Item -ItemType Directory -Path $TempExtractRoot -Force | Out-Null
            $prevProg = $ProgressPreference
            try {
                $ProgressPreference = "SilentlyContinue"
                Expand-Archive -LiteralPath $SourceArchivePath -DestinationPath $TempExtractRoot -Force
            } finally {
                $ProgressPreference = $prevProg
            }
            $pkgRoot = $TempExtractRoot
            $topEntries = @(Get-ChildItem -LiteralPath $TempExtractRoot -Force)
            if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer -and (-not (Test-Path -LiteralPath (Join-Path $TempExtractRoot "package.json") -PathType Leaf))) {
                $pkgRoot = $topEntries[0].FullName
            }
            Assert-SamAttPathNoReparsePointHierarchy -TargetPath $pkgRoot -FailureCode "PACKAGE_VERIFICATION_FAILED"
            $ctx.pkgRoot = $pkgRoot
            $checks.archiveStructureAndPathSafety = [ordered]@{
                ok        = $true
                status    = "PASS"
                fileCount = [int]$zipScan.FileCount
                detail    = "ZIP entries passed traversal, reserved name, and case-collision safety checks."
            }
        } catch {
            $checks.archiveStructureAndPathSafety = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }
    } else {
        $checks.archiveStructureAndPathSafety = [ordered]@{ ok = $false; status = "BLOCKED"; detail = "Skipped because artifactSha256 failed." }
    }

    # Checks 5-11 operate on extracted isolated temp package ($ctx.pkgRoot)
    if ($checks.archiveStructureAndPathSafety.ok) {
        $pkgRoot = $ctx.pkgRoot
        $expCommit = $ctx.expectedCommit

        # Check 6: Release Manifest (evaluated before/alongside classification)
        $relMan = $null
        try {
            $relManPath = Join-Path $pkgRoot "release-manifest.json"
            if (-not (Test-Path -LiteralPath $relManPath -PathType Leaf)) {
                throw "INVALID_RELEASE_MANIFEST: Missing release-manifest.json in package."
            }
            $relMan = Read-SamAttJsonFileNoBom -Path $relManPath
            $manCommit = ([string]$relMan.commitSha).Trim().ToLowerInvariant()
            if ($manCommit -ne $expCommit) {
                throw "COMMIT_MISMATCH: release-manifest.json commitSha '$manCommit' != '$expCommit'."
            }
            if ($null -eq $relMan.PSObject.Properties["autoUpdate"] -or ($relMan.autoUpdate -ne $false)) {
                throw "PREBUILT_AUTO_UPDATE_FORBIDDEN: release-manifest.json must declare autoUpdate=false."
            }
            $checks.releaseManifest = [ordered]@{
                ok            = $true
                status        = "PASS"
                version       = [string]$relMan.version
                commitSha     = $manCommit
                prebuilt      = [bool]($null -ne $relMan.PSObject.Properties["prebuilt"] -and $relMan.prebuilt -eq $true)
                selfContained = [bool]($null -ne $relMan.PSObject.Properties["selfContained"] -and $relMan.selfContained -eq $true)
                autoUpdate    = $false
                detail        = "release-manifest.json verified."
            }
        } catch {
            $checks.releaseManifest = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }

        # Check 7: Build Provenance (internal build-provenance.json + archive-bound sidecar if present)
        try {
            $provPath = Join-Path $pkgRoot "build-provenance.json"
            if (-not (Test-Path -LiteralPath $provPath -PathType Leaf)) {
                throw "PROVENANCE_REQUIRED: Missing build-provenance.json in package."
            }
            $provObj = Read-SamAttJsonFileNoBom -Path $provPath
            $provCommit = ""
            if ($null -ne $provObj.PSObject.Properties["commitSha"] -and (-not [string]::IsNullOrWhiteSpace([string]$provObj.commitSha))) {
                $provCommit = ([string]$provObj.commitSha).Trim().ToLowerInvariant()
            } elseif ($null -ne $provObj.PSObject.Properties["sourceCommitSha"] -and (-not [string]::IsNullOrWhiteSpace([string]$provObj.sourceCommitSha))) {
                $provCommit = ([string]$provObj.sourceCommitSha).Trim().ToLowerInvariant()
            }
            if ($provCommit -ne $expCommit) {
                throw "PROVENANCE_MISMATCH: build-provenance.json commit '$provCommit' != '$expCommit'."
            }
            $sidecarPath = "$SourceArchivePath.provenance.json"
            $sidecarChecked = $false
            if (Test-Path -LiteralPath $sidecarPath -PathType Leaf) {
                $sideObj = Read-SamAttJsonFileNoBom -Path $sidecarPath
                $sideZipSha = ""
                if ($null -ne $sideObj.PSObject.Properties["releasePackageSha256"]) {
                    $sideZipSha = ([string]$sideObj.releasePackageSha256).Trim().ToLowerInvariant()
                }
                if ($sideZipSha -ne $ctx.actualZipSha) {
                    throw "PROVENANCE_ARCHIVE_HASH_MISMATCH: Archive sidecar releasePackageSha256 '$sideZipSha' != '$($ctx.actualZipSha)'."
                }
                $sideCommit = ""
                if ($null -ne $sideObj.PSObject.Properties["commitSha"]) {
                    $sideCommit = ([string]$sideObj.commitSha).Trim().ToLowerInvariant()
                } elseif ($null -ne $sideObj.PSObject.Properties["sourceCommitSha"]) {
                    $sideCommit = ([string]$sideObj.sourceCommitSha).Trim().ToLowerInvariant()
                }
                if (-not [string]::IsNullOrWhiteSpace($sideCommit) -and $sideCommit -ne $expCommit) {
                    throw "PROVENANCE_MISMATCH: Archive sidecar commitSha '$sideCommit' != '$expCommit'."
                }
                $sidecarChecked = $true
            }
            $checks.buildProvenance = [ordered]@{
                ok             = $true
                status         = "PASS"
                commitSha      = $provCommit
                sidecarChecked = $sidecarChecked
                detail         = if ($sidecarChecked) { "Internal build-provenance.json and archive-bound .provenance.json sidecar verified." } else { "Internal build-provenance.json verified." }
            }
        } catch {
            $checks.buildProvenance = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }

        # Check 8: File-Integrity Manifest
        try {
            $intRes = Invoke-SamAttUpgradeVerifyFileIntegrity -PackageRoot $pkgRoot
            $verifiedFilesCount = 0
            if ($null -ne $intRes) {
                if ($null -ne $intRes.PSObject.Properties["VerifiedFileCount"]) {
                    $verifiedFilesCount = [int]$intRes.VerifiedFileCount
                } elseif ($null -ne $intRes.PSObject.Properties["FileCount"]) {
                    $verifiedFilesCount = [int]$intRes.FileCount
                }
            }
            if ($verifiedFilesCount -le 0) {
                throw "INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json verified 0 file entries (must be > 0)."
            }
            $checks.fileIntegrityManifest = [ordered]@{
                ok                = $true
                status            = "PASS"
                verifiedFileCount = $verifiedFilesCount
                detail            = ("file-integrity-manifest.json SHA-256 verification passed ({0} files verified)." -f $verifiedFilesCount)
            }
        } catch {
            $checks.fileIntegrityManifest = [ordered]@{ ok = $false; status = "FAIL"; verifiedFileCount = 0; detail = $_.Exception.Message }
        }

        # Check 9: dist/index.html + Referenced Assets
        try {
            $distRes = Invoke-SamAttUpgradeVerifyDistAssets -PackageRoot $pkgRoot
            $checks.distAssets = [ordered]@{
                ok            = $true
                status        = "PASS"
                checkedAssets = [int]$distRes.CheckedAssets
                detail        = "dist/index.html and all referenced local assets verified."
            }
        } catch {
            $checks.distAssets = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }

        # Check 5: Package Classification
        $isPrebuiltFlag = ($null -ne $relMan) -and ($null -ne $relMan.PSObject.Properties["prebuilt"]) -and ($relMan.prebuilt -eq $true)
        $isSelfContainedFlag = (($null -ne $relMan) -and ($null -ne $relMan.PSObject.Properties["selfContained"]) -and ($relMan.selfContained -eq $true)) -or (Test-Path -LiteralPath (Join-Path $pkgRoot "Runtime\Node"))
        try {
            if ($null -ne (Get-Command -Name "Resolve-SamAttPackageDeploymentMode" -CommandType Function -ErrorAction SilentlyContinue)) {
                $cls = Resolve-SamAttPackageDeploymentMode -RootDir $pkgRoot -ExpectedCommitSha $expCommit -FailureCode "PACKAGE_VERIFICATION_FAILED"
            } elseif ($isPrebuiltFlag) {
                $cls = [PSCustomObject]@{
                    Mode            = if ($isSelfContainedFlag) { "VERIFIED_SELF_CONTAINED" } else { "VERIFIED_PREBUILT" }
                    AssertMode      = if ($isSelfContainedFlag) { "SELF_CONTAINED" } else { "PREBUILT" }
                    IsPrebuilt      = $true
                    IsSelfContained = $isSelfContainedFlag
                    CommitSha       = $expCommit
                }
            } elseif ((Test-Path -LiteralPath (Join-Path $pkgRoot "vite.config.ts") -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $pkgRoot "index.html") -PathType Leaf)) {
                $cls = [PSCustomObject]@{
                    Mode            = "SOURCE_BUILD"
                    AssertMode      = "SOURCE"
                    IsPrebuilt      = $false
                    IsSelfContained = $false
                    CommitSha       = $expCommit
                }
            } else {
                throw "REQUIRED_SOURCE_FILE_MISSING: Package lacks vite.config.ts/index.html and release-manifest.json does not declare prebuilt=true."
            }
            $ctx.classification = $cls
            $checks.packageClassification = [ordered]@{
                ok              = $true
                status          = "PASS"
                mode            = [string]$cls.Mode
                isPrebuilt      = [bool]$cls.IsPrebuilt
                isSelfContained = [bool]$cls.IsSelfContained
                detail          = ("Classified as {0}." -f $cls.Mode)
            }
        } catch {
            $checks.packageClassification = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }

        # Check 10: Private Runtime & WinSW Manifests
        try {
            if ($isSelfContainedFlag) {
                $rtVerify = Invoke-SamAttUpgradeVerifyPrivateRuntime -PackageRoot $pkgRoot
                $checks.privateRuntimeAndWinSW = [ordered]@{
                    ok            = $true
                    status        = "PASS"
                    selfContained = $true
                    nodeExeSha256 = [string]$rtVerify.NodeExeSha256
                    winswSha256   = [string]$rtVerify.WinswSha256
                    detail        = "Private Runtime\Node\node.exe, Service\WinSW\SamAttV2Standalone.exe, and production node_modules verified."
                }
            } else {
                $nodeRes = Resolve-SamAttUpgradeNodeRuntime -ExplicitNodeExe $NodeExecutablePath -PackageRoot $pkgRoot
                if ([string]::IsNullOrWhiteSpace($nodeRes)) {
                    throw "PRIVATE_RUNTIME_MISSING: Non-self-contained package and no verified host Node.js executable found."
                }
                $checks.privateRuntimeAndWinSW = [ordered]@{
                    ok            = $true
                    status        = "PASS"
                    selfContained = $false
                    hostNodeExe   = $nodeRes
                    detail        = "Prebuilt/source package verified with resolved host Node.js runtime."
                }
            }
        } catch {
            $checks.privateRuntimeAndWinSW = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }

        # Check 11: Migration Inventory & Read-Only DB Compatibility Preflight
        try {
            $migDir = Join-Path $pkgRoot "database\migrations"
            if (-not (Test-Path -LiteralPath $migDir -PathType Container)) {
                throw "PREBUILT_MIGRATIONS_MISSING: Package missing database\migrations directory."
            }
            $sqlFiles = @(Get-ChildItem -LiteralPath $migDir -File | Where-Object { $_.Extension -ieq ".sql" } | Sort-Object Name)
            if ($sqlFiles.Count -eq 0) {
                throw "PREBUILT_MIGRATIONS_MISSING: Package database\migrations contains no .sql files."
            }
            $ctx.migrationFiles = @($sqlFiles | ForEach-Object { $_.Name })

            $nodeForPreflight = Resolve-SamAttUpgradeNodeRuntime -ExplicitNodeExe $NodeExecutablePath -PackageRoot $pkgRoot
            $ctx.nodeExeResolved = $nodeForPreflight
            $tsxLoaderPath = Join-Path $pkgRoot "node_modules\tsx\dist\loader.mjs"
            $cliMigrateRel = "backend/src/database/cli-migrate.ts"
            $cliPreflightRel = "backend/src/database/cli-preflight.ts"

            if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
                throw "CONFIG_ENV_MISSING: Protected environment file '$EnvFile' not found; cannot verify database schema compatibility."
            }
            if ($IsDryRun) {
                $envRawPre = [System.IO.File]::ReadAllText($EnvFile, [System.Text.Encoding]::UTF8)
                $mEngPre = [regex]::Match($envRawPre, '(?m)^\s*SAM_ATT_DB_ENGINE\s*=\s*(.+?)\s*$')
                $mSqlPre = [regex]::Match($envRawPre, '(?m)^\s*SAM_ATT_SQLITE_PATH\s*=\s*(.+?)\s*$')
                if ($mEngPre.Success -and ($mEngPre.Groups[1].Value.Trim().Trim('"').Trim("'") -ieq "sqlite_sandbox") -and $mSqlPre.Success) {
                    $sqPrePath = $mSqlPre.Groups[1].Value.Trim().Trim('"').Trim("'")
                    if ((-not [string]::IsNullOrWhiteSpace($sqPrePath)) -and (-not (Test-Path -LiteralPath $sqPrePath -PathType Leaf))) {
                        throw "DB_CONNECTIVITY_FAILED: Configured SQLite database file '$sqPrePath' does not exist (DryRun refuses to create a new database file)."
                    }
                }
            }
            if ([string]::IsNullOrWhiteSpace($nodeForPreflight) -or (-not (Test-Path -LiteralPath $tsxLoaderPath -PathType Leaf))) {
                throw "DB_PREFLIGHT_RUNTIME_MISSING: Missing Node.js runtime or tsx loader in verified package for read-only DB inspection."
            }
            $tsxLoaderUri = ConvertTo-SamAttUpgradeNodeFileUri -Path $tsxLoaderPath

            # Read-only check 1: cli-migrate.ts --check-only
            $checkOnlyProc = Invoke-SamAttNodeCliWithEnv -NodeExe $nodeForPreflight -Arguments @("--import", $tsxLoaderUri, $cliMigrateRel, "--check-only", ("--migrations-dir=" + $migDir)) -WorkingDirectory $pkgRoot -EnvFilePath $EnvFile
            if ($checkOnlyProc.ExitCode -eq 2) {
                throw ("MIGRATION_CHECKSUM_MISMATCH: Existing applied migration checksum mismatch detected during read-only inspection.")
            }
            $checkOnlyObj = ConvertFrom-SamAttUpgradeStrictJson -ProcessResult $checkOnlyProc -Context "cli-migrate --check-only"
            if ($checkOnlyProc.ExitCode -ne 0) {
                throw ("DB_MIGRATION_INSPECTION_FAILED: Read-only cli-migrate --check-only failed (ExitCode={0}): {1}" -f $checkOnlyProc.ExitCode, ($checkOnlyProc.StdErr.Trim()))
            }

            # Read-only check 2: cli-preflight.ts --json
            $preflightProc = Invoke-SamAttNodeCliWithEnv -NodeExe $nodeForPreflight -Arguments @("--import", $tsxLoaderUri, $cliPreflightRel, "--json") -WorkingDirectory $pkgRoot -EnvFilePath $EnvFile
            $preflightObj = ConvertFrom-SamAttUpgradeStrictJson -ProcessResult $preflightProc -Context "cli-preflight --json"
            $connFailed = ($null -ne $preflightObj.PSObject.Properties["databaseReachable"] -and $preflightObj.databaseReachable -eq $false)
            if ($connFailed) {
                throw "DB_CONNECTIVITY_FAILED: Database is unreachable during read-only preflight."
            }

            $appliedVers = @()
            if ($null -ne $checkOnlyObj.PSObject.Properties["appliedVersions"] -and $null -ne $checkOnlyObj.appliedVersions) {
                $appliedVers = @($checkOnlyObj.appliedVersions | ForEach-Object { [string]$_ })
            }
            $pendingList = @()
            if ($null -ne $checkOnlyObj.PSObject.Properties["pendingFiles"] -and $null -ne $checkOnlyObj.pendingFiles) {
                $pendingList = @($checkOnlyObj.pendingFiles | ForEach-Object { [string]$_ })
            }
            $mismatches = @()
            if ($null -ne $checkOnlyObj.PSObject.Properties["checksumMismatches"] -and $null -ne $checkOnlyObj.checksumMismatches) {
                $mismatches = @($checkOnlyObj.checksumMismatches)
            }
            if ($mismatches.Count -gt 0) {
                throw "MIGRATION_CHECKSUM_MISMATCH: $($mismatches.Count) applied migration checksum mismatch(es) detected."
            }

            $sortedVers = @($appliedVers | Sort-Object)
            $curSchemaVer = if ($sortedVers.Count -gt 0) { $sortedVers[$sortedVers.Count - 1] } else { "000" }
            $ctx.appliedVersions = $appliedVers
            $ctx.currentSchemaVersion = $curSchemaVer
            $ctx.pendingMigrations = $pendingList
            $ctx.checksumMismatches = $mismatches
            $ctx.checkOnlyResult = $checkOnlyObj
            $ctx.preflightResult = $preflightObj

            $has008InPkg = ($ctx.migrationFiles -contains "008_department_shift_submissions.sql")
            $is008Pending = ($pendingList -contains "008_department_shift_submissions.sql")
            $is008Applied = ($appliedVers -contains "008")
            if (-not $has008InPkg) {
                $ctx.migration008Status = "NOT_IN_PACKAGE"
            } elseif ($is008Applied -and (-not $is008Pending)) {
                $ctx.migration008Status = "ALREADY_APPLIED"
            } elseif ($is008Pending) {
                $ctx.migration008Status = if ($ApproveSchemaMigration) { "PENDING_APPROVED" } else { "PENDING_REQUIRES_APPROVAL" }
            } else {
                $ctx.migration008Status = "UNKNOWN"
            }

            # Evaluate backup risk acknowledgement status
            if ($pendingList.Count -eq 0) {
                $ctx.databaseBackupRiskStatus = "NOT_REQUIRED_NO_PENDING_MIGRATIONS"
            } elseif ($DatabaseBackupVerified) {
                $ctx.databaseBackupRiskStatus = "DATABASE_BACKUP_VERIFIED"
            } elseif ($AcknowledgeNoDatabaseBackup) {
                $ctx.databaseBackupRiskStatus = "EXPLICITLY_SKIPPED_ACKNOWLEDGED_BY_OPERATOR"
            } else {
                $ctx.databaseBackupRiskStatus = "BACKUP_OR_RISK_ACK_REQUIRED"
            }

            $unapprovedPendingList = New-Object System.Collections.Generic.List[string]
            foreach ($pf in $pendingList) {
                if ($ApprovedMigrations -notcontains $pf) {
                    [void]$unapprovedPendingList.Add([string]$pf)
                }
            }
            $unapprovedPending = [string[]]$unapprovedPendingList.ToArray()
            $approvalReady = ($pendingList.Count -eq 0) -or ($ApproveSchemaMigration -and $unapprovedPending.Count -eq 0 -and ($DatabaseBackupVerified -or $AcknowledgeNoDatabaseBackup))

            $migCheckOk = $true
            $migCheckStatus = "PASS_SCHEMA_UP_TO_DATE"
            $migCheckDetail = "Database schema ($curSchemaVer) is already up to date; no pending migrations."
            if ($pendingList.Count -gt 0) {
                if ($approvalReady) {
                    $migCheckOk = $true
                    $migCheckStatus = "PASS_PENDING_MIGRATION_APPROVED"
                    $migCheckDetail = ("Database schema ({0}) has explicitly approved pending migration(s): {1}. DryRun executed zero DDL." -f $curSchemaVer, ($pendingList -join ", "))
                } elseif ($IsDryRun) {
                    $migCheckOk = $false
                    if (-not $ApproveSchemaMigration) {
                        $migCheckStatus = "FAIL_MIGRATION_APPROVAL_REQUIRED"
                        $migCheckDetail = ("MIGRATION_APPROVAL_REQUIRED: Database schema ({0}) has pending migration(s) [{1}] without -ApproveSchemaMigration. DryRun executed zero DDL." -f $curSchemaVer, ($pendingList -join ", "))
                    } elseif ($unapprovedPending.Count -gt 0) {
                        $migCheckStatus = "FAIL_MIGRATION_APPROVAL_MISMATCH"
                        $migCheckDetail = ("MIGRATION_APPROVAL_MISMATCH: Pending migration(s) [{0}] not listed in -ApprovedMigrations. DryRun executed zero DDL." -f ($unapprovedPending -join ", "))
                    } else {
                        $migCheckStatus = "FAIL_DATABASE_BACKUP_ACK_REQUIRED"
                        $migCheckDetail = ("DATABASE_BACKUP_ACK_REQUIRED: Pending migration(s) [{0}] require -DatabaseBackupVerified or -AcknowledgeNoDatabaseBackup. DryRun executed zero DDL." -f ($pendingList -join ", "))
                    }
                } else {
                    $migCheckOk = $true
                    $migCheckStatus = "PASS_PENDING_MIGRATION_REQUIRES_APPROVAL"
                    $migCheckDetail = ("Database schema ({0}) has pending migration(s): {1}." -f $curSchemaVer, ($pendingList -join ", "))
                }
            }

            $checks.migrationInventoryAndPreflight = [ordered]@{
                ok                       = [bool]$migCheckOk
                status                   = $migCheckStatus
                migrationFilesCount      = [int]$ctx.migrationFiles.Count
                currentSchemaVersion     = [string]$curSchemaVer
                appliedVersions          = [string[]](ConvertTo-SamAttSafeStringArray -Items $appliedVers)
                pendingMigrations        = [string[]](ConvertTo-SamAttSafeStringArray -Items $pendingList)
                checksumMismatchesCount  = [int]$mismatches.Count
                migration008Status       = [string]$ctx.migration008Status
                databaseBackupRiskStatus = [string]$ctx.databaseBackupRiskStatus
                approvalReadyForLiveRun  = [bool]$approvalReady
                unapprovedPending        = [string[]]$unapprovedPending
                detail                   = $migCheckDetail
            }
        } catch {
            $checks.migrationInventoryAndPreflight = [ordered]@{ ok = $false; status = "FAIL"; detail = $_.Exception.Message }
        }
    } else {
        foreach ($blockedName in @("packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight")) {
            $checks[$blockedName] = [ordered]@{ ok = $false; status = "BLOCKED"; detail = "Skipped because archive extraction/safety check failed." }
        }
    }

    return $ctx
}

function Get-SamAttSingleFileFingerprint {
    param([string]$FilePath)
    if ([string]::IsNullOrWhiteSpace($FilePath) -or (-not (Test-Path -LiteralPath $FilePath -PathType Leaf))) {
        return "MISSING"
    }
    $fi = Get-Item -LiteralPath $FilePath -Force
    $sha = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
    return ("FILE:{0}:{1}" -f $fi.Length, $sha)
}

function Get-SamAttDirectorySummaryFingerprint {
    param([string]$DirPath)
    if ([string]::IsNullOrWhiteSpace($DirPath) -or (-not (Test-Path -LiteralPath $DirPath -PathType Container))) {
        return "MISSING"
    }
    $files = @(Get-ChildItem -LiteralPath $DirPath -Recurse -File -Force -ErrorAction SilentlyContinue)
    $count = $files.Count
    [Int64]$totalBytes = 0
    [Int64]$maxTicks = 0
    foreach ($f in $files) {
        $totalBytes += [Int64]$f.Length
        $t = [Int64]$f.LastWriteTimeUtc.Ticks
        if ($t -gt $maxTicks) { $maxTicks = $t }
    }
    return ("DIR:{0}:{1}:{2}" -f $count, $totalBytes, $maxTicks)
}

function Get-SamAttReadOnlyHostFingerprint {
    param(
        [string]$PolicyPath = ""
    )
    $fp = [ordered]@{}
    $fp["envFile"]             = Get-SamAttSingleFileFingerprint -FilePath $EnvFile
    $fp["certFile"]            = Get-SamAttSingleFileFingerprint -FilePath $CertFile
    $fp["keyFile"]             = Get-SamAttSingleFileFingerprint -FilePath $KeyFile
    $fp["appManifest"]         = Get-SamAttSingleFileFingerprint -FilePath (Join-Path $AppDir "release-manifest.json")
    $fp["appPackageJson"]      = Get-SamAttSingleFileFingerprint -FilePath (Join-Path $AppDir "package.json")
    $fp["appDirSummary"]       = Get-SamAttDirectorySummaryFingerprint -DirPath $AppDir
    $fp["approvedPolicy"]      = Get-SamAttSingleFileFingerprint -FilePath $PolicyPath
    $fp["bootstrapStamp"]      = Get-SamAttSingleFileFingerprint -FilePath (Join-Path $BootstrapDir ".bootstrap-stamp.json")
    $fp["bootstrapDirSummary"] = Get-SamAttDirectorySummaryFingerprint -DirPath $BootstrapDir
    $fp["logsDirSummary"]      = Get-SamAttDirectorySummaryFingerprint -DirPath $LogsRootDir
    $fp["lifecycleLock"]       = Get-SamAttSingleFileFingerprint -FilePath $LockFilePath

    if (Test-Path -LiteralPath $WorkerDir -PathType Container) {
        $wMap = Get-SamAttDirectoryFileHashMap -DirectoryPath $WorkerDir
        $wParts = New-Object System.Collections.Generic.List[string]
        foreach ($wk in $wMap.Keys) {
            [void]$wParts.Add(("{0}={1}" -f $wk, $wMap[$wk]))
        }
        $fp["workerHashMap"] = ("WORKER:" + ($wParts.ToArray() -join "|"))
    } else {
        $fp["workerHashMap"] = "MISSING"
    }

    # If Config\.env configures a local SQLite database file, fingerprint DB + WAL/SHM read-only
    if (Test-Path -LiteralPath $EnvFile -PathType Leaf) {
        try {
            $rawEnvTxt = [System.IO.File]::ReadAllText($EnvFile, [System.Text.Encoding]::UTF8)
            $mSql = [regex]::Match($rawEnvTxt, '(?m)^\s*SAM_ATT_SQLITE_PATH\s*=\s*(.+?)\s*$')
            if ($mSql.Success) {
                $sqRaw = $mSql.Groups[1].Value.Trim().Trim('"').Trim("'")
                if (-not [string]::IsNullOrWhiteSpace($sqRaw)) {
                    $fp["sqliteDb"]  = Get-SamAttSingleFileFingerprint -FilePath $sqRaw
                    $fp["sqliteWal"] = Get-SamAttSingleFileFingerprint -FilePath ($sqRaw + "-wal")
                    $fp["sqliteShm"] = Get-SamAttSingleFileFingerprint -FilePath ($sqRaw + "-shm")
                }
            }
        } catch {}
    }

    return $fp
}

function Compare-SamAttReadOnlyHostFingerprints {
    param(
        $Before,
        $After
    )
    if ($null -eq $Before -or $null -eq $After) {
        return [PSCustomObject]@{
            Verified  = $false
            Mutations = [string[]]@("FINGERPRINT_UNAVAILABLE")
        }
    }
    $mutations = New-Object System.Collections.Generic.List[string]
    foreach ($k in $Before.Keys) {
        if (-not $After.Contains($k)) {
            [void]$mutations.Add(("REMOVED_KEY:" + $k))
        } elseif ([string]$Before[$k] -ne [string]$After[$k]) {
            [void]$mutations.Add(("MUTATED:" + $k))
        }
    }
    foreach ($k2 in $After.Keys) {
        if (-not $Before.Contains($k2)) {
            [void]$mutations.Add(("ADDED_KEY:" + $k2))
        }
    }
    return [PSCustomObject]@{
        Verified  = ($mutations.Count -eq 0)
        Mutations = [string[]]$mutations.ToArray()
    }
}

try {
    [void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)
} catch {
    Exit-SamAttPreValidationFailure -FailureCode "COHOSTED_ISOLATION_VIOLATION" -Message $_.Exception.Message -LoadedBootstrapPath $loadedBootstrapPath
}

if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $policyCandidates = @(
        (Join-Path $DeploymentsDir "Policy\approved-releases.json"),
        (Join-Path $DeploymentsDir "approved-releases.json"),
        (Join-Path $AppDir "approved-releases.json")
    )
    foreach ($pc in $policyCandidates) {
        if (Test-Path -LiteralPath $pc -PathType Leaf) {
            $ApprovedReleasesPath = $pc
            break
        }
    }
}

# =============================================================================
# REAL READ-ONLY DRY-RUN MODE (ZERO MUTATIONS TO HOST, WORKER, BOOTSTRAP, DB, LOCK)
# =============================================================================
if ($isDryRunMode) {
    $dryTempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_dryrun_" + [Guid]::NewGuid().ToString("N").Substring(0, 10))
    $preDryFp = $null
    $verifyCtx = $null
    $dryCaughtError = ""
    $dryCaughtCode = ""
    try {
        $preDryFp = Get-SamAttReadOnlyHostFingerprint -PolicyPath $ApprovedReleasesPath
        $verifyCtx = Invoke-SamAttVerifyAllPreconditions -TempExtractRoot $dryTempRoot -IsDryRun
    } catch {
        $dryCaughtCode = "DRYRUN_UNEXPECTED_EXCEPTION"
        $dryCaughtError = ("DRYRUN_UNEXPECTED_EXCEPTION: {0}" -f $_.Exception.Message)
    } finally {
        if (-not [string]::IsNullOrWhiteSpace($dryTempRoot) -and (Test-Path -LiteralPath $dryTempRoot)) {
            Remove-Item -LiteralPath $dryTempRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    $roVerified = $false
    $roMutations = [string[]]@()
    if ($null -ne $preDryFp) {
        try {
            $postDryFp = Get-SamAttReadOnlyHostFingerprint -PolicyPath $ApprovedReleasesPath
            $roCmp = Compare-SamAttReadOnlyHostFingerprints -Before $preDryFp -After $postDryFp
            $roVerified = [bool]$roCmp.Verified
            $roMutations = [string[]]$roCmp.Mutations
        } catch {
            $roVerified = $false
            $roMutations = [string[]]@("READONLY_VERIFICATION_ERROR")
        }
    }

    if ($null -eq $verifyCtx) {
        $errChecks = New-SamAttEmptyPreconditionChecks -Status "FAIL" -Detail $dryCaughtError
        $errFailed = New-Object System.Collections.Generic.List[string]
        [void]$errFailed.Add("dryRunExecution")
        foreach ($ek in $errChecks.Keys) {
            [void]$errFailed.Add([string]$ek)
        }
        Write-SamAttDryRunResultAndExit `
            -Ok $false `
            -AllPreconditionsVerified $false `
            -ReadOnlyVerified $roVerified `
            -ReadOnlyMutations $roMutations `
            -FailedChecks ([string[]]$errFailed.ToArray()) `
            -Checks $errChecks `
            -ErrorCode $dryCaughtCode `
            -ErrorMessage $dryCaughtError `
            -LoadedBootstrapPath $loadedBootstrapPath
    }

    $failedList = New-Object System.Collections.Generic.List[string]
    foreach ($k in $verifyCtx.checks.Keys) {
        if (-not $verifyCtx.checks[$k].ok) {
            [void]$failedList.Add([string]$k)
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($dryCaughtError)) {
        [void]$failedList.Add("dryRunExecution")
    }
    $allChecksOk = ($failedList.Count -eq 0) -and [string]::IsNullOrWhiteSpace($dryCaughtError)
    $derivedErrCode = $dryCaughtCode
    $derivedErrMsg = $dryCaughtError
    if (-not $allChecksOk -and [string]::IsNullOrWhiteSpace($derivedErrMsg)) {
        $firstFailedKey = $failedList[0]
        $firstFailedDetail = [string]$verifyCtx.checks[$firstFailedKey].detail
        $derivedErrMsg = $firstFailedDetail
        if ($firstFailedDetail -match '^([A-Z0-9_]+):') {
            $derivedErrCode = $Matches[1]
        } else {
            $derivedErrCode = "DRYRUN_PRECONDITIONS_FAILED"
        }
    }

    Write-SamAttDryRunResultAndExit `
        -Ok ($allChecksOk -and $roVerified) `
        -AllPreconditionsVerified $allChecksOk `
        -ReadOnlyVerified $roVerified `
        -ReadOnlyMutations $roMutations `
        -FailedChecks ([string[]]$failedList.ToArray()) `
        -Checks $verifyCtx.checks `
        -ErrorCode $derivedErrCode `
        -ErrorMessage $derivedErrMsg `
        -LoadedBootstrapPath $loadedBootstrapPath `
        -ExpectedCommit ([string]$verifyCtx.expectedCommit) `
        -PackageMode $(if ($null -ne $verifyCtx.classification) { [string]$verifyCtx.classification.Mode } else { "UNVERIFIED" }) `
        -CurrentSchemaVersion ([string]$verifyCtx.currentSchemaVersion) `
        -PendingMigrations ([string[]](ConvertTo-SamAttSafeStringArray -Items $verifyCtx.pendingMigrations)) `
        -Migration008Status ([string]$verifyCtx.migration008Status) `
        -DatabaseBackupRiskStatus ([string]$verifyCtx.databaseBackupRiskStatus)
}

# =============================================================================
# LIVE EXECUTION MODE
# =============================================================================
if ([string]::IsNullOrWhiteSpace($LogFilePath)) {
    $stampNow = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
    $LogFilePath = Join-Path $LogsRootDir ("production_safe_upgrade_{0}_{1}.log" -f $stampNow, $PID)
}
if ([string]::IsNullOrWhiteSpace($trustedLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not locate trusted installed scripts\LifecycleLock.ps1 on host."
}

$preEnvSha  = Get-OptionalSha256 -FilePath $EnvFile
$preCertSha = Get-OptionalSha256 -FilePath $CertFile
$preKeySha  = Get-OptionalSha256 -FilePath $KeyFile

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "PRODUCTION_SAFE_UPGRADE"
$tempExtractRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_upg_verify_" + [Guid]::NewGuid().ToString("N").Substring(0, 10))
$workerSnapshot = $null
$bootstrapSnapshot = $null
$workerOrBootstrapMutated = $false
$updBackupDir = ""
$migrationExecutedFiles = @()
$migrationPostVerifyObj = $null
$migrationSkippedReason = ""
$scriptExitCode = 0

try {
    Write-SamAttDeployLog -Message "[Step 1-4/9] Verifying policy, release identity, SHA-256, ancestry, ZIP safety, provenance, integrity manifest, private runtime, and read-only DB schema..." -LogFilePath $LogFilePath -Level "STEP"
    $verifyCtx = Invoke-SamAttVerifyAllPreconditions -TempExtractRoot $tempExtractRoot

    # Checks 1-11 must ALL pass (check 12 is already enforced by our acquired atomic LifecycleLock!)
    $mandatoryCheckKeys = @(
        "approvedReleasePolicy",
        "releaseIdAndCommitSha",
        "artifactSha256",
        "archiveStructureAndPathSafety",
        "releaseManifest",
        "buildProvenance",
        "fileIntegrityManifest",
        "distAssets",
        "packageClassification",
        "privateRuntimeAndWinSW",
        "migrationInventoryAndPreflight"
    )
    foreach ($ck in $mandatoryCheckKeys) {
        if (-not $verifyCtx.checks[$ck].ok) {
            throw ("PRECONDITION_FAILED[{0}]: {1}" -f $ck, $verifyCtx.checks[$ck].detail)
        }
    }

    $TargetCommit = $verifyCtx.expectedCommit
    $actualZipSha = $verifyCtx.actualZipSha
    $pkgRoot = $verifyCtx.pkgRoot
    $pkgClassification = $verifyCtx.classification
    $nodeExeResolved = $verifyCtx.nodeExeResolved
    $pendingMigrations = @($verifyCtx.pendingMigrations)
    $migDir = Join-Path $pkgRoot "database\migrations"
    $tsxLoaderUri = ConvertTo-SamAttUpgradeNodeFileUri -Path (Join-Path $pkgRoot "node_modules\tsx\dist\loader.mjs")

    Write-SamAttDeployLog -Message ("[Step 1-4/9] Verified Mode={0}, Commit={1}, CurrentSchema={2}, PendingMigrations=[{3}], Migration008Status={4}" -f $pkgClassification.Mode, $TargetCommit, $verifyCtx.currentSchemaVersion, ($pendingMigrations -join ", "), $verifyCtx.migration008Status) -LogFilePath $LogFilePath -Level "INFO"

    # Step 5: Verify Approved Migration Execution Plan (NEVER silently skip or silently run pending migrations)
    Write-SamAttDeployLog -Message "[Step 5/9] Verifying approved database migration plan & backup risk acknowledgement..." -LogFilePath $LogFilePath -Level "STEP"
    if ($pendingMigrations.Count -gt 0) {
        if (-not $ApproveSchemaMigration) {
            throw ("MIGRATION_APPROVAL_REQUIRED: Pending database migration(s) detected ({0}). Re-run with -ApproveSchemaMigration -ApprovedMigrations '{0}' and explicit -DatabaseBackupVerified or -AcknowledgeNoDatabaseBackup." -f ($pendingMigrations -join ", "))
        }
        $unapproved = @()
        foreach ($pm in $pendingMigrations) {
            if ($ApprovedMigrations -notcontains $pm) {
                $unapproved += $pm
            }
        }
        if ($unapproved.Count -gt 0) {
            throw ("MIGRATION_APPROVAL_MISMATCH: Pending migration(s) [{0}] not included in -ApprovedMigrations [{1}]." -f ($unapproved -join ", "), ($ApprovedMigrations -join ", "))
        }
        if ((-not $DatabaseBackupVerified) -and (-not $AcknowledgeNoDatabaseBackup)) {
            throw ("DATABASE_BACKUP_ACK_REQUIRED: Pending migration(s) [{0}] require either -DatabaseBackupVerified (after verified mysqldump) or explicit operator risk approval -AcknowledgeNoDatabaseBackup." -f ($pendingMigrations -join ", "))
        }
        Write-SamAttDeployLog -Message ("[Step 5/9] Approved migration plan verified: Files=[{0}], BackupRiskStatus={1}" -f ($pendingMigrations -join ", "), $verifyCtx.databaseBackupRiskStatus) -LogFilePath $LogFilePath -Level "WARN"
    } else {
        $migrationSkippedReason = ("ALREADY_APPLIED_AT_SCHEMA_{0}" -f $verifyCtx.currentSchemaVersion)
        Write-SamAttDeployLog -Message "[Step 5/9] Database already at schema $($verifyCtx.currentSchemaVersion); no pending migrations to apply." -LogFilePath $LogFilePath -Level "INFO"
    }

    # Capture complete hash-verified snapshots of BOTH Worker AND Bootstrap BEFORE any mutation
    $updBackupStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmss")
    $updBackupDir = Join-Path $BackupRootDir ("updater_scripts_preupgrade_{0}_{1}" -f $updBackupStamp, $PID)
    New-Item -ItemType Directory -Path $updBackupDir -Force | Out-Null
    Write-SamAttDeployLog -Message "[Snapshot] Capturing hash-verified pre-upgrade snapshots of BOTH Worker and Bootstrap into '$updBackupDir'..." -LogFilePath $LogFilePath -Level "STEP"
    $workerSnapshot = New-SamAttDirectoryHashSnapshot `
        -Label "worker" `
        -SourceDirectory $WorkerDir `
        -BackupDirectory (Join-Path $updBackupDir "worker") `
        -ManifestPath (Join-Path $updBackupDir "worker-manifest.json") `
        -LogFilePath $LogFilePath
    $bootstrapSnapshot = New-SamAttDirectoryHashSnapshot `
        -Label "bootstrap" `
        -SourceDirectory $BootstrapDir `
        -BackupDirectory (Join-Path $updBackupDir "bootstrap") `
        -ManifestPath (Join-Path $updBackupDir "bootstrap-manifest.json") `
        -LogFilePath $LogFilePath
    Write-SamAttDeployLog -Message ("[Snapshot] Verified snapshots ready: WorkerFiles={0} (Existed={1}), BootstrapFiles={2} (Existed={3})" -f $workerSnapshot.FileCount, $workerSnapshot.Existed, $bootstrapSnapshot.FileCount, $bootstrapSnapshot.Existed) -LogFilePath $LogFilePath -Level "INFO"

    # Step 6: Execute Approved Migration 008 (ONLY when pending + explicitly approved, NEVER in DryRun)
    if ($pendingMigrations.Count -gt 0) {
        if ($AllowTestFaultInjection -and $FaultInjectStage -eq "BeforeMigration") {
            throw "FAULT_INJECTED_BEFORE_MIGRATION: Simulated failure prior to migration execution."
        }
        $approvedCsv = ($pendingMigrations -join ",")
        Write-SamAttDeployLog -Message "[Step 6/9] Executing approved migration(s) [$approvedCsv] via trusted backend/src/database/cli-migrate.ts (--no-seed)..." -LogFilePath $LogFilePath -Level "STEP"
        $migExecProc = Invoke-SamAttNodeCliWithEnv `
            -NodeExe $nodeExeResolved `
            -Arguments @("--import", $tsxLoaderUri, "backend/src/database/cli-migrate.ts", ("--approved-migrations=" + $approvedCsv), ("--migrations-dir=" + $migDir), "--no-seed", "--json") `
            -WorkingDirectory $pkgRoot `
            -EnvFilePath $EnvFile
        $migExecObj = ConvertFrom-SamAttUpgradeStrictJson -ProcessResult $migExecProc -Context "cli-migrate --json"
        if ($migExecProc.ExitCode -ne 0 -or (-not $migExecObj.ok)) {
            throw ("MIGRATION_EXECUTION_FAILED: Approved migration execution failed (ExitCode={0}): {1} {2}" -f $migExecProc.ExitCode, $migExecProc.StdOut.Trim(), $migExecProc.StdErr.Trim())
        }
        $migrationExecutedFiles = @($pendingMigrations)
        Write-SamAttDeployLog -Message "[Step 6/9] Approved migration(s) executed cleanly: [$approvedCsv]" -LogFilePath $LogFilePath -Level "INFO"
    } else {
        Write-SamAttDeployLog -Message "[Step 6/9] Skipping DDL execution (Migration 008 already applied)." -LogFilePath $LogFilePath -Level "INFO"
    }

    # Step 7: Strict Post-Migration Verification (tables, columns, indexes, version 008 + read-only preflight)
    Write-SamAttDeployLog -Message "[Step 7/9] Verifying expected tables, columns, indexes, migration version 008, and DB preflight..." -LogFilePath $LogFilePath -Level "STEP"
    $verifySchemaProc = Invoke-SamAttNodeCliWithEnv `
        -NodeExe $nodeExeResolved `
        -Arguments @("--import", $tsxLoaderUri, "backend/src/database/cli-migrate.ts", "--verify-schema", ("--migrations-dir=" + $migDir)) `
        -WorkingDirectory $pkgRoot `
        -EnvFilePath $EnvFile
    $migrationPostVerifyObj = ConvertFrom-SamAttUpgradeStrictJson -ProcessResult $verifySchemaProc -Context "cli-migrate --verify-schema"
    if ($verifySchemaProc.ExitCode -ne 0 -or (-not $migrationPostVerifyObj.ok)) {
        throw ("POST_MIGRATION_SCHEMA_VERIFY_FAILED: cli-migrate --verify-schema failed (ExitCode={0}): {1} {2}" -f $verifySchemaProc.ExitCode, $verifySchemaProc.StdOut.Trim(), $verifySchemaProc.StdErr.Trim())
    }
    $postAppliedVers = @($migrationPostVerifyObj.appliedVersions | ForEach-Object { [string]$_ })
    if (($verifyCtx.migrationFiles -contains "008_department_shift_submissions.sql") -and ($postAppliedVers -notcontains "008")) {
        throw "POST_MIGRATION_VERSION_008_MISSING: schema_migrations does not record version 008 after migration verification."
    }
    if ($null -ne $migrationPostVerifyObj.schemaVerification.PSObject.Properties["missingIndexes"] -and @($migrationPostVerifyObj.schemaVerification.missingIndexes).Count -gt 0) {
        throw ("POST_MIGRATION_INDEX_MISSING: Missing expected index(es): {0}" -f (@($migrationPostVerifyObj.schemaVerification.missingIndexes) -join ", "))
    }
    $postPreflightProc = Invoke-SamAttNodeCliWithEnv `
        -NodeExe $nodeExeResolved `
        -Arguments @("--import", $tsxLoaderUri, "backend/src/database/cli-preflight.ts", "--json") `
        -WorkingDirectory $pkgRoot `
        -EnvFilePath $EnvFile
    $postPreflightObj = ConvertFrom-SamAttUpgradeStrictJson -ProcessResult $postPreflightProc -Context "cli-preflight post --json"
    if ($postPreflightProc.ExitCode -ne 0 -or (-not $postPreflightObj.ok) -or (@($postPreflightObj.pendingMigrations).Count -gt 0)) {
        throw ("POST_MIGRATION_PREFLIGHT_FAILED: cli-preflight.ts failed after migration (ExitCode={0}): {1}" -f $postPreflightProc.ExitCode, $postPreflightProc.StdOut.Trim())
    }
    Write-SamAttDeployLog -Message ("[Step 7/9] Schema verification PASS: AppliedVersions=[{0}], VerifiedTables={1}, VerifiedIndexes={2}, Pending=0" -f ($postAppliedVers -join ","), @($migrationPostVerifyObj.schemaVerification.verifiedTables).Count, @($migrationPostVerifyObj.schemaVerification.verifiedIndexes).Count) -LogFilePath $LogFilePath -Level "INFO"

    # Step 8: Refresh Worker & Bootstrap helpers, Stage (Path B, strict guard intact), ActivateOnly
    Write-SamAttDeployLog -Message "[Step 8/9] Refreshing Worker & Bootstrap helpers and running Stage_Build_Sam_Att.ps1 (Path B) + Deploy_Sam_Att.ps1 -ActivateOnly..." -LogFilePath $LogFilePath -Level "STEP"
    $workerOrBootstrapMutated = $true

    if (Test-Path -LiteralPath $BootstrapDir -PathType Container) {
        Remove-Item -LiteralPath (Join-Path $BootstrapDir ".bootstrap-stamp.json") -Force -ErrorAction SilentlyContinue
    }
    $pkgWorkerDir = $WorkerDir
    $pkgWorkerScriptsDir = Join-Path $pkgWorkerDir "scripts"
    New-Item -ItemType Directory -Path $pkgWorkerDir, $pkgWorkerScriptsDir -Force | Out-Null
    foreach ($pair in @(
        @{ Src = (Join-Path $pkgRoot "scripts\UpdateWorker.ps1");                  Dst = (Join-Path $pkgWorkerDir "UpdateWorker.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\migration\Deploy_Sam_Att.ps1");      Dst = (Join-Path $pkgWorkerDir "Deploy_Sam_Att.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\migration\Rollback_Sam_Att.ps1");    Dst = (Join-Path $pkgWorkerDir "Rollback_Sam_Att.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\migration\Backup_Sam_Att.ps1");      Dst = (Join-Path $pkgWorkerDir "Backup_Sam_Att.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\migration\HealthCheck_Sam_Att.ps1"); Dst = (Join-Path $pkgWorkerDir "HealthCheck_Sam_Att.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\LifecycleLock.ps1");                 Dst = (Join-Path $pkgWorkerScriptsDir "LifecycleLock.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\BootstrapRuntime.ps1");              Dst = (Join-Path $pkgWorkerScriptsDir "BootstrapRuntime.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\ReleaseIdentity.ps1");               Dst = (Join-Path $pkgWorkerScriptsDir "ReleaseIdentity.ps1") },
        @{ Src = (Join-Path $pkgRoot "scripts\RootResolver.ps1");                  Dst = (Join-Path $pkgWorkerScriptsDir "RootResolver.ps1") }
    )) {
        if (Test-Path -LiteralPath $pair.Src -PathType Leaf) {
            Copy-Item -LiteralPath $pair.Src -Destination $pair.Dst -Force
        }
    }
    $workerVerifierDir = Join-Path $pkgWorkerDir "verifier"
    if ((Test-Path -LiteralPath (Join-Path $pkgRoot "backend\src\modules\deployment\cli-stage.ts") -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $pkgRoot "node_modules\tsx\dist\loader.mjs") -PathType Leaf)) {
        Invoke-SamAttRobocopyMirror -SourceDir $pkgRoot -DestDir $workerVerifierDir -Mirror -IncludeApprovedConfigTemplates -LogFilePath $LogFilePath -FailureCode "WORKER_VERIFIER_REFRESH_FAILED"
    }

    if ($AllowTestFaultInjection -and $FaultInjectStage -eq "AfterWorkerBootstrapRefresh") {
        throw "FAULT_INJECTED_AFTER_WORKER_BOOTSTRAP_REFRESH: Simulated failure after Worker/Bootstrap mutation to verify hash-checked rollback."
    }

    $stageScript = Join-Path $pkgRoot "scripts\Stage_Build_Sam_Att.ps1"
    $stageResultPath = Join-Path $LogsRootDir ("upgrade_stage_res_{0}_{1}.json" -f $updBackupStamp, $PID)
    $stageParams = @{
        SamAttRoot           = $SamAttRoot
        DeploymentsDir       = $DeploymentsDir
        ApprovedReleasesPath = $ApprovedReleasesPath
        ApprovedReleaseId    = $ApprovedReleaseId
        TargetCommit         = $TargetCommit
        SourceArchivePath    = $SourceArchivePath
        NodeExecutablePath   = $nodeExeResolved
        LogFilePath          = $LogFilePath
        ResultJsonPath       = $stageResultPath
    }
    if (-not [string]::IsNullOrWhiteSpace($AncestryProofPath)) {
        $stageParams["AncestryProofPath"] = $AncestryProofPath
    }
    & $stageScript @stageParams
    if ($LASTEXITCODE -ne 0 -or (-not (Test-Path -LiteralPath $stageResultPath -PathType Leaf))) {
        throw "UPGRADE_STAGING_FAILED: Stage_Build_Sam_Att.ps1 failed (ExitCode=$LASTEXITCODE)."
    }
    $stageMeta = Read-SamAttJsonFileNoBom -Path $stageResultPath
    if ($null -ne (Get-Command -Name "Assert-SamAttStagingResultContract" -CommandType Function -ErrorAction SilentlyContinue)) {
        [void](Assert-SamAttStagingResultContract `
            -StageResult $stageMeta `
            -ExpectedPackageMode ([string]$pkgClassification.Mode) `
            -ExpectedCommitSha $TargetCommit `
            -ExpectedArtifactSha256 $actualZipSha `
            -RequireExistingDirectories `
            -Context "Upgrade_Production_Safe" `
            -FailureCode "STAGING_RESULT_CONTRACT_INVALID")
    } else {
        if (-not [string]::IsNullOrWhiteSpace($loadedBootstrapPath)) {
            throw "UNSUPPORTED_BOOTSTRAP_RUNTIME: Loaded BootstrapRuntime.ps1 '$loadedBootstrapPath' lacks mandatory Assert-SamAttStagingResultContract."
        }
        if ($null -eq $stageMeta -or (-not ($stageMeta -is [PSCustomObject]) -and -not ($stageMeta -is [System.Collections.IDictionary]))) {
            throw "STAGING_RESULT_CONTRACT_INVALID: Upgrade_Production_Safe staging result must be a JSON object (STAGING_CONTRACT_MISSING_FIELD)."
        }
        $reqFields = @("ok", "stagedReleaseDir", "stagedAppDir", "approvedRelease", "commitSha", "artifactSha256", "version", "builtAsSystem", "packageMode", "prebuiltVerified", "selfContained", "metadataVerificationMode", "provenanceVerified", "scannerManifestVerified", "logFilePath")
        foreach ($rf in $reqFields) {
            if ($null -eq $stageMeta.PSObject.Properties[$rf]) {
                throw "STAGING_RESULT_CONTRACT_INVALID: Standalone fallback missing mandatory staging result field '$rf' (STAGING_CONTRACT_MISSING_FIELD)."
            }
        }
        foreach ($bf in @("ok", "builtAsSystem", "prebuiltVerified", "selfContained", "provenanceVerified", "scannerManifestVerified")) {
            $bv = $stageMeta.PSObject.Properties[$bf].Value
            if ($null -eq $bv -or (-not ($bv -is [bool]))) {
                throw "STAGING_RESULT_CONTRACT_INVALID: Standalone fallback field '$bf' must be a strict JSON boolean (STAGING_CONTRACT_INVALID_BOOL_TYPE)."
            }
        }
        if (-not [bool]$stageMeta.ok -or [bool]$stageMeta.builtAsSystem) {
            throw "STAGING_RESULT_CONTRACT_INVALID: Staging result must have ok=true and builtAsSystem=false (STAGING_CONTRACT_INTEGRITY_FAILED)."
        }
        foreach ($sf in @("stagedReleaseDir", "stagedAppDir", "approvedRelease", "commitSha", "artifactSha256", "version", "packageMode", "metadataVerificationMode", "logFilePath")) {
            $sv = $stageMeta.PSObject.Properties[$sf].Value
            if ($null -eq $sv -or (-not ($sv -is [string])) -or [string]::IsNullOrWhiteSpace([string]$sv)) {
                throw "STAGING_RESULT_CONTRACT_INVALID: Standalone fallback string field '$sf' must be non-empty (STAGING_CONTRACT_MISSING_FIELD)."
            }
        }
        $fbMode = ([string]$stageMeta.packageMode).Trim()
        if ($fbMode -cnotin @("SOURCE_BUILD", "VERIFIED_PREBUILT", "VERIFIED_SELF_CONTAINED") -or ($fbMode -cne [string]$pkgClassification.Mode)) {
            throw "STAGING_RESULT_CONTRACT_INVALID: Standalone fallback packageMode '$fbMode' invalid or mismatched expected '$($pkgClassification.Mode)'."
        }
        $fbMetaMode = ([string]$stageMeta.metadataVerificationMode).Trim()
        if ($fbMetaMode -cnotin @("MODERN_AUTHORITATIVE", "LEGACY_COMPATIBILITY_AUTHORIZED")) {
            throw "STAGING_RESULT_CONTRACT_INVALID: Standalone fallback unknown metadataVerificationMode '$fbMetaMode' (STAGING_CONTRACT_PROVENANCE_FAILED)."
        }
        $fbPrebuilt = [bool]$stageMeta.prebuiltVerified
        $fbSelf = [bool]$stageMeta.selfContained
        if (($fbMode -eq "SOURCE_BUILD" -and ($fbPrebuilt -or $fbSelf)) -or ($fbMode -eq "VERIFIED_PREBUILT" -and ((-not $fbPrebuilt) -or $fbSelf)) -or ($fbMode -eq "VERIFIED_SELF_CONTAINED" -and ((-not $fbPrebuilt) -or (-not $fbSelf)))) {
            throw "STAGING_RESULT_CONTRACT_INVALID: Contradictory packageMode='$fbMode', prebuiltVerified=$fbPrebuilt, selfContained=$fbSelf (STAGING_CONTRACT_CONTRADICTION)."
        }
        $fbCommit = ([string]$stageMeta.commitSha).Trim().ToLowerInvariant()
        $fbArtSha = ([string]$stageMeta.artifactSha256).Trim().ToLowerInvariant()
        if ($fbCommit -cne $TargetCommit -or $fbArtSha -cne $actualZipSha) {
            throw "STAGING_RESULT_CONTRACT_INVALID: Commit/artifact SHA mismatch (STAGING_CONTRACT_STALE_MISMATCH)."
        }
        $fbRelDir = [string]$stageMeta.stagedReleaseDir
        $fbAppDir = [string]$stageMeta.stagedAppDir
        if ((-not (Test-Path -LiteralPath $fbRelDir -PathType Container)) -or (-not (Test-Path -LiteralPath $fbAppDir -PathType Container))) {
            throw "STAGING_RESULT_CONTRACT_INVALID: stagedReleaseDir or stagedAppDir does not exist (STAGING_CONTRACT_STALE_MISMATCH)."
        }
        $fbCanonRel = [System.IO.Path]::GetFullPath($fbRelDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        $fbCanonApp = [System.IO.Path]::GetFullPath($fbAppDir)
        if (-not $fbCanonApp.StartsWith($fbCanonRel, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "STAGING_RESULT_CONTRACT_INVALID: stagedAppDir escapes stagedReleaseDir (STAGING_CONTRACT_INTEGRITY_FAILED)."
        }
    }

    if ($AllowTestFaultInjection -and $FaultInjectStage -eq "BeforeActivation") {
        throw "FAULT_INJECTED_BEFORE_ACTIVATION: Simulated failure after staging before activation."
    }

    $deployScript = Join-Path $pkgRoot "scripts\migration\Deploy_Sam_Att.ps1"
    $deployParams = @{
        ActivateOnly         = $true
        StagedReleaseDir     = [string]$stageMeta.stagedReleaseDir
        ApprovedReleaseId    = $ApprovedReleaseId
        ApprovedReleasesPath = $ApprovedReleasesPath
        SamAttRoot           = $SamAttRoot
        BackupRootDir        = $BackupRootDir
        DeploymentsDir       = $DeploymentsDir
        ServiceName          = $ServiceName
        TargetCommit         = $TargetCommit
        HostName             = $HostName
        HttpsPort            = $HttpsPort
        NodeExecutablePath   = $nodeExeResolved
        LockFilePath         = $LockFilePath
        ParentLockId         = $lockHandle.lockId
        LogFilePath          = $LogFilePath
    }
    if (-not [string]::IsNullOrWhiteSpace($AncestryProofPath)) {
        $deployParams["AncestryProofPath"] = $AncestryProofPath
    }
    & $deployScript @deployParams
    if ($LASTEXITCODE -ne 0) {
        throw "UPGRADE_ACTIVATION_FAILED: Deploy_Sam_Att.ps1 failed with exit code $LASTEXITCODE."
    }

    # Step 9: Protected files & final verification
    $postEnvSha  = Get-OptionalSha256 -FilePath $EnvFile
    $postCertSha = Get-OptionalSha256 -FilePath $CertFile
    $postKeySha  = Get-OptionalSha256 -FilePath $KeyFile
    if ($preEnvSha -ne $postEnvSha -or $preCertSha -ne $postCertSha -or $preKeySha -ne $postKeySha) {
        throw "PROTECTED_FILES_MUTATED: Config\.env or Certs\ fingerprint changed during upgrade."
    }

    $workerOrBootstrapMutated = $false
    Write-SamAttDeployLog -Message "[Step 9/9] Production upgrade completed and verified cleanly (Commit=$TargetCommit, Mode=$($pkgClassification.Mode))." -LogFilePath $LogFilePath -Level "SUCCESS"
    $finalObj = [ordered]@{
        ok                 = $true
        packageMode        = [string]$pkgClassification.Mode
        approvedReleaseId  = $ApprovedReleaseId
        commitSha          = $TargetCommit
        artifactSha256     = $actualZipSha
        stagedReleaseDir   = [string]$stageMeta.stagedReleaseDir
        updaterBackupDir   = $updBackupDir
        protectedUntouched = $true
        migrationSummary   = [ordered]@{
            initialSchemaVersion     = $verifyCtx.currentSchemaVersion
            executedMigrations       = $migrationExecutedFiles
            skippedReason            = $migrationSkippedReason
            databaseBackupRiskStatus = $verifyCtx.databaseBackupRiskStatus
            verifiedAppliedVersions  = $postAppliedVers
            verifiedTablesCount      = @($migrationPostVerifyObj.schemaVerification.verifiedTables).Count
            verifiedIndexesCount     = @($migrationPostVerifyObj.schemaVerification.verifiedIndexes).Count
        }
        snapshots          = [ordered]@{
            workerManifest    = $workerSnapshot.ManifestPath
            workerFileCount   = $workerSnapshot.FileCount
            bootstrapManifest = $bootstrapSnapshot.ManifestPath
            bootstrapFileCount = $bootstrapSnapshot.FileCount
        }
        recovery           = $null
        logFilePath        = $LogFilePath
    }
    if ($Json) {
        Write-Output ($finalObj | ConvertTo-Json -Depth 8)
    }
} catch {
    $primaryError = $_.Exception.Message
    $recoveryReport = [ordered]@{
        attempted         = $false
        ok                = $true
        allHashesVerified = $true
        worker            = $null
        bootstrap         = $null
        reportPath        = ""
    }
    if ($workerOrBootstrapMutated) {
        $recoveryReport.attempted = $true
        Write-SamAttDeployLog -Message ("Upgrade failed ({0}); restoring BOTH Worker and Bootstrap snapshots with SHA-256 verification..." -f $primaryError) -LogFilePath $LogFilePath -Level "WARN"
        if ($null -ne $workerSnapshot) {
            $recoveryReport.worker = Restore-SamAttDirectoryHashSnapshot -Snapshot $workerSnapshot -LogFilePath $LogFilePath
        } else {
            $recoveryReport.worker = [ordered]@{ label = "worker"; ok = $false; errors = @("Worker snapshot was not captured.") }
        }
        if ($null -ne $bootstrapSnapshot) {
            $recoveryReport.bootstrap = Restore-SamAttDirectoryHashSnapshot -Snapshot $bootstrapSnapshot -LogFilePath $LogFilePath
        } else {
            $recoveryReport.bootstrap = [ordered]@{ label = "bootstrap"; ok = $false; errors = @("Bootstrap snapshot was not captured.") }
        }
        $workerOk = ($null -ne $recoveryReport.worker -and $recoveryReport.worker.ok -eq $true)
        $bootOk = ($null -ne $recoveryReport.bootstrap -and $recoveryReport.bootstrap.ok -eq $true)
        $recoveryReport.ok = ($workerOk -and $bootOk)
        $recoveryReport.allHashesVerified = $recoveryReport.ok
        if (-not [string]::IsNullOrWhiteSpace($updBackupDir) -and (Test-Path -LiteralPath $updBackupDir -PathType Container)) {
            $recPath = Join-Path $updBackupDir "recovery-verification-report.json"
            $recoveryReport.reportPath = $recPath
            [System.IO.File]::WriteAllText($recPath, (($recoveryReport | ConvertTo-Json -Depth 8) + "`n"), $utf8NoBom)
        }
        if ($recoveryReport.ok) {
            Write-SamAttDeployLog -Message ("[RECOVERY VERIFIED] Both Worker ({0} files) and Bootstrap ({1} files) restored and SHA-256 verified." -f $recoveryReport.worker.verifiedFileCount, $recoveryReport.bootstrap.verifiedFileCount) -LogFilePath $LogFilePath -Level "WARN"
        } else {
            Write-SamAttDeployLog -Message ("[RECOVERY_VERIFICATION_FAILED] WorkerOk={0}, BootstrapOk={1}. Report: {2}" -f $workerOk, $bootOk, $recoveryReport.reportPath) -LogFilePath $LogFilePath -Level "ERROR"
        }
    }
    if ($Json) {
        $safePrimaryErr = Protect-SamAttUpgradeOutputText -Text $primaryError
        $errCode = "UPGRADE_FAILED"
        if ($safePrimaryErr -match '^([A-Z][A-Z0-9_]+)\s*:') {
            $errCode = $Matches[1]
        }
        $errOut = [ordered]@{
            ok          = $false
            errorCode   = $errCode
            error       = $safePrimaryErr
            recovery    = $recoveryReport
            logFilePath = $LogFilePath
        }
        Write-Output ($errOut | ConvertTo-Json -Depth 8)
        $scriptExitCode = 1
    } else {
        if ($recoveryReport.attempted -and (-not $recoveryReport.ok)) {
            throw ("{0} | RECOVERY_VERIFICATION_FAILED: Worker/Bootstrap recovery verification did not fully pass (Report={1})." -f $primaryError, $recoveryReport.reportPath)
        }
        throw
    }
} finally {
    # Strict LifecycleLock ownership rule: Release-AtomicLifecycleLock only deletes if $lockHandle.lockId matches
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
    }
    if (Test-Path -LiteralPath $tempExtractRoot) {
        Remove-Item -LiteralPath $tempExtractRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
    Restore-SamAttUpgradeJsonStdoutSuppress
}
if ($scriptExitCode -ne 0) {
    exit $scriptExitCode
}
exit 0
