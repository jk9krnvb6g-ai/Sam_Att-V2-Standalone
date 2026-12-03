<#
.SYNOPSIS
    Sam_Att V2 Standalone - CI-Only Transactional Reconciliation, ACL, Collection Safety & Isolation Test Harness
.DESCRIPTION
    Strictly excluded from production deployment mirrors (BootstrapRuntime.ps1 excludes root tests/).
    Tests under Windows PowerShell 5.1 Set-StrictMode -Version Latest:
    1. Fault-injection isolation & negative boundary checks (drive-agnostic production paths, no marker, wrong marker, NTFS junction/reparse point, outside temp, zero CLI flags).
    2. StrictMode Collection Safety across Backup_Sam_Att.ps1 (0, 1, N snapshots + retention pruning), Install_Sam_Att.ps1 (0, 1, N CIDRs), Stage_Build/UpdateWorker JSON/ledger arrays, and Robocopy tests/ exclusion.
    3. Atomic replacement ACL/Owner/Group/CreationTimeUtc preservation & recovery (5a, 5a-inherited, 5b, 5c, 5d, 5e).
    4. End-to-End Backup Metadata Reconciliation Transactional Recovery Audit (Scenarios A-H).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
    [string]$AuthoritativeCommit = "47d25d09755d508c5165796bdcc4493d18414dd5",
    [string]$AuthoritativeReleaseId = "rel-hf12-prev",
    [string]$StaleGitCommit = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ([string]::IsNullOrWhiteSpace($StaleGitCommit)) {
    $StaleGitCommit = "1beb26d623e6db3bb78c51be22b4eed179eb7b0c"
}

$rawTemp = [System.IO.Path]::GetTempPath()
$canonicalTempRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $rawTemp -Force).FullName).TrimEnd('\', '/')
$ciRoot = Join-Path $canonicalTempRoot ("sam_att_ci_harness_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $ciRoot -Force | Out-Null
$ciMarkerPath = Join-Path $ciRoot ".sam_att_ci_isolated_fixture.marker"
[System.IO.File]::WriteAllText($ciMarkerPath, "SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY", [System.Text.UTF8Encoding]::new($false))

try {
    # Dot-source shared read-only / lock / bootstrap modules from WorkspaceRoot
    . (Join-Path $WorkspaceRoot "scripts\ReleaseIdentity.ps1")
    . (Join-Path $WorkspaceRoot "scripts\LifecycleLock.ps1")
    . (Join-Path $WorkspaceRoot "scripts\BootstrapRuntime.ps1")

    # AST-extract internal reconciliation & atomic write functions from Reconcile_BackupMetadata_Sam_Att.ps1
    $reconcileScriptPath = Join-Path $WorkspaceRoot "Reconcile_BackupMetadata_Sam_Att.ps1"
    $recTokens = $null
    $recErrors = $null
    $recAst = [System.Management.Automation.Language.Parser]::ParseFile($reconcileScriptPath, [ref]$recTokens, [ref]$recErrors)
    if ($recErrors.Count -gt 0) {
        throw "CI_HARNESS_PARSE_ERROR: Failed parsing Reconcile_BackupMetadata_Sam_Att.ps1: $($recErrors[0].Message)"
    }
    foreach ($fnName in @(
        "Assert-SamAttIsolatedCiHookTarget",
        "Get-SamAttFileSecuritySnapshot",
        "Assert-SamAttFileSecuritySnapshotEqual",
        "Set-SamAttFileSecuritySnapshot",
        "Write-SamAttAtomicUtf8File",
        "Invoke-SamAttReconciliationVerification",
        "Invoke-SamAttBackupReconciliation"
    )) {
        $fnAst = $recAst.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fnName }, $true)
        if ($null -eq $fnAst) {
            throw "CI_HARNESS_MISSING_FUNCTION: Missing $fnName in Reconcile_BackupMetadata_Sam_Att.ps1"
        }
        . ([scriptblock]::Create($fnAst.Extent.Text))
    }

    # =========================================================================
    # 1. Production CLI Exposure & Isolation Guard Negative Tests (Drive-Agnostic)
    # =========================================================================
    $reconcileText = [System.IO.File]::ReadAllText($reconcileScriptPath, [System.Text.Encoding]::UTF8)
    $wrapperText = [System.IO.File]::ReadAllText((Join-Path $WorkspaceRoot "PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1"), [System.Text.Encoding]::UTF8)
    foreach ($forbiddenToken in @("TestFaultInjectionPhase", "SAM_ATT_CI_FAULT_INJECTION", "SimulateFailureAfterBackup", "SimulateAclRestorationFailure", "SimulateRecoveryFailure", "SimulatePreReplaceFailure")) {
        if ($reconcileText.Contains($forbiddenToken) -or $wrapperText.Contains($forbiddenToken)) {
            throw "ISOLATION_VIOLATION: Forbidden fault-injection token '$forbiddenToken' found in production reconciliation script."
        }
    }

    $assertRejectedTarget = {
        param([string]$Label, [string[]]$CandidatePaths)
        $blocked = $false
        $errMsg = ""
        try {
            Assert-SamAttIsolatedCiHookTarget -TargetPaths $CandidatePaths -Context $Label
        } catch {
            $errMsg = [string]$_.Exception.Message
            if ($errMsg -match '^FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION:') {
                $blocked = $true
            }
        }
        if (-not $blocked) {
            throw "ISOLATION_GATE_FAILED ($Label): Expected FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION for paths [$($CandidatePaths -join ', ')], got: $errMsg"
        }
    }

    & $assertRejectedTarget "relative-path" @("Backups\Sam_Att")
    & $assertRejectedTarget "unc-path" @("\\fileserver\share\Sam_Att")
    & $assertRejectedTarget "workspace-outside-temp" @($WorkspaceRoot)
    & $assertRejectedTarget "drive-c-prod" @("C:\WebApps\Sam_Att")
    & $assertRejectedTarget "drive-d-prod" @("D:\WebApps\Sam_Att")
    & $assertRejectedTarget "drive-e-backup-prod" @("E:\Backups\Sam_Att")
    & $assertRejectedTarget "drive-f-deploy-prod" @("F:\Deployments\Sam_Att")

    # Reject temp root lacking sam_att_ci_* prefix or lacking fixture marker
    $tempNoPrefix = Join-Path $canonicalTempRoot ("unmarked_dir_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    $tempNoMarker = Join-Path $canonicalTempRoot ("sam_att_ci_nomarker_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    $tempWrongMarker = Join-Path $canonicalTempRoot ("sam_att_ci_badmarker_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    $tempWithProdArtifact = Join-Path $canonicalTempRoot ("sam_att_ci_prodartifact_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    $tempJunctionParent = Join-Path $canonicalTempRoot ("sam_att_ci_junction_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    $tempJunctionTarget = Join-Path $canonicalTempRoot ("sam_att_ci_junctarget_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))

    New-Item -ItemType Directory -Path $tempNoPrefix, $tempNoMarker, $tempWrongMarker, (Join-Path $tempWithProdArtifact "Service"), $tempJunctionTarget -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $tempNoPrefix ".sam_att_ci_isolated_fixture.marker"), "SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $tempWrongMarker ".sam_att_ci_isolated_fixture.marker"), "WRONG_MARKER_VALUE", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $tempWithProdArtifact ".sam_att_ci_isolated_fixture.marker"), "SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $tempWithProdArtifact "Service\SamAttV2Standalone.xml"), "<service/>", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $tempJunctionTarget ".sam_att_ci_isolated_fixture.marker"), "SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY", [System.Text.UTF8Encoding]::new($false))

    & $assertRejectedTarget "temp-without-sam_att_ci-prefix" @((Join-Path $tempNoPrefix "target.json"))
    & $assertRejectedTarget "temp-without-marker" @((Join-Path $tempNoMarker "target.json"))
    & $assertRejectedTarget "temp-wrong-marker" @((Join-Path $tempWrongMarker "target.json"))
    & $assertRejectedTarget "temp-with-production-service-artifact" @((Join-Path $tempWithProdArtifact "Backups\target.json"))

    # Drive-agnostic configured custom env var rejection (even inside temp or non-D drive)
    $customProdSim = Join-Path $canonicalTempRoot ("sam_att_ci_envprod_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    New-Item -ItemType Directory -Path $customProdSim -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $customProdSim ".sam_att_ci_isolated_fixture.marker"), "SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY", [System.Text.UTF8Encoding]::new($false))
    $prevSamRootEnv = $env:SAM_ATT_ROOT
    $env:SAM_ATT_ROOT = $customProdSim
    try {
        & $assertRejectedTarget "configured-SAM_ATT_ROOT-override" @((Join-Path $customProdSim "Backups\target.json"))
    } finally {
        if ($null -eq $prevSamRootEnv) {
            Remove-Item Env:SAM_ATT_ROOT -ErrorAction SilentlyContinue
        } else {
            $env:SAM_ATT_ROOT = $prevSamRootEnv
        }
    }

    # Reparse point / NTFS junction escape rejection
    $juncPrevErr = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & cmd.exe /d /c ('mklink /J "' + $tempJunctionParent + '" "' + $tempJunctionTarget + '"') | Out-Null
    } finally {
        $ErrorActionPreference = $juncPrevErr
    }
    if (Test-Path -LiteralPath $tempJunctionParent) {
        & $assertRejectedTarget "reparse-point-junction" @((Join-Path $tempJunctionParent "target.json"))
        & cmd.exe /d /c ('rmdir "' + $tempJunctionParent + '"') | Out-Null
    }

    # Verify Write-SamAttAtomicUtf8File itself rejects unsafe hook targets BEFORE writing any temp files
    $outsideTarget = Join-Path $tempNoMarker "blocked-atomic.json"
    [System.IO.File]::WriteAllText($outsideTarget, '{"orig":true}', [System.Text.UTF8Encoding]::new($false))
    $atomicHookBlocked = $false
    try {
        Write-SamAttAtomicUtf8File -DestinationPath $outsideTarget -Content '{"mutated":true}' -CiCheckpointHook { param($p, $t) }
    } catch {
        if ($_.Exception.Message -match '^FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION:') { $atomicHookBlocked = $true }
    }
    if (-not $atomicHookBlocked) {
        throw "Write-SamAttAtomicUtf8File must refuse CiCheckpointHook targeting unverified paths!"
    }
    if ([System.IO.File]::ReadAllText($outsideTarget, [System.Text.UTF8Encoding]::new($false)) -cne '{"orig":true}') {
        throw "Write-SamAttAtomicUtf8File touched file despite blocked CiCheckpointHook!"
    }
    Write-Host "[PASS] CI Isolation Gate: Zero CLI fault hooks; relative/UNC/drive-agnostic prod/unmarked/reparse targets strictly rejected." -ForegroundColor Green

    # =========================================================================
    # 2. PowerShell 5.1 StrictMode Collection Safety Regression Tests (0, 1, N)
    # =========================================================================
    $colRoot   = Join-Path $ciRoot "CollectionSafety"
    $colApp    = Join-Path $colRoot "App"
    $colCfg    = Join-Path $colRoot "Config"
    $colBackup = Join-Path $colRoot "Backups"
    $colDeploy = Join-Path $colRoot "Deployments"
    New-Item -ItemType Directory -Path $colApp, $colCfg, $colBackup, $colDeploy -Force | Out-Null
    Copy-Item -Path (Join-Path $WorkspaceRoot "package.json"), (Join-Path $WorkspaceRoot "server.ts") -Destination $colApp -Force
    Set-Content -LiteralPath (Join-Path $colCfg ".env") -Value 'SAM_ATT_DB_PASSWORD="ColTest#2026"' -Encoding ASCII
    [System.IO.File]::WriteAllText((Join-Path $colApp "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.0.0","releaseId":"' + $AuthoritativeReleaseId + '","commitSha":"' + $AuthoritativeCommit + '"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))

    # (C1) 0 -> 1 -> 2 -> retention pruning under Set-StrictMode -Version Latest
    $zeroSnaps = @(Get-ChildItem -Path $colBackup -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)
    if ($zeroSnaps.Count -ne 0) { throw "Expected 0 initial snapshots" }
    $zeroSkip = @($zeroSnaps | Select-Object -Skip 10)
    if ($zeroSkip.Count -ne 0) { throw "Expected 0 skip results on empty collection" }

    $bkpScript = Join-Path $WorkspaceRoot "Backup_Sam_Att.ps1"
    # Run #1: Backup dir starts with 0 existing snapshots -> creates 1st snapshot (exact crash scenario of Run 47075085779)
    $b1Out = (& $bkpScript -SamAttRoot $colRoot -BackupRootDir $colBackup -DeploymentsDir $colDeploy -RetentionCount 10 -Json) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Backup_Sam_Att.ps1 (1st snapshot under StrictMode) failed: $b1Out" }
    $oneSnaps = @(Get-ChildItem -Path $colBackup -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)
    if ($oneSnaps.Count -ne 1) { throw "Expected exactly 1 snapshot after 1st backup (got $($oneSnaps.Count))" }
    $oneSkip = @($oneSnaps | Select-Object -Skip 10)
    if ($oneSkip.Count -ne 0) { throw "Expected 0 skip results when 1 snapshot exists and RetentionCount=10" }

    # Backdate 1st snapshot slightly, then create 2nd, 3rd, and 4th snapshots with -RetentionCount 2
    Start-Sleep -Milliseconds 30
    (Get-Item -LiteralPath $oneSnaps[0].FullName -Force).CreationTimeUtc = [DateTime]::UtcNow.AddMinutes(-30)
    $b2Out = (& $bkpScript -SamAttRoot $colRoot -BackupRootDir $colBackup -DeploymentsDir $colDeploy -RetentionCount 10 -Json) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Backup_Sam_Att.ps1 (2nd snapshot under StrictMode) failed: $b2Out" }
    $twoSnaps = @(Get-ChildItem -Path $colBackup -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)
    if ($twoSnaps.Count -ne 2) { throw "Expected 2 snapshots after 2nd backup (got $($twoSnaps.Count))" }
    (Get-Item -LiteralPath $twoSnaps[0].FullName -Force).CreationTimeUtc = [DateTime]::UtcNow.AddMinutes(-20)

    Start-Sleep -Milliseconds 30
    $b3Out = (& $bkpScript -SamAttRoot $colRoot -BackupRootDir $colBackup -DeploymentsDir $colDeploy -RetentionCount 10 -Json) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Backup_Sam_Att.ps1 (3rd snapshot) failed: $b3Out" }
    $threeSnaps = @(Get-ChildItem -Path $colBackup -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)
    (Get-Item -LiteralPath $threeSnaps[0].FullName -Force).CreationTimeUtc = [DateTime]::UtcNow.AddMinutes(-10)

    Start-Sleep -Milliseconds 30
    $b4Out = (& $bkpScript -SamAttRoot $colRoot -BackupRootDir $colBackup -DeploymentsDir $colDeploy -RetentionCount 2 -Json) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Backup_Sam_Att.ps1 (4th snapshot with RetentionCount=2) failed: $b4Out" }
    $b4Obj = $b4Out | ConvertFrom-Json
    $afterPruneSnaps = @(Get-ChildItem -Path $colBackup -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)
    if ($afterPruneSnaps.Count -ne 2) {
        throw "RetentionCount=2 must prune oldest snapshots and retain exactly 2 newest (found $($afterPruneSnaps.Count))"
    }
    if ($afterPruneSnaps[0].Name -ne $b4Obj.snapshotName) {
        throw "RetentionCount=2 did not retain newest snapshot '$($b4Obj.snapshotName)'!"
    }

    # (C2) Install_Sam_Att.ps1 -FirewallRemoteAddress split safety for 0, 1, and multiple CIDRs under StrictMode
    foreach ($pair in @(
        @{ Raw = ""; Expected = 0 },
        @{ Raw = "10.2.0.0/24"; Expected = 1 },
        @{ Raw = "10.2.0.0/24, 192.168.1.0/24, 172.16.0.0/16"; Expected = 3 }
    )) {
        $parsedCidrs = @(($pair.Raw -split ",") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
        if ($parsedCidrs.Count -ne $pair.Expected) {
            throw "StrictMode CIDR collection count mismatch for '$($pair.Raw)': expected $($pair.Expected), got $($parsedCidrs.Count)"
        }
    }
    $dryInstallRoot = Join-Path $colRoot "DryInstallOnly"
    foreach ($fwArg in @("10.2.0.0/24", "10.2.0.0/24,10.3.0.0/24")) {
        & (Join-Path $WorkspaceRoot "Install_Sam_Att.ps1") -Mode FreshInstall -SamAttRoot $dryInstallRoot -BackupDir $colBackup -DeploymentsDir $colDeploy -FirewallRemoteAddress $fwArg -ConfirmDatabaseTarget -DbPassword "ColDryRunPass123" -NonInteractive -DryRun | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Install_Sam_Att.ps1 -DryRun failed under StrictMode with FirewallRemoteAddress='$fwArg'"
        }
    }

    # (C3) Stage_Build / UpdateWorker JSON array & pipeline Select-Object -Last 500 under StrictMode
    foreach ($jsonCase in @(
        @{ Raw = '{}'; Expected = 0 },
        @{ Raw = '{"pendingMigrations":null}'; Expected = 0 },
        @{ Raw = '{"pendingMigrations":[]}'; Expected = 0 },
        @{ Raw = '{"pendingMigrations":["007"]}'; Expected = 1 },
        @{ Raw = '{"pendingMigrations":["007","008"]}'; Expected = 2 }
    )) {
        $obj = $jsonCase.Raw | ConvertFrom-Json
        $hasProp = ($null -ne $obj.PSObject.Properties["pendingMigrations"]) -and ($null -ne $obj.pendingMigrations)
        $cnt = if ($hasProp) { @($obj.pendingMigrations).Count } else { 0 }
        if ($cnt -ne $jsonCase.Expected) {
            throw "StrictMode pendingMigrations count mismatch for $($jsonCase.Raw): expected $($jsonCase.Expected), got $cnt"
        }
    }
    if (@($null | Select-Object -Last 500).Count -ne 0) { throw "StrictMode null Select-Object -Last 500 failed" }
    if (@("single" | Select-Object -Last 500).Count -ne 1) { throw "StrictMode scalar Select-Object -Last 500 failed" }
    $manyList = @(1..510 | ForEach-Object { "e$_" })
    if (@($manyList | Select-Object -Last 500).Count -ne 500) { throw "StrictMode multi Select-Object -Last 500 failed" }

    # (C4) Production Artifact Mirror Exclusion: root tests/ must be excluded while backend/tests/ stays intact
    $mirrorSrc = Join-Path $ciRoot "MirrorSrc"
    $mirrorDst = Join-Path $ciRoot "MirrorDst"
    New-Item -ItemType Directory -Path (Join-Path $mirrorSrc "tests\ci"), (Join-Path $mirrorSrc "backend\tests"), (Join-Path $mirrorSrc "Tools") -Force | Out-Null
    Copy-Item -Path (Join-Path $WorkspaceRoot "package.json"), (Join-Path $WorkspaceRoot "server.ts") -Destination $mirrorSrc -Force
    Copy-Item -Path (Join-Path $WorkspaceRoot "tests\ci\Test_Reconcile_Recovery_CI.ps1") -Destination (Join-Path $mirrorSrc "tests\ci\Test_Reconcile_Recovery_CI.ps1") -Force
    [System.IO.File]::WriteAllText((Join-Path $mirrorSrc "backend\tests\unit.test.ts"), "// unit test`r`n", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $mirrorSrc "Tools\Check_Sam_Att.bat"), "@echo off`r`n", [System.Text.Encoding]::ASCII)

    Invoke-SamAttRobocopyMirror -SourceDir $mirrorSrc -DestDir $mirrorDst -Mirror -ExcludeNodeModules -FailureCode "CI_MIRROR_TEST_FAILED"
    if (Test-Path -LiteralPath (Join-Path $mirrorDst "tests")) {
        throw "PRODUCTION_EXCLUSION_FAILED: Invoke-SamAttRobocopyMirror must exclude root tests\ (CI fault-injection harness) from deployment copies!"
    }
    if (Test-Path -LiteralPath (Join-Path $mirrorDst "Tools")) {
        throw "PRODUCTION_EXCLUSION_FAILED: Invoke-SamAttRobocopyMirror must exclude root Tools\ from deployment copies!"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $mirrorDst "backend\tests\unit.test.ts") -PathType Leaf)) {
        throw "MIRROR_REGRESSION: Invoke-SamAttRobocopyMirror must preserve nested backend\tests\!"
    }
    Write-Host "[PASS] Collection Safety (0, 1, N, Retention pruning, JSON arrays, CIDRs) & Production tests/ Exclusion verified under StrictMode." -ForegroundColor Green

    # =========================================================================
    # 3. Atomic Replacement, SID-Based NTFS ACL Preservation & Recovery (5a-5e)
    # =========================================================================
    $sidAuthUsers = [System.Security.Principal.SecurityIdentifier]::new("S-1-5-11")
    $sidGuests    = [System.Security.Principal.SecurityIdentifier]::new("S-1-5-32-546")
    $fixedCreationUtc = [DateTime]::new(2025, 3, 15, 8, 30, 0, [DateTimeKind]::Utc)

    $atomicTestDir = Join-Path $ciRoot "AtomicReplaceTest"
    New-Item -ItemType Directory -Path $atomicTestDir -Force | Out-Null
    $atomicTarget = Join-Path $atomicTestDir "target-metadata.json"
    $origAtomicContent = '{"version":1,"commitSha":"' + $AuthoritativeCommit + '"}' + "`r`n"
    [System.IO.File]::WriteAllText($atomicTarget, $origAtomicContent, [System.Text.UTF8Encoding]::new($false))
    (Get-Item -LiteralPath $atomicTarget -Force).CreationTimeUtc = $fixedCreationUtc

    $aclInit = [System.IO.File]::GetAccessControl($atomicTarget)
    $aclInit.SetAccessRuleProtection($true, $true)
    $aclInit.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidAuthUsers, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow))
    $aclInit.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidGuests, [System.Security.AccessControl.FileSystemRights]::Write, [System.Security.AccessControl.AccessControlType]::Deny))
    [System.IO.File]::SetAccessControl($atomicTarget, $aclInit)
    $expectedProtectedSec = Get-SamAttFileSecuritySnapshot -Path $atomicTarget
    if (-not $expectedProtectedSec.AreAccessRuleProtected) {
        throw "Test fixture failed to configure protected DACL on $atomicTarget"
    }

    # (5a) Protected explicit Allow + Deny + Owner SID + CreationTimeUtc + orphan cleanup
    $updatedAtomicContent = '{"version":2,"commitSha":"' + $AuthoritativeCommit + '"}' + "`r`n"
    Write-SamAttAtomicUtf8File -DestinationPath $atomicTarget -Content $updatedAtomicContent
    if ([System.IO.File]::ReadAllText($atomicTarget, [System.Text.UTF8Encoding]::new($false)) -cne $updatedAtomicContent) {
        throw "Write-SamAttAtomicUtf8File failed to persist updated content"
    }
    $afterSuccessCreationUtc = (Get-Item -LiteralPath $atomicTarget -Force).CreationTimeUtc
    if ([Math]::Abs(($afterSuccessCreationUtc - $fixedCreationUtc).TotalSeconds) -gt 2.0) {
        throw "Write-SamAttAtomicUtf8File did not preserve CreationTimeUtc"
    }
    $actualProtectedSec = Get-SamAttFileSecuritySnapshot -Path $atomicTarget
    Assert-SamAttFileSecuritySnapshotEqual -Expected $expectedProtectedSec -Actual $actualProtectedSec -Context "CI protected Allow+Deny DACL test"
    $hasExplicitAllowAuth = @($actualProtectedSec.ExplicitRules | Where-Object { $_.Sid -eq "S-1-5-11" -and $_.Type -eq "Allow" }).Count -gt 0
    $hasExplicitDenyGuest = @($actualProtectedSec.ExplicitRules | Where-Object { $_.Sid -eq "S-1-5-32-546" -and $_.Type -eq "Deny" }).Count -gt 0
    if (-not $actualProtectedSec.AreAccessRuleProtected -or -not $hasExplicitAllowAuth -or -not $hasExplicitDenyGuest) {
        throw "Write-SamAttAtomicUtf8File failed to preserve protected explicit Allow+Deny NTFS ACL rules"
    }
    if (@(Get-ChildItem -LiteralPath $atomicTestDir -Force | Where-Object { $_.Name -match '\.(tmp|atomicbak)_' }).Count -gt 0) {
        throw "Write-SamAttAtomicUtf8File left orphan files after success"
    }

    # (5a-inherited) Purely inherited & inherited + explicit SID rule
    $inheritedPureTarget = Join-Path $atomicTestDir "inherited-pure.json"
    [System.IO.File]::WriteAllText($inheritedPureTarget, '{"inherited":1}' + "`r`n", [System.Text.UTF8Encoding]::new($false))
    (Get-Item -LiteralPath $inheritedPureTarget -Force).CreationTimeUtc = $fixedCreationUtc
    $expectedPureInhSec = Get-SamAttFileSecuritySnapshot -Path $inheritedPureTarget
    Write-SamAttAtomicUtf8File -DestinationPath $inheritedPureTarget -Content ('{"inherited":2}' + "`r`n")
    $actualPureInhSec = Get-SamAttFileSecuritySnapshot -Path $inheritedPureTarget
    Assert-SamAttFileSecuritySnapshotEqual -Expected $expectedPureInhSec -Actual $actualPureInhSec -Context "CI purely inherited ACL test"
    if ($actualPureInhSec.AreAccessRuleProtected -or @($actualPureInhSec.InheritedSignatures).Count -eq 0) {
        throw "Write-SamAttAtomicUtf8File broke pure inheritance"
    }

    $inheritedExplicitTarget = Join-Path $atomicTestDir "inherited-explicit.json"
    [System.IO.File]::WriteAllText($inheritedExplicitTarget, '{"inheritedExplicit":1}' + "`r`n", [System.Text.UTF8Encoding]::new($false))
    (Get-Item -LiteralPath $inheritedExplicitTarget -Force).CreationTimeUtc = $fixedCreationUtc
    $inhExpAcl = [System.IO.File]::GetAccessControl($inheritedExplicitTarget)
    $inhExpAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidAuthUsers, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow))
    [System.IO.File]::SetAccessControl($inheritedExplicitTarget, $inhExpAcl)
    $expectedInhExpSec = Get-SamAttFileSecuritySnapshot -Path $inheritedExplicitTarget
    Write-SamAttAtomicUtf8File -DestinationPath $inheritedExplicitTarget -Content ('{"inheritedExplicit":2}' + "`r`n")
    $actualInhExpSec = Get-SamAttFileSecuritySnapshot -Path $inheritedExplicitTarget
    Assert-SamAttFileSecuritySnapshotEqual -Expected $expectedInhExpSec -Actual $actualInhExpSec -Context "CI inherited+explicit ACL test"
    if ($actualInhExpSec.AreAccessRuleProtected -or @($actualInhExpSec.InheritedSignatures).Count -eq 0 -or (@($actualInhExpSec.ExplicitRules | Where-Object { $_.Sid -eq "S-1-5-11" }).Count -eq 0)) {
        throw "Write-SamAttAtomicUtf8File failed inherited+explicit ACL test"
    }

    # (5b) Exclusive lock replacement failure
    $lockStream = [System.IO.File]::Open($atomicTarget, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    $lockFailureCaught = $false
    try {
        Write-SamAttAtomicUtf8File -DestinationPath $atomicTarget -Content '{"shouldNotWrite":true}'
    } catch {
        $lockFailureCaught = $true
    } finally {
        $lockStream.Dispose()
    }
    if (-not $lockFailureCaught) { throw "Write-SamAttAtomicUtf8File must fail when destination is exclusively locked" }
    if ([System.IO.File]::ReadAllText($atomicTarget, [System.Text.UTF8Encoding]::new($false)) -cne $updatedAtomicContent) {
        throw "Failed atomic write corrupted destination content"
    }
    Assert-SamAttFileSecuritySnapshotEqual -Expected $expectedProtectedSec -Actual (Get-SamAttFileSecuritySnapshot -Path $atomicTarget) -Context "exclusive lock preservation"
    if (@(Get-ChildItem -LiteralPath $atomicTestDir -Force | Where-Object { $_.Name -match '\.(tmp|atomicbak)_' }).Count -gt 0) {
        throw "Write-SamAttAtomicUtf8File left orphan files after lock failure"
    }

    # (5c) Post-replace failure recovery via isolated hook
    $simFailCaught = $false
    try {
        Write-SamAttAtomicUtf8File -DestinationPath $atomicTarget -Content '{"faultInjected":true}' -CiCheckpointHook {
            param($phase, $target)
            if ($phase -eq "AtomicPostReplace") {
                throw "SIMULATED_ATOMIC_REPLACE_FAILURE: Post-replace verification fault injected."
            }
        }
    } catch {
        if ($_.Exception.Message -match "SIMULATED_ATOMIC_REPLACE_FAILURE") { $simFailCaught = $true }
    }
    if (-not $simFailCaught) { throw "Expected SIMULATED_ATOMIC_REPLACE_FAILURE" }
    if ([System.IO.File]::ReadAllText($atomicTarget, [System.Text.UTF8Encoding]::new($false)) -cne $updatedAtomicContent) {
        throw "Write-SamAttAtomicUtf8File failed to recover original content"
    }
    Assert-SamAttFileSecuritySnapshotEqual -Expected $expectedProtectedSec -Actual (Get-SamAttFileSecuritySnapshot -Path $atomicTarget) -Context "post-replace recovery ACL"
    if (@(Get-ChildItem -LiteralPath $atomicTestDir -Force | Where-Object { $_.Name -match '\.(tmp|atomicbak)_' }).Count -gt 0) {
        throw "Write-SamAttAtomicUtf8File left orphan files after recovery"
    }

    # (5d) ACL restoration failure via isolated hook
    $aclFailCaught = $false
    try {
        Write-SamAttAtomicUtf8File -DestinationPath $atomicTarget -Content '{"aclFailInjected":true}' -CiCheckpointHook {
            param($phase, $target)
            if ($phase -eq "AtomicBeforeAclRestore") {
                throw "ATOMIC_ACL_RESTORATION_FAILED: Simulated ACL restoration failure injected."
            }
        }
    } catch {
        if ($_.Exception.Message -match "ATOMIC_ACL_RESTORATION_FAILED") { $aclFailCaught = $true }
    }
    if (-not $aclFailCaught) { throw "Expected ATOMIC_ACL_RESTORATION_FAILED" }
    if ([System.IO.File]::ReadAllText($atomicTarget, [System.Text.UTF8Encoding]::new($false)) -cne $updatedAtomicContent) {
        throw "ACL restoration failure corrupted destination content"
    }
    Assert-SamAttFileSecuritySnapshotEqual -Expected $expectedProtectedSec -Actual (Get-SamAttFileSecuritySnapshot -Path $atomicTarget) -Context "ACL restoration recovery"
    if (@(Get-ChildItem -LiteralPath $atomicTestDir -Force | Where-Object { $_.Name -match '\.(tmp|atomicbak)_' }).Count -gt 0) {
        throw "Write-SamAttAtomicUtf8File left orphan files after ACL recovery"
    }

    # (5e) Unrecoverable atomic recovery retains .atomicbak_*
    $unrecTarget = Join-Path $atomicTestDir "unrecoverable-target.json"
    $unrecOrigContent = '{"unrecoverableOrig":true}' + "`r`n"
    [System.IO.File]::WriteAllText($unrecTarget, $unrecOrigContent, [System.Text.UTF8Encoding]::new($false))
    $unrecAcl = [System.IO.File]::GetAccessControl($unrecTarget)
    $unrecAcl.SetAccessRuleProtection($true, $true)
    $unrecAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidAuthUsers, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow))
    [System.IO.File]::SetAccessControl($unrecTarget, $unrecAcl)
    $unrecCaught = $false
    $unrecErrMsg = ""
    try {
        Write-SamAttAtomicUtf8File -DestinationPath $unrecTarget -Content '{"newUnrec":true}' -CiCheckpointHook {
            param($phase, $target)
            if ($phase -eq "AtomicPostReplace") {
                throw "SIMULATED_ATOMIC_REPLACE_FAILURE: Post-replace fault injected."
            } elseif ($phase -eq "AtomicRecoveryRestore") {
                throw "SIMULATED_RECOVERY_FAILURE: Injected unrecoverable recovery failure."
            }
        }
    } catch {
        $unrecErrMsg = [string]$_.Exception.Message
        if ($unrecErrMsg -match "ATOMIC_RECOVERY_FAILED") { $unrecCaught = $true }
    }
    if (-not $unrecCaught) { throw "Expected ATOMIC_RECOVERY_FAILED (got: $unrecErrMsg)" }
    $retainedArtifacts = @(Get-ChildItem -LiteralPath $atomicTestDir -Force | Where-Object { $_.Name -like 'unrecoverable-target.json.atomicbak_*' })
    if ($retainedArtifacts.Count -ne 1) {
        throw "Unrecoverable failure must retain exactly 1 .atomicbak_* artifact (found $($retainedArtifacts.Count))"
    }
    if ([System.IO.File]::ReadAllText($retainedArtifacts[0].FullName, [System.Text.UTF8Encoding]::new($false)) -cne $unrecOrigContent) {
        throw "Retained .atomicbak_* artifact does not contain original file content!"
    }
    $retainedArtifacts | Remove-Item -Force
    Write-Host "[PASS] Atomic Replacement ACL/Owner/Timestamp Preservation & Recovery (5a-5e) verified." -ForegroundColor Green

    # =========================================================================
    # 4. Transaction Recovery Audit Suite Scenarios A-H (Isolated HF17TxTest)
    # =========================================================================
    $hf17Root   = Join-Path $ciRoot "HF17TxTest"
    $hf17App    = Join-Path $hf17Root "App"
    $hf17Cfg    = Join-Path $hf17Root "Config"
    $hf17Backup = Join-Path $hf17Root "Backups"
    $hf17Deploy = Join-Path $hf17Root "Deployments"
    $hf17Policy = Join-Path $hf17Deploy "approved-releases.json"
    New-Item -ItemType Directory -Path $hf17App, $hf17Cfg, $hf17Backup, $hf17Deploy -Force | Out-Null
    Copy-Item -Path (Join-Path $WorkspaceRoot "package.json"), (Join-Path $WorkspaceRoot "server.ts") -Destination $hf17App -Force
    Set-Content -LiteralPath (Join-Path $hf17Cfg ".env") -Value 'SAM_ATT_DB_PASSWORD="HF17#Secret$2026"' -Encoding ASCII

    $hf17PolicyObj = [ordered]@{
        schemaVersion     = 1
        autoUpdate        = $false
        allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
        allowedBranch     = "main"
        updatedAt         = "2026-12-03T00:00:00.000Z"
        approvedReleases  = @(
            [ordered]@{
                id               = $AuthoritativeReleaseId
                version          = "2.0.0"
                releaseTag       = "v2.0.0-hf12"
                commitSha        = $AuthoritativeCommit
                artifactSha256   = ("d" * 64)
                minSchemaVersion = "006"
                publishedAt      = "2026-12-01T00:00:00.000Z"
                provenance       = "github-actions:hf12"
                notesThai        = "HF12 Approved Rollback Release"
                rollbackAllowed  = $true
            }
        )
    }
    [System.IO.File]::WriteAllText($hf17Policy, (($hf17PolicyObj | ConvertTo-Json -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $hf17App "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.0.0","releaseId":"' + $AuthoritativeReleaseId + '","commitSha":"' + $AuthoritativeCommit + '"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))

    $hf17BkpOut = (& $bkpScript -SamAttRoot $hf17Root -BackupRootDir $hf17Backup -DeploymentsDir $hf17Deploy -Json) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "HF17 fixture Backup_Sam_Att.ps1 failed: $hf17BkpOut" }
    $hf17BkpObj  = $hf17BkpOut | ConvertFrom-Json
    $hf17SnapDir = Join-Path $hf17Backup $hf17BkpObj.snapshotName
    $hf17ManFile = Join-Path $hf17SnapDir "backup-manifest.json"
    $hf17ManSha  = "$hf17ManFile.sha256"
    $hf17LkgFile = Join-Path $hf17Backup "last_known_good.json"
    $hf17LkgSha  = "$hf17LkgFile.sha256"
    $hf17Audit   = Join-Path $hf17Deploy "logs\backup_reconciliation_audit.log"

    $hf17StageDir = Join-Path $hf17Deploy "staging\$AuthoritativeReleaseId"
    New-Item -ItemType Directory -Path $hf17StageDir -Force | Out-Null
    $hf17SvFile = Join-Path $hf17StageDir "staged-verification.json"
    [System.IO.File]::WriteAllText($hf17SvFile, ('{"approvedReleaseId":"' + $AuthoritativeReleaseId + '","commitSha":"' + $AuthoritativeCommit + '","verifiedAt":"2026-12-01T00:00:00.000Z"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText("$hf17SvFile.sha256", ((Get-FileHash -LiteralPath $hf17SvFile -Algorithm SHA256).Hash.ToLowerInvariant() + "`r`n"), [System.Text.Encoding]::ASCII)

    $hf17ManObj = [System.IO.File]::ReadAllText($hf17ManFile, [System.Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
    $hf17ManObj.commitSha  = $StaleGitCommit
    $hf17ManObj.commitHash = $StaleGitCommit
    [System.IO.File]::WriteAllText($hf17ManFile, (($hf17ManObj | ConvertTo-Json -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    $hf17OrigManHash = (Get-FileHash -LiteralPath $hf17ManFile -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText($hf17ManSha, ($hf17OrigManHash + "`r`n"), [System.Text.Encoding]::ASCII)

    $hf17OrigLkgObj = [ordered]@{ snapshotName = $hf17BkpObj.snapshotName; snapshotDir = $hf17SnapDir; version = "2.0.0"; commitHash = $StaleGitCommit; updatedAt = "2026-12-01T00:00:00.000Z" }
    [System.IO.File]::WriteAllText($hf17LkgFile, (($hf17OrigLkgObj | ConvertTo-Json -Depth 4) + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    Remove-Item -LiteralPath $hf17LkgSha -Force -ErrorAction SilentlyContinue

    foreach ($metaTarget in @($hf17ManFile, $hf17ManSha, $hf17LkgFile)) {
        (Get-Item -LiteralPath $metaTarget -Force).CreationTimeUtc = $fixedCreationUtc
        $metaAcl = [System.IO.File]::GetAccessControl($metaTarget)
        $metaAcl.SetAccessRuleProtection($true, $true)
        $metaAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidAuthUsers, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow))
        $metaAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidGuests, [System.Security.AccessControl.FileSystemRights]::Write, [System.Security.AccessControl.AccessControlType]::Deny))
        [System.IO.File]::SetAccessControl($metaTarget, $metaAcl)
    }

    $hf17Baseline = [ordered]@{
        ManBytes = [System.IO.File]::ReadAllText($hf17ManFile, [System.Text.UTF8Encoding]::new($false))
        ManHash  = (Get-FileHash -LiteralPath $hf17ManFile -Algorithm SHA256).Hash.ToLowerInvariant()
        ManSec   = Get-SamAttFileSecuritySnapshot -Path $hf17ManFile
        ManCt    = (Get-Item -LiteralPath $hf17ManFile -Force).CreationTimeUtc
        ShaBytes = [System.IO.File]::ReadAllText($hf17ManSha, [System.Text.Encoding]::ASCII)
        ShaHash  = (Get-FileHash -LiteralPath $hf17ManSha -Algorithm SHA256).Hash.ToLowerInvariant()
        ShaSec   = Get-SamAttFileSecuritySnapshot -Path $hf17ManSha
        ShaCt    = (Get-Item -LiteralPath $hf17ManSha -Force).CreationTimeUtc
        LkgBytes = [System.IO.File]::ReadAllText($hf17LkgFile, [System.Text.UTF8Encoding]::new($false))
        LkgHash  = (Get-FileHash -LiteralPath $hf17LkgFile -Algorithm SHA256).Hash.ToLowerInvariant()
        LkgSec   = Get-SamAttFileSecuritySnapshot -Path $hf17LkgFile
        LkgCt    = (Get-Item -LiteralPath $hf17LkgFile -Force).CreationTimeUtc
    }

    $assertHf17BaselineUnchanged = {
        param([string]$Ctx, [bool]$AllowLkgShaPresent = $false)
        if ([System.IO.File]::ReadAllText($hf17ManFile, [System.Text.UTF8Encoding]::new($false)) -cne $hf17Baseline.ManBytes) { throw "${Ctx}: backup-manifest.json bytes changed!" }
        if ((Get-FileHash -LiteralPath $hf17ManFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hf17Baseline.ManHash) { throw "${Ctx}: backup-manifest.json hash changed!" }
        Assert-SamAttFileSecuritySnapshotEqual -Expected $hf17Baseline.ManSec -Actual (Get-SamAttFileSecuritySnapshot -Path $hf17ManFile) -Context "$Ctx manifest ACL"
        if ([Math]::Abs(((Get-Item -LiteralPath $hf17ManFile -Force).CreationTimeUtc - $hf17Baseline.ManCt).TotalSeconds) -gt 2.0) { throw "${Ctx}: manifest CreationTimeUtc changed!" }

        if ([System.IO.File]::ReadAllText($hf17ManSha, [System.Text.Encoding]::ASCII) -cne $hf17Baseline.ShaBytes) { throw "${Ctx}: backup-manifest.json.sha256 bytes changed!" }
        if ((Get-FileHash -LiteralPath $hf17ManSha -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hf17Baseline.ShaHash) { throw "${Ctx}: backup-manifest.json.sha256 hash changed!" }
        Assert-SamAttFileSecuritySnapshotEqual -Expected $hf17Baseline.ShaSec -Actual (Get-SamAttFileSecuritySnapshot -Path $hf17ManSha) -Context "$Ctx manifestSha ACL"
        if ([Math]::Abs(((Get-Item -LiteralPath $hf17ManSha -Force).CreationTimeUtc - $hf17Baseline.ShaCt).TotalSeconds) -gt 2.0) { throw "${Ctx}: manifestSha CreationTimeUtc changed!" }

        if ([System.IO.File]::ReadAllText($hf17LkgFile, [System.Text.UTF8Encoding]::new($false)) -cne $hf17Baseline.LkgBytes) { throw "${Ctx}: last_known_good.json bytes changed!" }
        if ((Get-FileHash -LiteralPath $hf17LkgFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hf17Baseline.LkgHash) { throw "${Ctx}: last_known_good.json hash changed!" }
        Assert-SamAttFileSecuritySnapshotEqual -Expected $hf17Baseline.LkgSec -Actual (Get-SamAttFileSecuritySnapshot -Path $hf17LkgFile) -Context "$Ctx LKG ACL"
        if ([Math]::Abs(((Get-Item -LiteralPath $hf17LkgFile -Force).CreationTimeUtc - $hf17Baseline.LkgCt).TotalSeconds) -gt 2.0) { throw "${Ctx}: LKG CreationTimeUtc changed!" }

        if ((-not $AllowLkgShaPresent) -and (Test-Path -LiteralPath $hf17LkgSha -PathType Leaf)) {
            throw "${Ctx}: originally absent last_known_good.json.sha256 remained on disk!"
        }
        if (Test-Path -LiteralPath (Join-Path $hf17Deploy "lifecycle.lock")) {
            throw "${Ctx}: lifecycle.lock remained behind!"
        }
        if (@(Get-ChildItem -LiteralPath $hf17SnapDir -Force | Where-Object { $_.Name -match '\.(tmp|atomicbak)_' }).Count -gt 0) {
            throw "${Ctx}: orphan temp/atomicbak files left in snapshot dir!"
        }
        if (@(Get-ChildItem -LiteralPath $hf17Backup -Force | Where-Object { $_.Name -match '\.(tmp|atomicbak)_' }).Count -gt 0) {
            throw "${Ctx}: orphan temp/atomicbak files left in backup dir!"
        }
    }

    # (Scenario A) Real Pre-Validation FileShare.None Lock Failure via real CLI script
    $preLockStream = [System.IO.File]::Open($hf17ManSha, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    $preValErrRecord = $null
    try {
        & $reconcileScriptPath -SamAttRoot $hf17Root -BackupRootDir $hf17Backup -DeploymentsDir $hf17Deploy -SnapshotDir $hf17SnapDir -ApprovedReleasesPath $hf17Policy -AuditLogPath $hf17Audit -Apply -ConfirmReconciliation "RECONCILE_BACKUP_METADATA" -NonInteractive | Out-Null
    } catch {
        $preValErrRecord = $_
    } finally {
        $preLockStream.Dispose()
    }
    if ($null -eq $preValErrRecord) { throw "Scenario A: Expected pre-validation IOException when backup-manifest.json.sha256 is exclusively locked!" }
    $preValMsg   = [string]$preValErrRecord.Exception.Message
    $preValFqid  = [string]$preValErrRecord.FullyQualifiedErrorId
    $preValStack = [string]$preValErrRecord.ScriptStackTrace
    Write-Host "[DIAG Scenario A] Exception='$preValMsg' | FullyQualifiedErrorId='$preValFqid' | Stack='$preValStack'" -ForegroundColor Cyan
    if (($preValMsg -match 'RECONCILIATION_WRITE_FAILED') -or (($preValMsg -notmatch 'being used by another process') -and ($preValFqid -notmatch 'MethodInvocationException'))) {
        throw "Scenario A: Expected pre-validation file-in-use IOException/MethodInvocationException before write phase (got Msg='$preValMsg', FQID='$preValFqid')"
    }
    if (@(Get-ChildItem -LiteralPath $hf17SnapDir -Directory -Filter "reconciliation_originals_*" -Force).Count -ne 0) {
        throw "Scenario A: Pre-validation read failure must fail BEFORE creating reconciliation_originals_*!"
    }
    & $assertHf17BaselineUnchanged "Scenario A (pre-validation lock)" $false

    $invokeReconcileWithHook = {
        param([scriptblock]$Hook)
        Invoke-SamAttBackupReconciliation `
            -SamAttRoot $hf17Root `
            -BackupRootDir $hf17Backup `
            -DeploymentsDir $hf17Deploy `
            -SnapshotDir $hf17SnapDir `
            -ApprovedReleasesPath $hf17Policy `
            -AuditLogPath $hf17Audit `
            -Apply `
            -ConfirmReconciliation "RECONCILE_BACKUP_METADATA" `
            -NonInteractive `
            -ModuleRootDir $WorkspaceRoot `
            -CiCheckpointHook $Hook
    }

    # (Scenario B) Original metadata preservation failure
    $origFailMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "OriginalPreservation" -and $target.EndsWith("backup-manifest.json.sha256")) {
                throw "Injected preservation IO error."
            }
        } | Out-Null
    } catch {
        $origFailMsg = [string]$_.Exception.Message
    }
    if ($origFailMsg -notmatch 'ORIGINALS_PRESERVATION_FAILED') {
        throw "Scenario B: Expected ORIGINALS_PRESERVATION_FAILED (got: $origFailMsg)"
    }
    & $assertHf17BaselineUnchanged "Scenario B (original preservation failure)" $false

    # (Scenario C) Atomic replacement pre-mutation failure
    $preMutMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "AtomicPreReplace") {
                throw "ATOMIC_REPLACE_PRE_MUTATION_FAULT: Injected fault before replacing '$target'."
            }
        } | Out-Null
    } catch {
        $preMutMsg = [string]$_.Exception.Message
    }
    if ($preMutMsg -notmatch 'RECONCILIATION_WRITE_FAILED.*RecoveryStatus=VERIFIED_ROLLBACK.*ATOMIC_REPLACE_PRE_MUTATION_FAULT') {
        throw "Scenario C: Expected RECONCILIATION_WRITE_FAILED + VERIFIED_ROLLBACK + ATOMIC_REPLACE_PRE_MUTATION_FAULT (got: $preMutMsg)"
    }
    & $assertHf17BaselineUnchanged "Scenario C (atomic pre-mutation failure)" $false

    # (Scenario D) Failure AFTER backup-manifest.json replacement BEFORE backup-manifest.json.sha256 replacement
    $afterManMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "AfterManifestBeforeSha256") {
                throw "SIMULATED_SHA256_REPLACE_FAILURE: Injected fault after manifest replacement but before SHA-256 replacement."
            }
        } | Out-Null
    } catch {
        $afterManMsg = [string]$_.Exception.Message
    }
    if ($afterManMsg -notmatch 'RECONCILIATION_WRITE_FAILED.*RecoveryStatus=VERIFIED_ROLLBACK.*Restored=\[manifest\].*SIMULATED_SHA256_REPLACE_FAILURE') {
        throw "Scenario D: Expected RECONCILIATION_WRITE_FAILED + VERIFIED_ROLLBACK + Restored=[manifest] (got: $afterManMsg)"
    }
    & $assertHf17BaselineUnchanged "Scenario D (after manifest before sha256)" $false

    # (Scenario E1) Failure during Last Known Good update on legacy LKG (originally-absent .sha256)
    $lkgFailMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "DuringLastKnownGood") {
                throw "SIMULATED_LKG_REPLACE_FAILURE: Injected fault after LKG update before LKG SHA-256 update."
            }
        } | Out-Null
    } catch {
        $lkgFailMsg = [string]$_.Exception.Message
    }
    if ($lkgFailMsg -notmatch 'RECONCILIATION_WRITE_FAILED.*RecoveryStatus=VERIFIED_ROLLBACK.*SIMULATED_LKG_REPLACE_FAILURE') {
        throw "Scenario E1: Expected RECONCILIATION_WRITE_FAILED + VERIFIED_ROLLBACK + SIMULATED_LKG_REPLACE_FAILURE (got: $lkgFailMsg)"
    }
    & $assertHf17BaselineUnchanged "Scenario E1 (legacy LKG without sidecar)" $false

    # (Scenario F1) Post-write verification failure on legacy LKG MUST also delete newly-created last_known_good.json.sha256
    $postVerifyMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "PostWriteVerification") {
                throw "Post-write strict verification fault injected."
            }
        } | Out-Null
    } catch {
        $postVerifyMsg = [string]$_.Exception.Message
    }
    if ($postVerifyMsg -notmatch 'RECONCILIATION_POST_VERIFY_FAILED.*RecoveryStatus=VERIFIED_ROLLBACK.*Removed=\[lkgSha\]') {
        throw "Scenario F1: Expected RECONCILIATION_POST_VERIFY_FAILED + VERIFIED_ROLLBACK + Removed=[lkgSha] (got: $postVerifyMsg)"
    }
    & $assertHf17BaselineUnchanged "Scenario F1 (post-write verify failure + absent lkgSha cleanup)" $false

    # (Scenario F2) Audit log write failure MUST roll back ALL metadata + absent lkgSha & write zero audit entries
    $auditFailMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "AuditLogWrite") {
                throw "Injected failure writing backup_reconciliation_audit.log."
            }
        } | Out-Null
    } catch {
        $auditFailMsg = [string]$_.Exception.Message
    }
    if ($auditFailMsg -notmatch 'RECONCILIATION_AUDIT_LOG_FAILED.*RecoveryStatus=VERIFIED_ROLLBACK.*Removed=\[lkgSha\]') {
        throw "Scenario F2: Expected RECONCILIATION_AUDIT_LOG_FAILED + VERIFIED_ROLLBACK + Removed=[lkgSha] (got: $auditFailMsg)"
    }
    if (Test-Path -LiteralPath $hf17Audit -PathType Leaf) {
        throw "Scenario F2: audit log must not exist after AuditLogWrite rollback!"
    }
    & $assertHf17BaselineUnchanged "Scenario F2 (audit log write failure rollback)" $false

    # (Scenario E2) Repeat DuringLastKnownGood with pre-existing protected last_known_good.json.sha256 sidecar
    $hf17OrigLkgShaBytes = ($hf17Baseline.LkgHash + "`r`n")
    [System.IO.File]::WriteAllText($hf17LkgSha, $hf17OrigLkgShaBytes, [System.Text.Encoding]::ASCII)
    (Get-Item -LiteralPath $hf17LkgSha -Force).CreationTimeUtc = $fixedCreationUtc
    $lkgShaAcl = [System.IO.File]::GetAccessControl($hf17LkgSha)
    $lkgShaAcl.SetAccessRuleProtection($true, $true)
    $lkgShaAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidAuthUsers, [System.Security.AccessControl.FileSystemRights]::Read, [System.Security.AccessControl.AccessControlType]::Allow))
    $lkgShaAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sidGuests, [System.Security.AccessControl.FileSystemRights]::Write, [System.Security.AccessControl.AccessControlType]::Deny))
    [System.IO.File]::SetAccessControl($hf17LkgSha, $lkgShaAcl)
    $hf17OrigLkgShaSec = Get-SamAttFileSecuritySnapshot -Path $hf17LkgSha

    $e2Msg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "DuringLastKnownGood") {
                throw "SIMULATED_LKG_REPLACE_FAILURE: Injected canonical LKG sidecar update fault."
            }
        } | Out-Null
    } catch {
        $e2Msg = [string]$_.Exception.Message
    }
    if ($e2Msg -notmatch 'RECONCILIATION_WRITE_FAILED.*RecoveryStatus=VERIFIED_ROLLBACK') {
        throw "Scenario E2: Expected RECONCILIATION_WRITE_FAILED + VERIFIED_ROLLBACK with canonical LKG sidecar (got: $e2Msg)"
    }
    & $assertHf17BaselineUnchanged "Scenario E2 (canonical LKG with sidecar)" $true
    if ([System.IO.File]::ReadAllText($hf17LkgSha, [System.Text.Encoding]::ASCII) -cne $hf17OrigLkgShaBytes) {
        throw "Scenario E2: pre-existing last_known_good.json.sha256 bytes altered!"
    }
    Assert-SamAttFileSecuritySnapshotEqual -Expected $hf17OrigLkgShaSec -Actual (Get-SamAttFileSecuritySnapshot -Path $hf17LkgSha) -Context "Scenario E2 lkgSha ACL"

    # (Scenario G) Unrecoverable transaction recovery failure retains reconciliation_originals_* AND still releases lifecycle.lock
    Get-ChildItem -LiteralPath $hf17SnapDir -Directory -Filter "reconciliation_originals_*" -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    $unrecTxMsg = ""
    try {
        & $invokeReconcileWithHook {
            param($phase, $target)
            if ($phase -eq "AfterManifestBeforeSha256") {
                throw "SIMULATED_SHA256_REPLACE_FAILURE: Primary fault."
            } elseif ($phase -eq "RecoveryRestoration") {
                throw "Injected unrecoverable transaction recovery failure."
            }
        } | Out-Null
    } catch {
        $unrecTxMsg = [string]$_.Exception.Message
    }
    if (($unrecTxMsg -notmatch 'RECONCILIATION_ROLLBACK_FAILED') -or ($unrecTxMsg -notmatch 'RECOVERY_FAILED_ARTIFACTS_RETAINED')) {
        throw "Scenario G: Expected RECONCILIATION_ROLLBACK_FAILED + RECOVERY_FAILED_ARTIFACTS_RETAINED (got: $unrecTxMsg)"
    }
    if (Test-Path -LiteralPath (Join-Path $hf17Deploy "lifecycle.lock")) {
        throw "Scenario G: lifecycle.lock MUST still be released even after unrecoverable recovery failure!"
    }
    $retainedOrigDirs = @(Get-ChildItem -LiteralPath $hf17SnapDir -Directory -Filter "reconciliation_originals_*" -Force | Sort-Object Name -Descending)
    if ($retainedOrigDirs.Count -ne 1) {
        throw "Scenario G: Unrecoverable recovery failure must retain exactly 1 reconciliation_originals_* dir (found $($retainedOrigDirs.Count))!"
    }
    $latestOrigBak = Join-Path $retainedOrigDirs[0].FullName "backup-manifest.json"
    if ((-not (Test-Path -LiteralPath $latestOrigBak -PathType Leaf)) -or ([System.IO.File]::ReadAllText($latestOrigBak, [System.Text.UTF8Encoding]::new($false)) -cne $hf17Baseline.ManBytes)) {
        throw "Scenario G: Retained reconciliation_originals_*\backup-manifest.json missing or corrupted!"
    }
    [System.IO.File]::WriteAllText($hf17ManFile, $hf17Baseline.ManBytes, [System.Text.UTF8Encoding]::new($false))
    (Get-Item -LiteralPath $hf17ManFile -Force).CreationTimeUtc = $hf17Baseline.ManCt
    Set-SamAttFileSecuritySnapshot -Path $hf17ManFile -Snapshot $hf17Baseline.ManSec

    # (Scenario H) Live lifecycle.lock contention via real CLI + clean end-to-end Reconcile -Apply
    $preHOrigCount = @(Get-ChildItem -LiteralPath $hf17SnapDir -Directory -Filter "reconciliation_originals_*" -Force).Count
    $extLock = Acquire-AtomicLifecycleLock -Path (Join-Path $hf17Deploy "lifecycle.lock") -Operation "ExternalLockHolder"
    $contendedReconcileBlocked = $false
    try {
        & $reconcileScriptPath -SamAttRoot $hf17Root -BackupRootDir $hf17Backup -DeploymentsDir $hf17Deploy -SnapshotDir $hf17SnapDir -ApprovedReleasesPath $hf17Policy -AuditLogPath $hf17Audit -Apply -ConfirmReconciliation "RECONCILE_BACKUP_METADATA" -NonInteractive | Out-Null
    } catch {
        if ($_.Exception.Message -match "LIFECYCLE_LOCK_ACTIVE") { $contendedReconcileBlocked = $true }
    } finally {
        Release-AtomicLifecycleLock -LockHandle $extLock
    }
    if (-not $contendedReconcileBlocked) {
        throw "Scenario H: Reconcile_BackupMetadata_Sam_Att.ps1 -Apply must block with LIFECYCLE_LOCK_ACTIVE"
    }
    $postHOrigCount = @(Get-ChildItem -LiteralPath $hf17SnapDir -Directory -Filter "reconciliation_originals_*" -Force).Count
    if ($postHOrigCount -ne $preHOrigCount) {
        throw "Scenario H: Lock contention must block BEFORE creating any reconciliation_originals_* directory!"
    }
    & $assertHf17BaselineUnchanged "Scenario H (lifecycle lock contention)" $true

    $cleanApplyOut = (& $reconcileScriptPath -SamAttRoot $hf17Root -BackupRootDir $hf17Backup -DeploymentsDir $hf17Deploy -SnapshotDir $hf17SnapDir -ApprovedReleasesPath $hf17Policy -AuditLogPath $hf17Audit -Apply -ConfirmReconciliation "RECONCILE_BACKUP_METADATA" -NonInteractive -Json) | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Scenario H clean Reconcile -Apply failed: $cleanApplyOut" }
    if (-not (Test-Path -LiteralPath $hf17Audit -PathType Leaf)) {
        throw "Clean HF17 Reconcile -Apply did not append audit log!"
    }
    Write-Host "[PASS] Transactional Reconciliation Audit Scenarios A-H verified on isolated CI fixture." -ForegroundColor Green
    exit 0
} finally {
    Set-StrictMode -Off
    foreach ($tmpCleanup in @($ciRoot, $tempNoPrefix, $tempNoMarker, $tempWrongMarker, $tempWithProdArtifact, $tempJunctionTarget, $customProdSim)) {
        if (-not [string]::IsNullOrWhiteSpace($tmpCleanup) -and (Test-Path -LiteralPath $tmpCleanup)) {
            Remove-Item -LiteralPath $tmpCleanup -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
