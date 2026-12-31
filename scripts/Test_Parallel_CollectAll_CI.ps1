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
    [ValidateSet("", "app-deploy", "database", "full")]
    [string]$CiScope = "",
    [ValidateRange(1, 5)]
    [int]$Iterations = 1,
    [switch]$CollectAllFailures,
    [switch]$BuildFailedUpstream
)

$ErrorActionPreference = "Stop"

$effectiveCiScope = if (-not [string]::IsNullOrWhiteSpace($CiScope)) {
    $CiScope.Trim().ToLowerInvariant()
} elseif (-not [string]::IsNullOrWhiteSpace([string]$env:SAM_ATT_CI_SCOPE)) {
    ([string]$env:SAM_ATT_CI_SCOPE).Trim().ToLowerInvariant()
} else {
    "app-deploy"
}
if ($effectiveCiScope -notin @("app-deploy", "database", "full")) {
    throw "INVALID_CI_SCOPE: Unsupported CI scope '$effectiveCiScope'."
}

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

function Resolve-DefaultGroupTestId {
    param([string]$GroupName)
    $map = @{
        "powershell-compatibility" = "PS51-01"
        "scanner-integrity"        = "SCN-01"
        "dryrun-contracts"         = "DRY-01"
        "package-integrity"        = "PKG-01"
        "path-b-staging"           = "STG-01"
        "service-isolation"        = "ISO-01"
        "negative-acceptance"      = "NEG-01"
        "winsw-lifecycle"          = "WIN-01"
        "sqlite-migrations"        = "SQL-01"
        "mariadb-migrations"       = "MDB-01"
        "backup-restore"           = "BKP-01"
        "rollback-recovery"        = "RBK-01"
        "concurrency-locking"      = "LCK-01"
        "legacy-updater-compat"    = "LEG-01"
    }
    if ($map.ContainsKey($GroupName)) { return $map[$GroupName] }
    return ("UNHANDLED-" + $GroupName.ToUpperInvariant())
}

$groupUnhandledErr = $null
try {
    switch ($TestGroup) {
        "powershell-compatibility" {
            Invoke-CollectedCheck -TestId "PS51-01" -TestName "Workflow & Scripts PS 5.1 AST + Parameter Contracts" -SourceLoc "scripts/Test_Workflow_PowerShell_Ast.ps1" -Action {
                $global:LASTEXITCODE = 0
                & (Join-Path $resolvedWorkspace "scripts\Test_Workflow_PowerShell_Ast.ps1") -RepoRoot $resolvedWorkspace -RunSelfTests
                if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
                    throw "WORKFLOW_POWERSHELL_AST_GATE_FAILED: exit $LASTEXITCODE"
                }
                $global:LASTEXITCODE = 0
                $contractRes = Test-SamAttPowerShellParameterContracts -RepoRoot $resolvedWorkspace
                if (-not $contractRes.Ok) { throw "POWERSHELL_PARAMETER_CONTRACTS_FAILED: Ok=false" }
            }
            Invoke-CollectedCheck -TestId "PS51-02" -TestName "TLS Fixture & PS 5.1 Runtime Precheck" -SourceLoc "scripts/Test_Staging_Contract_And_Live_CI.ps1" -Action {
                $nodeExe = (Get-Command node).Source
                $subsetResultDir = Join-Path $resDir "subset_cases"
                $global:LASTEXITCODE = 0
                & (Join-Path $resolvedWorkspace "scripts\Test_Staging_Contract_And_Live_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -NodeExecutablePath $nodeExe -ExpectedCommitSha $ExpectedCommitSha -ExpectedArtifactSha256 $ExpectedArtifactSha256 -Iterations $Iterations -RunTlsFixtureRegression -CollectAllFailures:$CollectAllFailures -DiagnosticOutputDir $diagDir -ResultOutputDir $subsetResultDir -TestIdPrefix "PS51-"
                if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
                    throw "TLS_FIXTURE_REGRESSION_FAILED: exit $LASTEXITCODE"
                }
            }
        }
        "scanner-integrity" {
            if (Test-UpstreamCandidateBlocked) {
                Add-GroupResult -TestId "SCN-01" -TestName "ScannerSyncCli Preserved & Authoritative ScannerTimeCli Manifest Parity" -Status "BLOCKED" -DurationMs 0 -DependencyIds @("BUILD-02") -ErrorCode "PREREQUISITE_FAILED" -ErrorMessage "Blocked because upstream build-once candidate failed or was not produced." -ExpectedResult "Verified authoritative ScannerTimeCli & preserved ScannerSyncCli in candidate package" -ActualResult "BLOCKED by BUILD-02 (upstream candidate unavailable)" -SourceLoc "scripts/Build_And_Verify_ScannerTimeCli_CI.ps1"
            } else {
                Invoke-CollectedCheck -TestId "SCN-01" -TestName "ScannerSyncCli Preserved & Authoritative ScannerTimeCli Manifest Parity" -DependencyIds @("BUILD-02") -SourceLoc "scripts/Build_And_Verify_ScannerTimeCli_CI.ps1" -Action {
                    Assert-CandidateArtifactIdentity
                    $expectedSyncHash = "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2"
                    $wsSyncCli = Join-Path $resolvedWorkspace "ScannerReader\ScannerSyncCli.exe"
                    if (-not (Test-Path -LiteralPath $wsSyncCli -PathType Leaf)) {
                        throw "SCANNER_SYNC_CLI_MISSING: Missing workspace ScannerReader\ScannerSyncCli.exe"
                    }
                    $wsSyncHash = (Get-FileHash -LiteralPath $wsSyncCli -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($wsSyncHash -ne $expectedSyncHash) {
                        throw "SCANNER_SYNC_CLI_MODIFIED: Workspace ScannerSyncCli.exe SHA-256 mismatch ($wsSyncHash != $expectedSyncHash)"
                    }

                    Add-Type -AssemblyName System.IO.Compression.FileSystem
                    $scnTmp = Join-Path $RunnerTempDir ("ci_v2_scn_verify_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
                    New-Item -ItemType Directory -Path $scnTmp -Force | Out-Null
                    try {
                        $zipArch = [System.IO.Compression.ZipFile]::OpenRead($SelfContainedZipPath)
                        try {
                            foreach ($entry in $zipArch.Entries) {
                                if ([string]::IsNullOrEmpty($entry.Name)) { continue }
                                $relUnix = $entry.FullName.Replace('\', '/')
                                if ($relUnix.StartsWith("ScannerReader/", [System.StringComparison]::OrdinalIgnoreCase) -or $relUnix -eq "build-provenance.json" -or $relUnix -eq "release-manifest.json") {
                                    $dstPath = Join-Path $scnTmp ($relUnix.Replace('/', '\'))
                                    $dstParent = Split-Path -Parent $dstPath
                                    if (-not (Test-Path -LiteralPath $dstParent -PathType Container)) {
                                        New-Item -ItemType Directory -Path $dstParent -Force | Out-Null
                                    }
                                    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dstPath, $true)
                                }
                            }
                        } finally {
                            $zipArch.Dispose()
                        }

                        $pkgSyncCli = Join-Path $scnTmp "ScannerReader\ScannerSyncCli.exe"
                        if (-not (Test-Path -LiteralPath $pkgSyncCli -PathType Leaf)) {
                            throw "SCANNER_SYNC_CLI_MISSING: Missing ScannerReader\ScannerSyncCli.exe inside candidate package"
                        }
                        $pkgSyncHash = (Get-FileHash -LiteralPath $pkgSyncCli -Algorithm SHA256).Hash.ToLowerInvariant()
                        if ($pkgSyncHash -ne $expectedSyncHash) {
                            throw "SCANNER_SYNC_CLI_MODIFIED: Packaged ScannerSyncCli.exe SHA-256 mismatch ($pkgSyncHash != $expectedSyncHash)"
                        }

                        $pkgManPath = Join-Path $scnTmp "ScannerReader\ScannerTimeCli.manifest.json"
                        if (-not (Test-Path -LiteralPath $pkgManPath -PathType Leaf)) {
                            throw "SCANNER_MANIFEST_MISSING: Candidate package missing ScannerReader\ScannerTimeCli.manifest.json"
                        }
                        $rawManBytes = [System.IO.File]::ReadAllBytes($pkgManPath)
                        if ($rawManBytes.Length -ge 3 -and $rawManBytes[0] -eq 0xEF -and $rawManBytes[1] -eq 0xBB -and $rawManBytes[2] -eq 0xBF) {
                            throw "SCANNER_MANIFEST_BOM_DETECTED: Packaged ScannerTimeCli.manifest.json must not contain UTF-8 BOM"
                        }
                        if ($rawManBytes -contains 13) {
                            throw "SCANNER_MANIFEST_CRLF_DETECTED: Packaged ScannerTimeCli.manifest.json contains CR (0x0D) bytes"
                        }

                        $normalizedCommit = if (-not [string]::IsNullOrWhiteSpace($ExpectedCommitSha)) { $ExpectedCommitSha.Trim().ToLowerInvariant() } else { "" }
                        Assert-SamAttScannerTimeCliIntegrity `
                            -RootDir $scnTmp `
                            -FailureCode "SCANNER_MANIFEST_MISMATCH" `
                            -ReleaseCapability "SCANNER_TIME_CAPABLE" `
                            -ExpectedCommitSha $normalizedCommit `
                            -RequireAuthoritativeRole

                        foreach ($peName in @("ScannerTimeCli.exe", "ScannerTimeCli.dll", "ScannerSyncCli.exe", "FK623Attend.dll")) {
                            $peFile = Join-Path $scnTmp ("ScannerReader\" + $peName)
                            if (-not (Test-Path -LiteralPath $peFile -PathType Leaf)) {
                                throw "SCANNER_BINARY_MISSING: Missing ScannerReader\$peName in candidate package"
                            }
                            $peBytes = [System.IO.File]::ReadAllBytes($peFile)
                            $peOff = [System.BitConverter]::ToInt32($peBytes, 0x3C)
                            $peMach = [System.BitConverter]::ToUInt16($peBytes, $peOff + 4)
                            if ($peMach -ne 0x014C) {
                                throw ("PE_ARCH_MISMATCH: Packaged ScannerReader\{0} must be 32-bit x86 (0x014C), got 0x{1:X4}" -f $peName, $peMach)
                            }
                        }

                        if (-not [string]::IsNullOrWhiteSpace($normalizedCommit)) {
                            $relManPath = Join-Path $scnTmp "release-manifest.json"
                            if (Test-Path -LiteralPath $relManPath -PathType Leaf) {
                                $relManObj = ([System.IO.File]::ReadAllText($relManPath, $utf8NoBom)) | ConvertFrom-Json
                                $relCommit = [string]$relManObj.commitSha
                                if ($relCommit.Trim().ToLowerInvariant() -ne $normalizedCommit) {
                                    throw "SCANNER_MANIFEST_MISMATCH: Packaged release-manifest.json commitSha '$relCommit' != expected '$normalizedCommit'"
                                }
                            }
                            $provPath = Join-Path $scnTmp "build-provenance.json"
                            if (Test-Path -LiteralPath $provPath -PathType Leaf) {
                                $provObj = ([System.IO.File]::ReadAllText($provPath, $utf8NoBom)) | ConvertFrom-Json
                                $provCommit = if ($provObj.commitSha) { [string]$provObj.commitSha } elseif ($provObj.sourceCommitSha) { [string]$provObj.sourceCommitSha } else { "" }
                                if ($provCommit.Trim().ToLowerInvariant() -ne $normalizedCommit) {
                                    throw "SCANNER_MANIFEST_MISMATCH: Packaged build-provenance.json commit '$provCommit' != expected '$normalizedCommit'"
                                }
                            }
                        }
                    } finally {
                        if (Test-Path -LiteralPath $scnTmp) {
                            Remove-Item -LiteralPath $scnTmp -Recurse -Force -ErrorAction SilentlyContinue
                        }
                    }
                }
            }
        }
        "dryrun-contracts" {
            Invoke-CollectedCheck -TestId "DRY-01" -TestName "Staging JSON Contract & DryRun Matrix" -SourceLoc "scripts/Test_Staging_Contract_And_Live_CI.ps1" -Action {
                $subsetResultDir = Join-Path $resDir "subset_cases"
                $global:LASTEXITCODE = 0
                & (Join-Path $resolvedWorkspace "scripts\Test_Staging_Contract_And_Live_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -ExpectedCommitSha $ExpectedCommitSha -ExpectedArtifactSha256 $ExpectedArtifactSha256 -Iterations $Iterations -CollectAllFailures:$CollectAllFailures -DiagnosticOutputDir $diagDir -ResultOutputDir $subsetResultDir -TestIdPrefix "DRY-"
                if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
                    throw "DRYRUN_CONTRACT_FAILED: exit $LASTEXITCODE"
                }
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
                    $subsetScopeMap = @{
                        "package-integrity"   = "PackageIntegrity"
                        "path-b-staging"      = "PathBStaging"
                        "service-isolation"   = "ServiceIsolation"
                        "negative-acceptance" = "NegativeAcceptance"
                        "winsw-lifecycle"     = "WinSwLifecycle"
                    }
                    $resolvedSubsetScope = $subsetScopeMap[$TestGroup]
                    $global:LASTEXITCODE = 0
                    & (Join-Path $resolvedWorkspace "scripts\Test_Staging_Contract_And_Live_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -SelfContainedZipPath $SelfContainedZipPath -ExpectedCommitSha $ExpectedCommitSha -ExpectedArtifactSha256 $ExpectedArtifactSha256 -Iterations $Iterations -SubsetScope $resolvedSubsetScope -RunLiveLifecycleSubset -CollectAllFailures:$CollectAllFailures -DiagnosticOutputDir $diagDir -ResultOutputDir $subsetResultDir -TestIdPrefix ($canonId + "-")
                    if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
                        throw "LIVE_SUBSET_FAILED: exit $LASTEXITCODE"
                    }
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
                    $global:LASTEXITCODE = 0
                    & (Join-Path $resolvedWorkspace "scripts\Test_Live_Lifecycle_CI.ps1") -WorkspaceRoot $resolvedWorkspace -RunnerTempDir $RunnerTempDir -SelfContainedZipPath $SelfContainedZipPath -TestScope Live13MigrationOnly -TestHttpsPort 14131 -TestServiceName "SamAttV2CiLiveSql" -TestLegacyServiceName "SamAttV2CiLegSql"
                    if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
                        throw "SQLITE_LIVE13_FAILED: exit $LASTEXITCODE"
                    }
                }
            }
        }
        "mariadb-migrations" {
            $runMariaRequested = ([string]$env:SAM_ATT_RUN_MARIADB).Trim().ToLowerInvariant() -eq "true"
            if ($effectiveCiScope -eq "app-deploy" -and (-not $runMariaRequested)) {
                Add-GroupResult -TestId "MDB-01" -TestName "Real MariaDB 007->008 Migration Verification" -Status "NOT_APPLICABLE" -DurationMs 0 -DependencyIds @("SQL-01") -ErrorCode "MARIADB_NOT_APPLICABLE_IN_APP_DEPLOY_SCOPE" -ErrorMessage "MariaDB runtime verification is out of scope for ordinary application/deployment CI (ciScope=app-deploy). Conditional isolated MariaDB verification runs via .github/workflows/database-acceptance.yml when database files change or workflow_dispatch is triggered." -ExpectedResult "NOT_APPLICABLE in app-deploy scope (conditional DB workflow)" -ActualResult "NOT_APPLICABLE (ciScope=app-deploy)" -SourceLoc "database/migrations"
            } elseif (-not $runMariaRequested) {
                Add-GroupResult -TestId "MDB-01" -TestName "Real MariaDB 007->008 Migration Verification" -Status "NOT_VERIFIED" -DurationMs 0 -DependencyIds @("SQL-01") -ErrorCode "MARIADB_NOT_REQUESTED" -ErrorMessage ("MariaDB verification is required in ciScope '{0}' but SAM_ATT_RUN_MARIADB is false; SQLite MUST NOT be substituted for MariaDB." -f $effectiveCiScope) -ExpectedResult "MariaDB schema 007->008 upgrade PASS" -ActualResult "NOT_VERIFIED (run_mariadb=false)" -SourceLoc "database/migrations"
            } else {
                Invoke-CollectedCheck -TestId "MDB-01" -TestName "Real MariaDB 007->008 Migration Verification" -DependencyIds @("SQL-01") -SourceLoc "backend/src/database/cli-migrate.ts" -Action {
                    $mdbUrl = [string]$env:SAM_ATT_MARIADB_TEST_URL
                    if ([string]::IsNullOrWhiteSpace($mdbUrl)) {
                        throw "MARIADB_INSTANCE_UNAVAILABLE: run_mariadb=true but SAM_ATT_MARIADB_TEST_URL is not configured."
                    }
                    $parsedUri = [System.Uri]$mdbUrl
                    $mdbHost = $parsedUri.Host
                    if ($mdbHost -notin @("127.0.0.1", "localhost")) {
                        throw "MARIADB_ISOLATION_VIOLATION: Refusing non-local MariaDB host '$mdbHost'; only isolated 127.0.0.1/localhost is permitted."
                    }
                    $mdbPort = if ($parsedUri.Port -gt 0) { [string]$parsedUri.Port } else { "3306" }
                    $mdbDb = $parsedUri.AbsolutePath.Trim('/')
                    $userParts = $parsedUri.UserInfo -split ':', 2
                    $mdbUser = [System.Uri]::UnescapeDataString($userParts[0])
                    $mdbPass = if ($userParts.Count -gt 1) { [System.Uri]::UnescapeDataString($userParts[1]) } else { "" }
                    if ([string]::IsNullOrWhiteSpace($mdbDb) -or [string]::IsNullOrWhiteSpace($mdbUser)) {
                        throw "MARIADB_INSTANCE_UNAVAILABLE: SAM_ATT_MARIADB_TEST_URL is missing database name or credentials."
                    }

                    $nodeExe = (Get-Command node -ErrorAction Stop).Source
                    $tsxUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $resolvedWorkspace "node_modules\tsx\dist\loader.mjs")
                    $envTsUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $resolvedWorkspace "backend\src\config\env.ts")
                    $adapterTsUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $resolvedWorkspace "backend\src\database\adapter.ts")
                    $mdbTmp = Join-Path $RunnerTempDir ("ci_v2_mariadb_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
                    $mdbMig007Dir = Join-Path $mdbTmp "migrations_007"
                    New-Item -ItemType Directory -Path $mdbTmp, $mdbMig007Dir -Force | Out-Null

                    $expectedMdbVer = if (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_MARIADB_EXPECTED_VERSION)) { $env:SAM_ATT_MARIADB_EXPECTED_VERSION.Trim() } else { "10.11.10" }
                    $mdbClientExe = $null
                    if (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_MARIADB_BIN_DIR)) {
                        foreach ($reqBin in @("mariadbd.exe", "mariadb.exe", "mariadb-install-db.exe", "mariadb-admin.exe")) {
                            $reqBinPath = Join-Path $env:SAM_ATT_MARIADB_BIN_DIR $reqBin
                            if (-not (Test-Path -LiteralPath $reqBinPath -PathType Leaf)) {
                                throw "MARIADB_EXECUTABLE_MISSING: Required MariaDB binary '$reqBin' missing under SAM_ATT_MARIADB_BIN_DIR '$($env:SAM_ATT_MARIADB_BIN_DIR)'."
                            }
                        }
                        $mdbClientExe = Join-Path $env:SAM_ATT_MARIADB_BIN_DIR "mariadb.exe"
                    } else {
                        $mdbCmd = Get-Command mariadb -ErrorAction SilentlyContinue | Select-Object -First 1
                        if ($null -ne $mdbCmd -and -not [string]::IsNullOrWhiteSpace($mdbCmd.Source)) {
                            $mdbClientExe = $mdbCmd.Source
                        }
                    }
                    if ([string]::IsNullOrWhiteSpace($mdbClientExe) -or -not (Test-Path -LiteralPath $mdbClientExe -PathType Leaf)) {
                        throw "MARIADB_CLIENT_EXECUTABLE_MISSING: mariadb CLI executable is required (MySQL mysql.exe MUST NOT be used)."
                    }
                    $clientVerRes = Invoke-SamAttNativeCommand -Executable $mdbClientExe -Arguments @("--version") -WorkingDirectory $mdbTmp -AllowNonZeroExit
                    $clientVerOut = ([string]$clientVerRes.StdOut + " " + [string]$clientVerRes.StdErr).Trim()
                    if ($clientVerRes.ExitCode -ne 0 -or ($clientVerOut -notmatch '(?i)MariaDB') -or ($clientVerOut -match '(?i)\bMySQL\b')) {
                        throw "MARIADB_WRONG_CLIENT_BINARY: Expected MariaDB CLI at '$mdbClientExe', got '$clientVerOut'."
                    }

                    $mdbEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "SAM_ATT_TEST_ISOLATION", "SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_DATA_MODE", "SAM_ATT_DB_HOST", "SAM_ATT_DB_PORT", "SAM_ATT_DB_NAME", "SAM_ATT_DB_USER", "SAM_ATT_DB_PASSWORD", "SAM_ATT_SQLITE_PATH", "SAM_ATT_ROOT")
                    try {
                        $mdbEnvPath = Join-Path $mdbTmp ".env.mariadb.ci"
                        $mdbJwt = ("ci_mariadb_jwt_secret_" + [Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N")).Substring(0, 48)
                        $mdbEnvLines = @(
                            "NODE_ENV=development",
                            "SAM_ATT_DB_ENGINE=mysql",
                            "SAM_ATT_DATA_MODE=REAL",
                            ("SAM_ATT_DB_HOST=" + $mdbHost),
                            ("SAM_ATT_DB_PORT=" + $mdbPort),
                            ("SAM_ATT_DB_NAME=" + $mdbDb),
                            ("SAM_ATT_DB_USER=" + $mdbUser),
                            ("SAM_ATT_DB_PASSWORD=" + $mdbPass),
                            ("JWT_SECRET=" + $mdbJwt)
                        ) -join "`n"
                        [System.IO.File]::WriteAllText($mdbEnvPath, ($mdbEnvLines + "`n"), $utf8NoBom)

                        $liveVerRes = Invoke-SamAttNativeCommand -Executable $mdbClientExe -Arguments @("--host=$mdbHost", "--port=$mdbPort", "--user=$mdbUser", "--batch", "--skip-column-names", "-e", "SELECT VERSION();") -WorkingDirectory $mdbTmp -EnvironmentOverrides @{ MYSQL_PWD = $mdbPass } -AllowNonZeroExit
                        $liveVerOut = ([string]$liveVerRes.StdOut).Trim()
                        if ($liveVerRes.ExitCode -ne 0) {
                            throw "MARIADB_INSTANCE_UNAVAILABLE: Unable to query SELECT VERSION() on ${mdbHost}:${mdbPort}: $($liveVerRes.SafeErr)"
                        }
                        if (($liveVerOut -notmatch '(?i)MariaDB') -or ($liveVerOut -notmatch [regex]::Escape($expectedMdbVer)) -or ($liveVerOut -match '(?i)\bMySQL\b')) {
                            throw "MARIADB_WRONG_SERVER_VERSION: Expected MariaDB $expectedMdbVer on ${mdbHost}:${mdbPort}, got '$liveVerOut'."
                        }
                        [void](Invoke-SamAttNativeCommand -Executable $mdbClientExe -Arguments @("--host=$mdbHost", "--port=$mdbPort", "--user=$mdbUser", "-e", ("DROP DATABASE IF EXISTS ``{0}``; CREATE DATABASE ``{0}`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" -f $mdbDb)) -WorkingDirectory $mdbTmp -EnvironmentOverrides @{ MYSQL_PWD = $mdbPass } -FailureCode "MARIADB_INSTANCE_UNAVAILABLE")

                        foreach ($mf in @(Get-ChildItem -LiteralPath (Join-Path $resolvedWorkspace "database\migrations") -File | Where-Object { $_.Extension -ieq ".sql" -and (-not $_.Name.StartsWith("008_")) } | Sort-Object Name)) {
                            Copy-Item -LiteralPath $mf.FullName -Destination (Join-Path $mdbMig007Dir $mf.Name) -Force
                        }
                        $mig007Names = (@(Get-ChildItem -LiteralPath $mdbMig007Dir -File | Sort-Object Name | ForEach-Object { $_.Name })) -join ","

                        [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", $null, "Process")
                        [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
                        [System.Environment]::SetEnvironmentVariable("SAM_ATT_ROOT", $null, "Process")
                        [System.Environment]::SetEnvironmentVariable("NODE_ENV", "development", "Process")
                        [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $mdbEnvPath, "Process")

                        $cliMigrate = Join-Path $resolvedWorkspace "backend\src\database\cli-migrate.ts"
                        $cliPreflight = Join-Path $resolvedWorkspace "backend\src\database\cli-preflight.ts"

                        # 1. Seed 001..007 baseline on real isolated MariaDB
                        $seedRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, ("--migrations-dir=" + $mdbMig007Dir), ("--approved-migrations=" + $mig007Names), "--no-seed", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_SEED_007_FAILED"
                        if ($seedRes.ExitCode -ne 0) { throw "MARIADB_SEED_007_FAILED: $($seedRes.StdErr)" }

                        # 2. Confirm 008 is detected as pending before migration
                        $pre008 = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliPreflight, "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PRE008_PREFLIGHT" -AllowNonZeroExit
                        $preObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $pre008 -RequireObject -Context "MariaDB-Pre008-Preflight" -FailureCode "MARIADB_PRE008_JSON"
                        if (-not ($preObj.pendingMigrations -contains "008_department_shift_submissions.sql")) {
                            throw "MARIADB_PRE008_MISMATCH: Expected pending 008_department_shift_submissions.sql before upgrade"
                        }

                        # 3. Execute 007 -> 008 upgrade
                        $upgRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--approved-migrations=008_department_shift_submissions.sql", "--no-seed", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_UPGRADE_008_FAILED"
                        if ($upgRes.ExitCode -ne 0) { throw "MARIADB_UPGRADE_008_FAILED: $($upgRes.StdErr)" }

                        # 4. Verify schema 008 (tables, users.can_submit_department_shift, row_number, 10 indexes, 0 pending)
                        $verRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--verify-schema", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_VERIFY_008_FAILED"
                        $verObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $verRes -RequireObject -ThrowOnNonZeroExit -Context "MariaDB-Verify008" -FailureCode "MARIADB_VERIFY_008_JSON"
                        if ($verRes.ExitCode -ne 0 -or $verObj.ok -ne $true -or -not ($verObj.appliedVersions -contains "008") -or @($verObj.pendingFiles).Count -ne 0) {
                            throw "MARIADB_VERIFY_008_FAILED: Schema verification post-008 failed"
                        }

                        # 5. Re-run 008 idempotently
                        $idemRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--check-only", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_IDEMPOTENT_CHECK_FAILED"
                        $idemObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $idemRes -RequireObject -ThrowOnNonZeroExit -Context "MariaDB-Idempotent008" -FailureCode "MARIADB_IDEMPOTENT_JSON"
                        if (@($idemObj.pendingFiles).Count -ne 0) {
                            throw "MARIADB_IDEMPOTENT_CHECK_FAILED: Pending files non-zero after 008"
                        }

                        # 6. Verify real MariaDB Department Shift Submission CRUD with backticked row_number and legacy 008 checksum compatibility
                        $crudProbePath = Join-Path $mdbTmp "probe_mariadb_crud_and_checksum.ts"
                        $crudProbeCode = @(
                            'import assert from "node:assert/strict";',
                            ('import { reloadEnvConfig } from "' + $envTsUri + '";'),
                            ('import { dbExecute, dbQuery, inspectMigrationsDetailedReadOnly, closeDatabaseConnections } from "' + $adapterTsUri + '";'),
                            'reloadEnvConfig({ override: false });',
                            '(async () => {',
                            '  try {',
                            '    const verRows = await dbQuery<{ ver: string }>("SELECT VERSION() AS ver");',
                            '    assert.equal(verRows.length, 1);',
                            ('    assert.ok(/MariaDB/i.test(verRows[0].ver) && verRows[0].ver.includes("' + $expectedMdbVer + '") && !/MySQL/i.test(verRows[0].ver), "Unexpected DB version: " + verRows[0].ver);'),
                            '    await dbExecute("INSERT INTO departments (department_code, department_name, source, is_active) VALUES (''ER'', ''Emergency Room'', ''HOSOFFICE_SYNC'', 1)");',
                            '    const insBatch = await dbExecute("INSERT INTO shift_submission_batches (period_ym, department_code, department_name, revision_no, submitted_by_username, file_name, file_sha256, status, processing_status) VALUES (''2026-12'', ''ER'', ''Emergency Room'', 1, ''ci_mdb'', ''er.xlsx'', ''abc123'', ''DRAFT_PROCESSED'', ''DRAFT_PROCESSED'')");',
                            '    const batchId = Number(insBatch.insertId);',
                            '    await dbExecute("INSERT INTO shift_submission_items (batch_id, `row_number`, person_id, full_name, department_code, work_date, shift_code, valid, status) VALUES (?, 2, ''P002'', ''Second'', ''ER'', ''2026-12-01'', ''M'', 1, ''VALID''), (?, 1, ''P001'', ''First'', ''ER'', ''2026-12-01'', ''M'', 1, ''VALID'')", [batchId, batchId]);',
                            '    const items = await dbQuery<{ id: number; row_number: number; person_id: string }>("SELECT id, `row_number`, person_id FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC", [batchId]);',
                            '    assert.equal(items.length, 2);',
                            '    assert.equal(Number(items[0].row_number), 1);',
                            '    assert.equal(Number(items[1].row_number), 2);',
                            '    await dbExecute("UPDATE shift_submission_items SET `row_number` = ? WHERE id = ?", [9, Number(items[0].id)]);',
                            '    const updatedItems = await dbQuery<{ row_number: number; person_id: string }>("SELECT `row_number`, person_id FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC", [batchId]);',
                            '    assert.equal(Number(updatedItems[0].row_number), 2);',
                            '    assert.equal(Number(updatedItems[1].row_number), 9);',
                            '    await dbExecute("INSERT INTO hr_shift_batch_runs (period_ym, action_type, status, triggered_by) VALUES (''2026-12'', ''PROCESS_ALL'', ''PROCESSED'', ''ci_mdb'')");',
                            '    await dbExecute("UPDATE schema_migrations SET checksum = ''b66ac74ee11d46351cdcc4105092ca55554a25476c9a36cd3251cee6fabdfc5a'' WHERE version = ''008''");',
                            '    const legacyCheck = await inspectMigrationsDetailedReadOnly();',
                            '    assert.equal(legacyCheck.checksumMismatches.length, 0, "Legacy 008 checksum must remain compatible on MariaDB");',
                            '    assert.equal(legacyCheck.pendingFiles.length, 0);',
                            '    await dbExecute("UPDATE schema_migrations SET checksum = ''0000000000000000000000000000000000000000000000000000000000000000'' WHERE version = ''008''");',
                            '    const badCheck = await inspectMigrationsDetailedReadOnly();',
                            '    assert.equal(badCheck.checksumMismatches.length, 1, "Unapproved 008 checksum must be rejected on MariaDB");',
                            '    console.log(JSON.stringify({ ok: true, dbVersion: verRows[0].ver, crudRows: items.length }));',
                            '  } finally { await closeDatabaseConnections(); }',
                            '})();'
                        ) -join "`n"
                        [System.IO.File]::WriteAllText($crudProbePath, ($crudProbeCode + "`n"), $utf8NoBom)
                        $crudRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $crudProbePath) -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_CRUD_CHECKSUM_FAILED"
                        if ($crudRes.ExitCode -ne 0) { throw "MARIADB_CRUD_CHECKSUM_FAILED: $($crudRes.StdErr) $($crudRes.StdOut)" }

                        # 7. Partial Migration 008 Recovery on isolated MariaDB (preserve existing dept & batch rows, create missing tables + record 008)
                        [void](Invoke-SamAttNativeCommand -Executable $mdbClientExe -Arguments @("--host=$mdbHost", "--port=$mdbPort", "--user=$mdbUser", "-e", ("DROP DATABASE IF EXISTS ``{0}``; CREATE DATABASE ``{0}`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" -f $mdbDb)) -WorkingDirectory $mdbTmp -EnvironmentOverrides @{ MYSQL_PWD = $mdbPass } -FailureCode "MARIADB_RESET_PARTIAL_FAILED")
                        $seedPartial007 = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, ("--migrations-dir=" + $mdbMig007Dir), ("--approved-migrations=" + $mig007Names), "--no-seed", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PARTIAL_SEED007_FAILED"
                        if ($seedPartial007.ExitCode -ne 0) { throw "MARIADB_PARTIAL_SEED007_FAILED: $($seedPartial007.StdErr)" }

                        $partialSeedPath = Join-Path $mdbTmp "seed_partial_008.ts"
                        $partialSeedCode = @(
                            ('import { reloadEnvConfig } from "' + $envTsUri + '";'),
                            ('import { dbExecute, closeDatabaseConnections } from "' + $adapterTsUri + '";'),
                            'reloadEnvConfig({ override: false });',
                            '(async () => {',
                            '  try {',
                            '    await dbExecute("ALTER TABLE users ADD COLUMN can_submit_department_shift TINYINT(1) NOT NULL DEFAULT 0");',
                            '    await dbExecute("CREATE TABLE IF NOT EXISTS departments (department_code VARCHAR(64) NOT NULL PRIMARY KEY, department_name VARCHAR(150) NOT NULL, source VARCHAR(32) NOT NULL DEFAULT ''HOSOFFICE_SYNC'', is_active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX idx_departments_active_name (is_active, department_name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");',
                            '    await dbExecute("CREATE TABLE IF NOT EXISTS shift_submission_batches (id INT AUTO_INCREMENT PRIMARY KEY, period_ym VARCHAR(7) NOT NULL, department_code VARCHAR(64) NOT NULL, department_name VARCHAR(150) NOT NULL, revision_no INT NOT NULL DEFAULT 1, active_submission_slot VARCHAR(32) NULL, idempotency_key VARCHAR(128) NULL, submitted_by_user_id INT NULL, submitted_by_person_id VARCHAR(64) NULL, submitted_by_username VARCHAR(64) NOT NULL, file_name VARCHAR(255) NOT NULL, file_sha256 VARCHAR(64) NOT NULL, file_size_bytes INT NOT NULL DEFAULT 0, status VARCHAR(32) NOT NULL, processing_status VARCHAR(32) NOT NULL, conflict_policy VARCHAR(32) NOT NULL DEFAULT ''REPLACE_DATE'', total_rows INT NOT NULL DEFAULT 0, valid_rows INT NOT NULL DEFAULT 0, invalid_rows INT NOT NULL DEFAULT 0, new_shifts_count INT NOT NULL DEFAULT 0, replaced_shifts_count INT NOT NULL DEFAULT 0, unchanged_count INT NOT NULL DEFAULT 0, protected_count INT NOT NULL DEFAULT 0, issue_summary_json TEXT NULL, processed_at DATETIME NULL, submitted_at DATETIME NULL, confirmed_at DATETIME NULL, confirmed_by VARCHAR(64) NULL, hr_batch_run_id INT NULL, superseded_by_id INT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_ssb_dept_rev (period_ym, department_code, revision_no), UNIQUE KEY uq_ssb_active_slot (period_ym, department_code, active_submission_slot), UNIQUE KEY uq_ssb_idempotency (idempotency_key), INDEX idx_ssb_period_status (period_ym, status, processing_status), INDEX idx_ssb_dept_period (department_code, period_ym, created_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");',
                            '    await dbExecute("INSERT INTO departments (department_code, department_name) VALUES (''IPD1'', ''Keep Existing Dept'')");',
                            '    await dbExecute("INSERT INTO shift_submission_batches (period_ym, department_code, department_name, revision_no, submitted_by_username, file_name, file_sha256, status, processing_status) VALUES (''2026-12'', ''IPD1'', ''Keep Existing Dept'', 1, ''op1'', ''keep.xlsx'', ''keephash'', ''DRAFT_PROCESSED'', ''DRAFT_PROCESSED'')");',
                            '  } finally { await closeDatabaseConnections(); }',
                            '})();'
                        ) -join "`n"
                        [System.IO.File]::WriteAllText($partialSeedPath, ($partialSeedCode + "`n"), $utf8NoBom)
                        $psRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $partialSeedPath) -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PARTIAL_SEED_FAILED"
                        if ($psRes.ExitCode -ne 0) { throw "MARIADB_PARTIAL_SEED_FAILED: $($psRes.StdErr)" }

                        $reconcileBlocked = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--reconcile", "--confirm", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PARTIAL_RECONCILE_PROBE" -AllowNonZeroExit
                        if ($reconcileBlocked.ExitCode -eq 0) { throw "MARIADB_PARTIAL_RECONCILE_MUST_FAIL_CLOSED: Reconcile succeeded on incomplete 008 schema" }

                        $recRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--approved-migrations=008_department_shift_submissions.sql", "--no-seed", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PARTIAL_RECOVERY_FAILED"
                        if ($recRes.ExitCode -ne 0) { throw "MARIADB_PARTIAL_RECOVERY_FAILED: $($recRes.StdErr)" }

                        $recVerRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--verify-schema", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PARTIAL_VERIFY_FAILED"
                        $recVerObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $recVerRes -RequireObject -ThrowOnNonZeroExit -Context "MariaDB-PartialVerify008" -FailureCode "MARIADB_PARTIAL_VERIFY_JSON"
                        if (-not ($recVerObj.appliedVersions -contains "008") -or @($recVerObj.pendingFiles).Count -ne 0) {
                            throw "MARIADB_PARTIAL_VERIFY_FAILED: Version 008 not recorded cleanly after partial recovery"
                        }

                        $keepProbePath = Join-Path $mdbTmp "verify_partial_preserved_rows.ts"
                        $keepProbeCode = @(
                            'import assert from "node:assert/strict";',
                            ('import { reloadEnvConfig } from "' + $envTsUri + '";'),
                            ('import { dbQuery, closeDatabaseConnections } from "' + $adapterTsUri + '";'),
                            'reloadEnvConfig({ override: false });',
                            '(async () => {',
                            '  try {',
                            '    const depts = await dbQuery<{ department_code: string }>("SELECT department_code FROM departments WHERE department_code = ''IPD1''");',
                            '    const batches = await dbQuery<{ file_name: string }>("SELECT file_name FROM shift_submission_batches WHERE file_name = ''keep.xlsx''");',
                            '    assert.equal(depts.length, 1);',
                            '    assert.equal(batches.length, 1);',
                            '  } finally { await closeDatabaseConnections(); }',
                            '})();'
                        ) -join "`n"
                        [System.IO.File]::WriteAllText($keepProbePath, ($keepProbeCode + "`n"), $utf8NoBom)
                        $keepRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $keepProbePath) -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_PARTIAL_DATA_LOST"
                        if ($keepRes.ExitCode -ne 0) { throw "MARIADB_PARTIAL_DATA_LOST: $($keepRes.StdErr)" }

                        # 8. Fresh 001..008 installation on clean empty MariaDB database
                        [void](Invoke-SamAttNativeCommand -Executable $mdbClientExe -Arguments @("--host=$mdbHost", "--port=$mdbPort", "--user=$mdbUser", "-e", ("DROP DATABASE IF EXISTS ``{0}``; CREATE DATABASE ``{0}`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" -f $mdbDb)) -WorkingDirectory $mdbTmp -EnvironmentOverrides @{ MYSQL_PWD = $mdbPass } -FailureCode "MARIADB_RESET_FRESH_FAILED")
                        $allMigs = (@(Get-ChildItem -LiteralPath (Join-Path $resolvedWorkspace "database\migrations") -File | Where-Object { $_.Extension -ieq ".sql" } | Sort-Object Name | ForEach-Object { $_.Name })) -join ","
                        $freshRes = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, ("--approved-migrations=" + $allMigs), "--no-seed", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_FRESH_INSTALL_FAILED"
                        if ($freshRes.ExitCode -ne 0) { throw "MARIADB_FRESH_INSTALL_FAILED: $($freshRes.StdErr)" }
                        $freshVer = Invoke-SamAttNativeCommand -Executable $nodeExe -Arguments @("--import", $tsxUri, $cliMigrate, "--verify-schema", "--json") -WorkingDirectory $resolvedWorkspace -FailureCode "MARIADB_FRESH_VERIFY_FAILED"
                        $freshVerObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $freshVer -RequireObject -ThrowOnNonZeroExit -Context "MariaDB-FreshVerify" -FailureCode "MARIADB_FRESH_VERIFY_JSON"
                        if (-not ($freshVerObj.appliedVersions -contains "008") -or @($freshVerObj.pendingFiles).Count -ne 0) {
                            throw "MARIADB_FRESH_VERIFY_FAILED: Fresh 001..008 MariaDB verification failed"
                        }
                    } finally {
                        if (-not [string]::IsNullOrWhiteSpace($mdbClientExe) -and (Test-Path -LiteralPath $mdbClientExe -PathType Leaf)) {
                            try { [void](Invoke-SamAttNativeCommand -Executable $mdbClientExe -Arguments @("--host=$mdbHost", "--port=$mdbPort", "--user=$mdbUser", "-e", ("DROP DATABASE IF EXISTS ``{0}``;" -f $mdbDb)) -WorkingDirectory $mdbTmp -EnvironmentOverrides @{ MYSQL_PWD = $mdbPass } -AllowNonZeroExit) } catch {}
                        }
                        Restore-SamAttProcessEnvSnapshot -Snapshot $mdbEnvSnap
                        if (Test-Path -LiteralPath $mdbTmp) { Remove-Item -LiteralPath $mdbTmp -Recurse -Force -ErrorAction SilentlyContinue }
                    }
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
            $scopeMap = @{
                "backup-restore"        = "BackupRestore"
                "rollback-recovery"     = "RollbackRecovery"
                "concurrency-locking"   = "ConcurrencyLocking"
                "legacy-updater-compat" = "LegacyUpdaterCompat"
            }
            $canonUpgId = $upgIdMap[$TestGroup]
            $targetScope = $scopeMap[$TestGroup]
            Invoke-CollectedCheck -TestId $canonUpgId -TestName ("Windows Upgrade & Recovery Matrix (" + $TestGroup + ")") -SourceLoc "scripts/Test_Windows_Upgrade_CI.ps1" -Action {
                $nodeExe = (Get-Command node).Source
                $global:LASTEXITCODE = 0
                & (Join-Path $resolvedWorkspace "scripts\Test_Windows_Upgrade_CI.ps1") -WorkspaceRoot $resolvedWorkspace -NodeExecutablePath $nodeExe -ExpectedNodeVersion "v26.13.1" -TestGroupScope $targetScope
                if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
                    throw "WINDOWS_UPGRADE_HARNESS_FAILED: exit $LASTEXITCODE"
                }
            }
        }
        default {
            throw "UNKNOWN_TEST_GROUP: Unsupported TestGroup '$TestGroup'."
        }
    }
} catch {
    $groupUnhandledErr = $_.Exception.Message
} finally {
    if ($results.Count -eq 0) {
        $fallbackId = Resolve-DefaultGroupTestId -GroupName $TestGroup
        $fallbackMsg = if (-not [string]::IsNullOrWhiteSpace($groupUnhandledErr)) { $groupUnhandledErr } else { "Group '$TestGroup' finished without emitting any result records." }
        Add-GroupResult -TestId $fallbackId -TestName ("Group Execution Guard (" + $TestGroup + ")") -Status "FAIL" -DurationMs 0 -ErrorCode "UNHANDLED_GROUP_EXCEPTION" -ErrorMessage $fallbackMsg -ExpectedResult "PASS" -ActualResult $fallbackMsg -SourceLoc "scripts/Test_Parallel_CollectAll_CI.ps1"
    }
    $writtenPath = Write-GroupResults
    Write-Host ("[CI-V2] Wrote group results for '{0}' to {1}" -f $TestGroup, $writtenPath) -ForegroundColor Cyan
}

if (-not [string]::IsNullOrWhiteSpace($groupUnhandledErr) -and -not $CollectAllFailures) {
    throw $groupUnhandledErr
}

$nonPassing = @($results | Where-Object {
    $_.mandatory -eq $true -and
    $_.status -ne "PASS" -and
    (-not ($effectiveCiScope -eq "app-deploy" -and $_.status -eq "NOT_APPLICABLE" -and $_.testId -eq "MDB-01"))
})
if ($nonPassing.Count -gt 0 -and -not $CollectAllFailures) {
    $codes = ($nonPassing | ForEach-Object { "{0}={1}" -f $_.testId, $_.status }) -join ", "
    throw "CI_V2_GROUP_FAILED ($TestGroup): Mandatory checks failed/blocked: $codes"
}
if ($nonPassing.Count -gt 0) {
    Write-Host ("[CI-V2] Group '{0}' recorded {1} non-passing mandatory check(s) in collected output." -f $TestGroup, $nonPassing.Count) -ForegroundColor Yellow
    exit 1
}
$global:LASTEXITCODE = 0
exit 0
