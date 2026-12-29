<#
.SYNOPSIS
    Master CI Refactor V2.0 - Windows PowerShell 5.1 Parallel Group Executor & Collector.
.DESCRIPTION
    Executes an isolated CI V2.0 test group (or focused retest subset) on Windows against a single
    verified immutable candidate artifact (Build Once - Test Many), isolating sandboxes, ports,
    WinSW service names, SQLite paths, and temporary roots inside $env:TEMP.
    Never stops prematurely on single assertion failure when -CollectAllFailures is active; emits
    Standard Test Result Contract JSON records for consolidation and strict Final Quality Gate checks.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
    [Parameter(Mandatory = $true)][string]$TestGroup,
    [string]$SelfContainedZipPath = "",
    [string]$ExpectedCommitSha = "",
    [string]$ExpectedArtifactSha256 = "",
    [string]$RunnerTempDir = $env:TEMP,
    [string]$ResultOutputDir = "",
    [string]$DiagnosticOutputDir = "",
    [string]$FailedTestIds = "",
    [ValidateRange(1, 5)]
    [int]$Iterations = 1,
    [switch]$CollectAllFailures,
    [switch]$BuildFailedUpstream
)

$ErrorActionPreference = "Stop"

$resolvedWorkspace = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$bootstrapPath = Join-Path $resolvedWorkspace "scripts\BootstrapRuntime.ps1"
if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) {
    throw "CI_V2_MISSING_BOOTSTRAP: Missing scripts\BootstrapRuntime.ps1 under '$resolvedWorkspace'."
}
. $bootstrapPath

$results = New-Object System.Collections.Generic.List[object]
$resDir = if (-not [string]::IsNullOrWhiteSpace($ResultOutputDir)) {
    [System.IO.Path]::GetFullPath($ResultOutputDir)
} else {
    Join-Path $RunnerTempDir ("ci_v2_results_" + $TestGroup)
}
if (-not (Test-Path -LiteralPath $resDir -PathType Container)) {
    New-Item -ItemType Directory -Path $resDir -Force | Out-Null
}
$diagDir = if (-not [string]::IsNullOrWhiteSpace($DiagnosticOutputDir)) {
    [System.IO.Path]::GetFullPath($DiagnosticOutputDir)
} else {
    Join-Path $resDir "diagnostics"
}
if (-not (Test-Path -LiteralPath $diagDir -PathType Container)) {
    New-Item -ItemType Directory -Path $diagDir -Force | Out-Null
}

function Write-GroupResults {
    $outPath = Join-Path $resDir ($TestGroup + ".results.json")
    $json = (@($results.ToArray()) | ConvertTo-Json -Depth 8)
    if ($results.Count -eq 1 -and -not $json.TrimStart().StartsWith("[")) {
        $json = "[" + $json + "]"
    }
    [System.IO.File]::WriteAllText($outPath, ($json + "`n"), $utf8NoBom)
    return $outPath
}

function Add-GroupResult {
    param(
        [string]$TestId,
        [string]$TestName,
        [string]$Status,
        [int]$DurationMs,
        [string[]]$DependencyIds = @(),
        [string]$ErrorCode = "",
        [string]$ErrorMessage = "",
        [string]$ExpectedResult = "PASS",
        [string]$ActualResult = "PASS",
        [string]$DiagLog = "",
        [bool]$Mandatory = $true,
        [string]$SourceLoc = ""
    )
    $rec = [PSCustomObject]@{
        testId              = $TestId
        testName            = $TestName
        testGroup           = $TestGroup
        status              = $Status
        mandatory           = $Mandatory
        durationMs          = $DurationMs
        commitSha           = $ExpectedCommitSha
        artifactSha256      = $ExpectedArtifactSha256
        dependencyIds       = @($DependencyIds)
        errorCode           = if ([string]::IsNullOrWhiteSpace($ErrorCode)) { $null } else { $ErrorCode }
        errorMessage        = if ([string]::IsNullOrWhiteSpace($ErrorMessage)) { $null } else { $ErrorMessage }
        expectedResult      = $ExpectedResult
        actualResult        = $ActualResult
        diagnosticLogPath   = if ([string]::IsNullOrWhiteSpace($DiagLog)) { $null } else { $DiagLog }
        sourceLocation      = if ([string]::IsNullOrWhiteSpace($SourceLoc)) { $null } else { $SourceLoc }
        reproductionCommand = ("powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test_Parallel_CollectAll_CI.ps1 -WorkspaceRoot . -TestGroup {0} -CollectAllFailures" -f $TestGroup)
    }
    [void]$results.Add($rec)
}

function Invoke-CollectedCheck {
    param(
        [string]$TestId,
        [string]$TestName,
        [string[]]$DependencyIds = @(),
        [string]$ExpectedResult = "PASS",
        [string]$SourceLoc = "",
        [bool]$Mandatory = $true,
        [scriptblock]$Action
    )
    foreach ($dep in @($DependencyIds)) {
        if ([string]::IsNullOrWhiteSpace($dep)) { continue }
        $hit = @($results | Where-Object { $_.testId -eq $dep } | Select-Object -Last 1)
        if ($hit.Count -gt 0 -and ($hit[0].status -eq "FAIL" -or $hit[0].status -eq "BLOCKED")) {
            Add-GroupResult -TestId $TestId -TestName $TestName -Status "BLOCKED" -DurationMs 0 -DependencyIds $DependencyIds -ErrorCode "PREREQUISITE_FAILED" -ErrorMessage ("Prerequisite '{0}' ended with {1}." -f $dep, $hit[0].status) -ExpectedResult $ExpectedResult -ActualResult ("BLOCKED by " + $dep) -Mandatory $Mandatory -SourceLoc $SourceLoc
            return
        }
    }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        & $Action
        $sw.Stop()
        Add-GroupResult -TestId $TestId -TestName $TestName -Status "PASS" -DurationMs ([int]$sw.ElapsedMilliseconds) -DependencyIds $DependencyIds -ExpectedResult $ExpectedResult -ActualResult $ExpectedResult -Mandatory $Mandatory -SourceLoc $SourceLoc
    } catch {
        $sw.Stop()
        $msg = $_.Exception.Message
        $code = "GROUP_CHECK_FAILED"
        if ($msg -match '^([A-Z0-9_]{3,}):') { $code = $Matches[1] }
        $logPath = Join-Path $diagDir ($TestId + ".log")
        [System.IO.File]::WriteAllText($logPath, ($msg + "`n" + $_.ScriptStackTrace + "`n"), $utf8NoBom)
        Add-GroupResult -TestId $TestId -TestName $TestName -Status "FAIL" -DurationMs ([int]$sw.ElapsedMilliseconds) -DependencyIds $DependencyIds -ErrorCode $code -ErrorMessage $msg -ExpectedResult $ExpectedResult -ActualResult $msg -DiagLog $logPath -Mandatory $Mandatory -SourceLoc $SourceLoc
        if (-not $CollectAllFailures) {
            [void](Write-GroupResults)
            throw
        }
    }
}

function Test-UpstreamCandidateBlocked {
    if ($BuildFailedUpstream) { return $true }
    if ($ExpectedArtifactSha256 -eq "MISSING" -or $ExpectedArtifactSha256 -eq "UPSTREAM_BUILD_FAILED") { return $true }
    return $false
}

function Assert-CandidateArtifactIdentity {
    if ([string]::IsNullOrWhiteSpace($SelfContainedZipPath) -or (-not (Test-Path -LiteralPath $SelfContainedZipPath -PathType Leaf))) {
        throw "ARTIFACT_MISSING: Self-contained candidate artifact not found at '$SelfContainedZipPath'."
    }
    if (-not [string]::IsNullOrWhiteSpace($ExpectedArtifactSha256)) {
        $actualSha = (Get-FileHash -LiteralPath $SelfContainedZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualSha -ne $ExpectedArtifactSha256.Trim().ToLowerInvariant()) {
            throw "ARTIFACT_IDENTITY_MISMATCH: Expected artifact SHA-256 '$ExpectedArtifactSha256', got '$actualSha'."
        }
    }
}

switch ($TestGroup) {
    "powershell-compatibility" {
        Invoke-CollectedCheck -TestId "PS51-01" -TestName "Workflow & Scripts PS 5.1 AST + Parameter Contracts" -SourceLoc "scripts/Test_Workflow_PowerShell_Ast.ps1" -Action {
            & (Join-Path $resolvedWorkspace "scripts\Test_Workflow_PowerShell_Ast.ps1") -RepoRoot $resolvedWorkspace
            if ($LASTEXITCODE -ne 0) { throw "WORKFLOW_POWERSHELL_AST_GATE_FAILED: exit $LASTEXITCODE" }
            $contractRes = Test-SamAttPowerShellParameterContracts -RepoRoot $resolvedWorkspace
            if (-not $contractRes.Ok) { throw "POWERSHELL_PARAMETER_CONTRACTS_FAILED: Ok=false" }
        }
        Invoke-CollectedCheck -TestId "PS51-02" -TestName "TLS Fixture & PS 5.1 Runtime Precheck" -SourceLoc "scripts/Test_Staging_Contract_And_Live_CI.ps1" -Action {
            $nodeExe = (Get-Command node).Source
            $subsetResultDir = Join-Path $resDir "subset_cases"
            & (Join-Path $resolvedWorkspace "scripts\Test_Staging_Contract_And_Live_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -NodeExecutablePath $nodeExe -Iterations $Iterations -RunTlsFixtureRegression -CollectAllFailures:$CollectAllFailures -DiagnosticOutputDir $diagDir -ResultOutputDir $subsetResultDir -TestIdPrefix "PS51-"
            if ($LASTEXITCODE -ne 0) { throw "TLS_FIXTURE_REGRESSION_FAILED: exit $LASTEXITCODE" }
        }
    }
    "scanner-integrity" {
        Invoke-CollectedCheck -TestId "SCN-01" -TestName "ScannerSyncCli Preserved & Authoritative ScannerTimeCli Manifest Parity" -SourceLoc "scripts/Build_And_Verify_ScannerTimeCli_CI.ps1" -Action {
            & (Join-Path $resolvedWorkspace "scripts\Build_And_Verify_ScannerTimeCli_CI.ps1") -WorkspaceRoot $resolvedWorkspace -CommitSha $ExpectedCommitSha -PreflightOnly
            if ($LASTEXITCODE -ne 0) { throw "SCANNER_MANIFEST_MISMATCH: Preflight failed with exit $LASTEXITCODE" }
        }
    }
    "dryrun-contracts" {
        Invoke-CollectedCheck -TestId "DRY-01" -TestName "Staging JSON Contract & DryRun Matrix" -SourceLoc "scripts/Test_Staging_Contract_And_Live_CI.ps1" -Action {
            $subsetResultDir = Join-Path $resDir "subset_cases"
            & (Join-Path $resolvedWorkspace "scripts\Test_Staging_Contract_And_Live_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -Iterations $Iterations -CollectAllFailures:$CollectAllFailures -DiagnosticOutputDir $diagDir -ResultOutputDir $subsetResultDir -TestIdPrefix "DRY-"
            if ($LASTEXITCODE -ne 0) { throw "DRYRUN_CONTRACT_FAILED: exit $LASTEXITCODE" }
        }
    }
    { $_ -in @("package-integrity", "path-b-staging", "service-isolation", "negative-acceptance", "winsw-lifecycle") } {
        $canonIdMap = @{
            "package-integrity"   = "PKG-01"
            "path-b-staging"      = "STG-01"
            "service-isolation"   = "ISO-01"
            "negative-acceptance" = "NEG-01"
            "winsw-lifecycle"     = "WIN-01"
        }
        $canonId = $canonIdMap[$TestGroup]
        $artCheckId = "ART-VERIFY-" + $canonId
        if (Test-UpstreamCandidateBlocked) {
            Add-GroupResult -TestId $artCheckId -TestName ("Candidate Artifact Verification (" + $TestGroup + ")") -Status "BLOCKED" -DurationMs 0 -DependencyIds @("BUILD-02") -ErrorCode "PREREQUISITE_FAILED" -ErrorMessage "Blocked because upstream build-once candidate failed or was not produced." -ExpectedResult "Verified self-contained candidate archive" -ActualResult "BLOCKED by BUILD-02 (upstream candidate unavailable)" -SourceLoc "scripts/Test_Parallel_CollectAll_CI.ps1"
            Add-GroupResult -TestId $canonId -TestName ("Isolated Windows Live Subset (" + $TestGroup + ")") -Status "BLOCKED" -DurationMs 0 -DependencyIds @($artCheckId) -ErrorCode "PREREQUISITE_FAILED" -ErrorMessage "Blocked because upstream candidate artifact is unavailable." -ExpectedResult "PASS" -ActualResult ("BLOCKED by " + $artCheckId) -SourceLoc "scripts/Test_Staging_Contract_And_Live_CI.ps1"
        } else {
            Invoke-CollectedCheck -TestId $artCheckId -TestName ("Candidate Artifact Verification (" + $TestGroup + ")") -SourceLoc "scripts/Test_Parallel_CollectAll_CI.ps1" -Action {
                Assert-CandidateArtifactIdentity
            }
            Invoke-CollectedCheck -TestId $canonId -TestName ("Isolated Windows Live Subset (" + $TestGroup + ")") -DependencyIds @($artCheckId) -SourceLoc "scripts/Test_Staging_Contract_And_Live_CI.ps1" -Action {
                $subsetResultDir = Join-Path $resDir "subset_cases"
                & (Join-Path $resolvedWorkspace "scripts\Test_Staging_Contract_And_Live_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -SelfContainedZipPath $SelfContainedZipPath -Iterations $Iterations -RunLiveLifecycleSubset -CollectAllFailures:$CollectAllFailures -DiagnosticOutputDir $diagDir -ResultOutputDir $subsetResultDir -TestIdPrefix ($canonId + "-")
                if ($LASTEXITCODE -ne 0) { throw "LIVE_SUBSET_FAILED: exit $LASTEXITCODE" }
            }
        }
    }
    "sqlite-migrations" {
        if (Test-UpstreamCandidateBlocked) {
            Add-GroupResult -TestId "ART-VERIFY-SQL" -TestName "Candidate Artifact Identity Check for SQLite Live13" -Status "BLOCKED" -DurationMs 0 -DependencyIds @("BUILD-02") -ErrorCode "PREREQUISITE_FAILED" -ErrorMessage "Blocked because upstream build-once candidate failed or was not produced." -ExpectedResult "Verified self-contained candidate archive" -ActualResult "BLOCKED by BUILD-02 (upstream candidate unavailable)" -SourceLoc "scripts/Test_Parallel_CollectAll_CI.ps1"
            Add-GroupResult -TestId "SQL-01" -TestName "LIVE-13 Isolated SQLite Schema 007->008 Migration & Rollback" -Status "BLOCKED" -DurationMs 0 -DependencyIds @("ART-VERIFY-SQL") -ErrorCode "PREREQUISITE_FAILED" -ErrorMessage "Blocked because upstream candidate artifact is unavailable." -ExpectedResult "PASS" -ActualResult "BLOCKED by ART-VERIFY-SQL" -SourceLoc "scripts/Test_Live_Lifecycle_CI.ps1"
        } else {
            Invoke-CollectedCheck -TestId "ART-VERIFY-SQL" -TestName "Candidate Artifact Identity Check for SQLite Live13" -SourceLoc "scripts/Test_Parallel_CollectAll_CI.ps1" -Action {
                Assert-CandidateArtifactIdentity
            }
            Invoke-CollectedCheck -TestId "SQL-01" -TestName "LIVE-13 Isolated SQLite Schema 007->008 Migration & Rollback" -DependencyIds @("ART-VERIFY-SQL") -SourceLoc "scripts/Test_Live_Lifecycle_CI.ps1" -Action {
                & (Join-Path $resolvedWorkspace "scripts\Test_Live_Lifecycle_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -SelfContainedZipPath $SelfContainedZipPath -TestScope Live13MigrationOnly -TestHttpsPort 14131 -TestServiceName "SamAttV2CiLiveSql" -TestLegacyServiceName "SamAttV2CiLegSql"
                if ($LASTEXITCODE -ne 0) { throw "SQLITE_LIVE13_FAILED: exit $LASTEXITCODE" }
            }
        }
    }
    "mariadb-migrations" {
        $hasMariaDb = (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_MARIADB_TEST_URL)) -or ($null -ne (Get-Command mysql -ErrorAction SilentlyContinue)) -or ($null -ne (Get-Command mariadb -ErrorAction SilentlyContinue))
        if (-not $hasMariaDb) {
            Add-GroupResult -TestId "MDB-01" -TestName "Real MariaDB 007->008 Migration Verification" -Status "NOT_VERIFIED" -DurationMs 0 -ErrorCode "MARIADB_INSTANCE_UNAVAILABLE" -ErrorMessage "No isolated MariaDB service or SAM_ATT_MARIADB_TEST_URL available on this runner." -ExpectedResult "MariaDB schema 007->008 upgrade PASS" -ActualResult "NOT_VERIFIED (MariaDB unavailable)" -SourceLoc "database/migrations"
        } else {
            Invoke-CollectedCheck -TestId "MDB-01" -TestName "Real MariaDB 007->008 Migration Verification" -SourceLoc "backend/src/database/cli-migrate.ts" -Action {
                node --import tsx backend/src/database/cli-migrate.ts --verify-schema --json
                if ($LASTEXITCODE -ne 0) { throw "MARIADB_MIGRATION_VERIFICATION_FAILED: exit $LASTEXITCODE" }
            }
        }
    }
    { $_ -in @("backup-restore", "rollback-recovery", "concurrency-locking", "legacy-updater-compat") } {
        $upgIdMap = @{
            "backup-restore"        = "BKP-01"
            "rollback-recovery"     = "RBK-01"
            "concurrency-locking"   = "LCK-01"
            "legacy-updater-compat" = "LEG-01"
        }
        $canonUpgId = $upgIdMap[$TestGroup]
        Invoke-CollectedCheck -TestId $canonUpgId -TestName ("Windows Upgrade & Recovery Matrix (" + $TestGroup + ")") -SourceLoc "scripts/Test_Windows_Upgrade_CI.ps1" -Action {
            $nodeExe = (Get-Command node).Source
            & (Join-Path $resolvedWorkspace "scripts\Test_Windows_Upgrade_CI.ps1") -WorkspaceRoot $resolvedWorkspace -NodeExecutablePath $nodeExe -ExpectedNodeVersion "v26.13.1"
            if ($LASTEXITCODE -ne 0) { throw "WINDOWS_UPGRADE_HARNESS_FAILED: exit $LASTEXITCODE" }
        }
    }
    default {
        throw "UNKNOWN_TEST_GROUP: Unsupported TestGroup '$TestGroup'."
    }
}

$writtenPath = Write-GroupResults
Write-Host ("[CI-V2] Wrote group results for '{0}' to {1}" -f $TestGroup, $writtenPath) -ForegroundColor Cyan

$nonPassing = @($results | Where-Object { $_.status -ne "PASS" -and $_.mandatory -eq $true })
if ($nonPassing.Count -gt 0 -and -not $CollectAllFailures) {
    $codes = ($nonPassing | ForEach-Object { "{0}={1}" -f $_.testId, $_.status }) -join ", "
    throw "CI_V2_GROUP_FAILED ($TestGroup): Mandatory checks failed/blocked: $codes"
}
if ($nonPassing.Count -gt 0) {
    Write-Host ("[CI-V2] Group '{0}' recorded {1} non-passing mandatory check(s) in collected output." -f $TestGroup, $nonPassing.Count) -ForegroundColor Yellow
    exit 1
}
exit 0
