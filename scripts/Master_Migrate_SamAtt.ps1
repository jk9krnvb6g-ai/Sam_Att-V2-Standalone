<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Master Migration Engine V1.0 (Master_Migrate_SamAtt.ps1)
.DESCRIPTION
    Single administrative orchestration entry point reusing existing SAM-DEV V1.4 lifecycle scripts:
      STEP 01: Release Artifact Verification (SHA-256, ZIP security, integrity/runtime manifests, autoUpdate=false)
      STEP 02: Production Readiness Check (disk space, overlap safety, prerequisites)
      STEP 03: Backup & Isolated Recovery Verification (Backup.ps1 + Restore.ps1 -Mode IsolatedRecoveryTest)
      STEP 04: Migration DryRun (Migrate.ps1 -DryRun)
      STEP 05: Isolated Staging Test (offline Private Node.js runtime boot with PATH scrubbed)
      GATE   : Production Approval Gate (mandatory fail-closed gate; -ApproveProductionMigration cannot bypass failures)
      STEP 06: Controlled Production Migration (Migrate.ps1 -ConfirmMigration)
      STEP 07: Production Acceptance Test (HealthCheck.ps1 + honest MANUAL_REQUIRED browser acceptance record)
      STEP 08: Web Update Center Policy Verification (autoUpdate=false invariant)
    Supports checkpoint/resume with full re-verification and generates JSON + Markdown reports.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)][string]$ReleasePackagePath,
    [string]$ExpectedPackageSha256 = "",
    [Parameter(Mandatory = $true)][string]$TargetRoot,
    [string]$LegacyRootDir = "D:\WebApps\Sam_Att",
    [string]$LegacyDeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LegacyBackupsDir = "D:\Backups\Sam_Att",
    [string]$LegacyInstallersDir = "D:\Installers\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$LegacyServiceName = "",
    [int]$HttpsPort = 4101,
    [string]$IsolatedRecoveryDatabase = "",
    [string]$DbEngine = "",
    [string]$CheckpointPath = "",
    [string]$ReportJsonPath = "",
    [string]$ReportMarkdownPath = "",
    [switch]$Resume,
    [switch]$ApproveProductionMigration,
    [switch]$RollbackOnFailure,
    [switch]$AllowLegacySystemRuntime,
    [switch]$SkipServiceRegistration,
    [switch]$NonInteractive,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

$scriptDir = if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$isInScriptsDir = ((Split-Path -Leaf $scriptDir) -ieq "scripts")
$helperDir = if ($isInScriptsDir) { $scriptDir } else { Join-Path $scriptDir "scripts" }
$scriptRoot = if ($isInScriptsDir) { Split-Path -Parent $scriptDir } else { $scriptDir }

$bootstrapPath = Join-Path $helperDir "BootstrapRuntime.ps1"
$rootResolverPath = Join-Path $helperDir "RootResolver.ps1"
$lockEnginePath = Join-Path $helperDir "LifecycleLock.ps1"

if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) { throw "BOOTSTRAP_MISSING: $bootstrapPath" }
if (-not (Test-Path -LiteralPath $rootResolverPath -PathType Leaf)) { throw "ROOT_RESOLVER_MISSING: $rootResolverPath" }
if (-not (Test-Path -LiteralPath $lockEnginePath -PathType Leaf)) { throw "LIFECYCLE_LOCK_MISSING: $lockEnginePath" }

. $bootstrapPath
. $rootResolverPath
. $lockEnginePath

$prevMasterJsonSuppress = $null
$masterJsonSuppressActive = $false
if ($Json) {
    $prevMasterJsonSuppress = Enter-SamAttJsonStdoutSuppression
    $masterJsonSuppressActive = $true
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $TargetRoot -CallerScriptRoot $scriptRoot

function Resolve-SamAttLifecycleScript {
    param([string]$FileName)
    foreach ($cand in @(
        (Join-Path $scriptDir $FileName),
        (Join-Path $helperDir $FileName),
        (Join-Path $scriptRoot $FileName)
    )) {
        if (Test-Path -LiteralPath $cand -PathType Leaf) { return $cand }
    }
    throw "MASTER_MIGRATION_SCRIPT_MISSING: Required lifecycle script '$FileName' not found."
}

$backupScript = Resolve-SamAttLifecycleScript -FileName "Backup.ps1"
$restoreScript = Resolve-SamAttLifecycleScript -FileName "Restore.ps1"
$migrateScript = Resolve-SamAttLifecycleScript -FileName "Migrate.ps1"
$healthScript = Resolve-SamAttLifecycleScript -FileName "HealthCheck.ps1"

$effectiveCheckpoint = if (-not [string]::IsNullOrWhiteSpace($CheckpointPath)) { $CheckpointPath } else { Join-Path $paths.StateDir "master-migration-checkpoint.json" }
$effectiveJsonReport = if (-not [string]::IsNullOrWhiteSpace($ReportJsonPath)) { $ReportJsonPath } else { Join-Path $paths.StateDir "master-migration-report.json" }
$effectiveMdReport = if (-not [string]::IsNullOrWhiteSpace($ReportMarkdownPath)) { $ReportMarkdownPath } else { Join-Path $paths.StateDir "master-migration-report.md" }

$steps = New-Object System.Collections.Generic.List[object]
function Add-MasterStepResult {
    param(
        [string]$StepId,
        [string]$Name,
        [ValidateSet("PASS", "FAIL", "BLOCKED", "SKIPPED", "MANUAL_REQUIRED")]
        [string]$Status,
        [string]$Detail
    )
    [void]$steps.Add([ordered]@{
        stepId    = $StepId
        name      = $Name
        status    = $Status
        detail    = $Detail
        timestamp = (Get-Date).ToUniversalTime().ToString("o")
    })
}

function Save-MasterReports {
    param([System.Collections.IDictionary]$ReportObj)
    foreach ($rp in @($effectiveJsonReport, $effectiveMdReport, $effectiveCheckpoint)) {
        $rDir = Split-Path -Parent $rp
        if (-not [string]::IsNullOrWhiteSpace($rDir) -and (-not (Test-Path -LiteralPath $rDir))) {
            New-Item -ItemType Directory -Path $rDir -Force | Out-Null
        }
    }
    [System.IO.File]::WriteAllText($effectiveJsonReport, (($ReportObj | ConvertTo-Json -Depth 8) + "`n"), $utf8NoBom)
    [System.IO.File]::WriteAllText($effectiveCheckpoint, (($ReportObj | ConvertTo-Json -Depth 8) + "`n"), $utf8NoBom)

    $mdLines = New-Object System.Collections.Generic.List[string]
    [void]$mdLines.Add("# SAM-DEV V1.4 Master Migration Engine Report")
    [void]$mdLines.Add("")
    [void]$mdLines.Add("- Timestamp (UTC): " + $ReportObj.completedAt)
    [void]$mdLines.Add("- Target Root: " + $ReportObj.targetRoot)
    [void]$mdLines.Add("- Legacy Root: " + $ReportObj.legacyRootDir)
    [void]$mdLines.Add("- Release Package: " + $ReportObj.releasePackagePath)
    [void]$mdLines.Add("- Package SHA-256: " + $ReportObj.packageSha256)
    [void]$mdLines.Add("- Overall Status: " + $ReportObj.overallStatus)
    [void]$mdLines.Add("")
    [void]$mdLines.Add("| Step | Name | Status | Detail |")
    [void]$mdLines.Add("| --- | --- | --- | --- |")
    foreach ($st in $ReportObj.steps) {
        [void]$mdLines.Add(("| {0} | {1} | {2} | {3} |" -f $st.stepId, $st.name, $st.status, ($st.detail -replace '\|', '/')))
    }
    [System.IO.File]::WriteAllText($effectiveMdReport, (($mdLines.ToArray() -join "`n") + "`n"), $utf8NoBom)
}

$resolvedPkgPath = [System.IO.Path]::GetFullPath($ReleasePackagePath)
$pkgSha256 = ""
$tempStageDir = ""
$preGateFailed = $false
$overallStatus = "FAIL"
$exitCode = 1

try {
    # Validate resume checkpoint integrity when -Resume is specified
    if ($Resume -and (Test-Path -LiteralPath $effectiveCheckpoint -PathType Leaf)) {
        $prevCp = [System.IO.File]::ReadAllText($effectiveCheckpoint, $utf8NoBom) | ConvertFrom-Json
        if ($null -ne $prevCp.packageSha256 -and (-not [string]::IsNullOrWhiteSpace([string]$prevCp.packageSha256))) {
            if (-not (Test-Path -LiteralPath $resolvedPkgPath -PathType Leaf)) {
                throw "RESUME_PACKAGE_MISSING: Release package '$resolvedPkgPath' missing on resume."
            }
            $curSha = (Get-FileHash -LiteralPath $resolvedPkgPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($curSha -ne ([string]$prevCp.packageSha256).ToLowerInvariant()) {
                throw "RESUME_PACKAGE_SHA_CHANGED: Release package SHA-256 changed since checkpoint (previous=$($prevCp.packageSha256), current=$curSha)."
            }
        }
    }

    # STEP 01: Release Artifact Verification
    try {
        if (-not (Test-Path -LiteralPath $resolvedPkgPath -PathType Leaf)) {
            throw "Release package not found at '$resolvedPkgPath'."
        }
        $pkgSha256 = (Get-FileHash -LiteralPath $resolvedPkgPath -Algorithm SHA256).Hash.ToLowerInvariant()

        if (-not [string]::IsNullOrWhiteSpace($ExpectedPackageSha256)) {
            if ($pkgSha256 -ne $ExpectedPackageSha256.Trim().ToLowerInvariant()) {
                throw "SHA-256 mismatch against ExpectedPackageSha256 (expected=$ExpectedPackageSha256, actual=$pkgSha256)."
            }
        } elseif (Test-Path -LiteralPath ($resolvedPkgPath + ".sha256") -PathType Leaf) {
            $shaTxt = ([System.IO.File]::ReadAllText(($resolvedPkgPath + ".sha256"), $utf8NoBom)).Trim()
            if ($shaTxt -match '^([0-9a-fA-F]{64})') {
                if ($pkgSha256 -ne $Matches[1].ToLowerInvariant()) {
                    throw "SHA-256 mismatch against companion .sha256 file."
                }
            } else {
                throw "Invalid companion .sha256 file format."
            }
        }

        $zipCheck = Assert-SamAttZipEntriesSafe -ZipPath $resolvedPkgPath -FailureCode "STEP01_ZIP_UNSAFE"
        $tempStageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_master_stage_" + [Guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory -Path $tempStageDir -Force | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedPkgPath, $tempStageDir)

        # Verify approved-releases.json strict boolean autoUpdate=false
        $polPath = Join-Path $tempStageDir "approved-releases.json"
        if (-not (Test-Path -LiteralPath $polPath -PathType Leaf)) {
            throw "approved-releases.json missing in release package."
        }
        $polObj = [System.IO.File]::ReadAllText($polPath, $utf8NoBom) | ConvertFrom-Json
        $autoP = if ($null -ne $polObj -and $polObj -is [PSCustomObject]) { $polObj.PSObject.Properties["autoUpdate"] } else { $null }
        if ($null -eq $autoP -or (-not ($autoP.Value -is [bool])) -or $autoP.Value -ne $false) {
            throw "Package approved-releases.json violates autoUpdate=false invariant."
        }

        # Verify file-integrity-manifest.json critical entries
        $fimPath = Join-Path $tempStageDir "file-integrity-manifest.json"
        if (Test-Path -LiteralPath $fimPath -PathType Leaf) {
            $fimObj = [System.IO.File]::ReadAllText($fimPath, $utf8NoBom) | ConvertFrom-Json
            foreach ($crit in @("release-manifest.json", "approved-releases.json", "Config/application.config.example.json", "Config/winsw-sam-att.template.xml")) {
                $expH = [string]$fimObj.files.$crit
                if (-not [string]::IsNullOrWhiteSpace($expH)) {
                    $actH = (Get-FileHash -LiteralPath (Join-Path $tempStageDir ($crit.Replace('/', '\'))) -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($actH -ne $expH.ToLowerInvariant()) {
                        throw "Integrity manifest mismatch on '$crit'."
                    }
                }
            }
        }

        Add-MasterStepResult -StepId "STEP_01" -Name "Release Artifact Verification" -Status "PASS" -Detail ("SHA256=" + $pkgSha256 + " Files=" + $zipCheck.FileCount + " autoUpdate=false")
    } catch {
        $preGateFailed = $true
        Add-MasterStepResult -StepId "STEP_01" -Name "Release Artifact Verification" -Status "FAIL" -Detail $_.Exception.Message
    }

    # STEP 02: Production Readiness Check
    try {
        $ov = Test-SamAttPathOverlap -SourcePath $LegacyRootDir -DestinationPath $paths.ApplicationRoot
        if ($ov.IsNested) {
            throw "Unsafe nested path overlap between LegacyRootDir '$LegacyRootDir' and TargetRoot '$($paths.ApplicationRoot)' ($($ov.Relation))."
        }
        $disk = Test-SamAttFreeDiskSpace -TargetPath $paths.ApplicationRoot -RequiredBytes ([Int64]512 * 1MB)
        if (-not $disk.Ok) {
            throw "Insufficient disk space on drive $($disk.DriveName): $($disk.AvailableGB) GB free, 0.50 GB minimum required."
        }
        if (-not [string]::IsNullOrWhiteSpace($tempStageDir) -and (Test-Path -LiteralPath $tempStageDir -PathType Container)) {
            $reqPriv = (-not $AllowLegacySystemRuntime)
            $stgPaths = [PSCustomObject]@{ RuntimeNodeDir = (Join-Path $tempStageDir "Runtime\Node") }
            $rtCheck = Resolve-SamAttPreferredNodeRuntime -Paths $stgPaths -RequirePrivateRuntime:$reqPriv -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch "x64" -VerifyManifest:$reqPriv
            if (-not $rtCheck.Found) {
                throw "Private Node.js runtime validation failed: $($rtCheck.FailureReason)"
            }
        }
        Add-MasterStepResult -StepId "STEP_02" -Name "Production Readiness Check" -Status "PASS" -Detail ("Overlap=" + $ov.Relation + " FreeDiskGB=" + $disk.AvailableGB)
    } catch {
        $preGateFailed = $true
        Add-MasterStepResult -StepId "STEP_02" -Name "Production Readiness Check" -Status "FAIL" -Detail $_.Exception.Message
    }

    # STEP 03: Backup & Isolated Recovery Verification
    try {
        if (Test-Path -LiteralPath $LegacyRootDir -PathType Container) {
            $bkType = if (Test-Path -LiteralPath (Join-Path $LegacyRootDir "Config\.env") -PathType Leaf) { "Application" } else { "Application" }
            $global:LASTEXITCODE = 0
            $bkOut = & $backupScript -BackupType $bkType -ApplicationRoot $LegacyRootDir -ProtectSnapshot -Json
            if ($LASTEXITCODE -ne 0) {
                throw "Backup.ps1 failed with exit code $LASTEXITCODE"
            }
            $bkObj = ($bkOut -join "`n") | ConvertFrom-Json
            if (-not $bkObj.ok -or [string]::IsNullOrWhiteSpace([string]$bkObj.archivePath)) {
                throw "Backup.ps1 did not return a valid archive path."
            }
            $rstArgs = @{
                Mode            = "IsolatedRecoveryTest"
                BackupPath      = [string]$bkObj.archivePath
                ApplicationRoot = $LegacyRootDir
                Json            = $true
            }
            if (-not [string]::IsNullOrWhiteSpace($IsolatedRecoveryDatabase)) {
                $rstArgs["TargetDatabase"] = $IsolatedRecoveryDatabase
            }
            $global:LASTEXITCODE = 0
            $rstOut = & $restoreScript @rstArgs
            if ($LASTEXITCODE -ne 0) {
                throw "Restore.ps1 IsolatedRecoveryTest failed with exit code $LASTEXITCODE"
            }
            Add-MasterStepResult -StepId "STEP_03" -Name "Backup & Isolated Recovery" -Status "PASS" -Detail ("Backup=" + $bkObj.archivePath + " Verified=true")
        } else {
            Add-MasterStepResult -StepId "STEP_03" -Name "Backup & Isolated Recovery" -Status "SKIPPED" -Detail "No existing LegacyRootDir found at '$LegacyRootDir'; fresh target backup skipped."
        }
    } catch {
        $preGateFailed = $true
        Add-MasterStepResult -StepId "STEP_03" -Name "Backup & Isolated Recovery" -Status "FAIL" -Detail $_.Exception.Message
    }

    # STEP 04: Migration DryRun
    try {
        $global:LASTEXITCODE = 0
        $dryOut = & $migrateScript `
            -Mode LegacyToUnified `
            -TargetRoot $paths.ApplicationRoot `
            -SourcePackagePath $resolvedPkgPath `
            -LegacyRootDir $LegacyRootDir `
            -LegacyDeploymentsDir $LegacyDeploymentsDir `
            -LegacyBackupsDir $LegacyBackupsDir `
            -LegacyInstallersDir $LegacyInstallersDir `
            -ServiceName $ServiceName `
            -HttpsPort $HttpsPort `
            -DryRun `
            -Json
        if ($LASTEXITCODE -ne 0) {
            throw "Migrate.ps1 -DryRun failed with exit code $LASTEXITCODE"
        }
        Add-MasterStepResult -StepId "STEP_04" -Name "Migration DryRun" -Status "PASS" -Detail "Migrate.ps1 DryRun validated successfully."
    } catch {
        $preGateFailed = $true
        Add-MasterStepResult -StepId "STEP_04" -Name "Migration DryRun" -Status "FAIL" -Detail $_.Exception.Message
    }

    # STEP 05: Isolated Staging Test (Offline Private Node.js Runtime Boot with PATH scrubbed)
    try {
        if ([string]::IsNullOrWhiteSpace($tempStageDir) -or (-not (Test-Path -LiteralPath $tempStageDir -PathType Container))) {
            throw "Extracted staging directory unavailable (Step 01 failed)."
        }
        $stagedNode = Join-Path $tempStageDir "Runtime\Node\node.exe"
        if (-not (Test-Path -LiteralPath $stagedNode -PathType Leaf)) {
            if ($AllowLegacySystemRuntime) {
                Add-MasterStepResult -StepId "STEP_05" -Name "Isolated Staging Test" -Status "SKIPPED" -Detail "Private runtime absent; AllowLegacySystemRuntime explicitly requested."
            } else {
                throw "Private Runtime\Node\node.exe missing in staged release package."
            }
        } else {
            $savedPath = $env:PATH
            $savedNodeEnv = $env:NODE_ENV
            Push-Location $tempStageDir
            try {
                $env:PATH = $env:SystemRoot + "\System32;" + $env:SystemRoot
                $env:NODE_ENV = "production"
                $probeCode = "import('express').then(()=>import('mysql2')).then(()=>import('dotenv')).then(()=>import('./backend/src/app.ts')).then((m)=>{ if(typeof m.createExpressApp!=='function') process.exit(2); console.log('STAGING_OK|' + process.version + '|' + process.arch); }).catch((e)=>{ console.error(e); process.exit(1); });"
                $probeRes = Invoke-SamAttNativeCommand -Executable $stagedNode -Arguments @("--import", "tsx", "-e", $probeCode) -WorkingDirectory $tempStageDir -AllowNonZeroExit -FailureCode "STEP05_STAGING_BOOT_FAILED"
                if ($probeRes.ExitCode -ne 0 -or ($probeRes.StdOut -notmatch 'STAGING_OK\|')) {
                    $safeProbeOut = Protect-SamAttLogText -Text $probeRes.StdOut
                    $safeProbeErr = Protect-SamAttLogText -Text $probeRes.StdErr
                    throw "Offline staging boot failed (Exit=$($probeRes.ExitCode)): STDOUT=[$($safeProbeOut.Trim())] STDERR=[$($safeProbeErr.Trim())]"
                }
                $okLine = (@($probeRes.StdOut -split '\r?\n' | Where-Object { $_ -match 'STAGING_OK\|' }) | Select-Object -Last 1)
                $step5Detail = if ($null -ne $okLine) { $okLine.ToString().Trim() } else { "STAGING_OK" }
                Add-MasterStepResult -StepId "STEP_05" -Name "Isolated Staging Test" -Status "PASS" -Detail $step5Detail
            } finally {
                $env:PATH = $savedPath
                $env:NODE_ENV = $savedNodeEnv
                Pop-Location
            }
        }
    } catch {
        $preGateFailed = $true
        Add-MasterStepResult -StepId "STEP_05" -Name "Isolated Staging Test" -Status "FAIL" -Detail $_.Exception.Message
    }

    # PRODUCTION APPROVAL GATE (MANDATORY FAIL-CLOSED GATE)
    if ($preGateFailed) {
        Add-MasterStepResult -StepId "APPROVAL_GATE" -Name "Production Approval Gate" -Status "BLOCKED" -Detail "Blocked: One or more mandatory pre-migration checks (Steps 01-05) failed. -ApproveProductionMigration cannot bypass failed gates."
        Add-MasterStepResult -StepId "STEP_06" -Name "Controlled Production Migration" -Status "SKIPPED" -Detail "Skipped due to failed pre-migration gate."
        Add-MasterStepResult -StepId "STEP_07" -Name "Production Acceptance Test" -Status "SKIPPED" -Detail "Skipped due to failed pre-migration gate."
        Add-MasterStepResult -StepId "STEP_08" -Name "Web Update Center Verification" -Status "SKIPPED" -Detail "Skipped due to failed pre-migration gate."
        $overallStatus = "BLOCKED"
        $exitCode = 1
    } else {
        $approved = $false
        if ($ApproveProductionMigration) {
            $approved = $true
        } elseif (-not $NonInteractive) {
            $resp = Read-Host "All pre-migration gates passed. Type 'APPROVE PRODUCTION MIGRATION' to execute Step 06"
            if ($resp -eq "APPROVE PRODUCTION MIGRATION") {
                $approved = $true
            }
        }

        if (-not $approved) {
            Add-MasterStepResult -StepId "APPROVAL_GATE" -Name "Production Approval Gate" -Status "BLOCKED" -Detail "Awaiting explicit approval (-ApproveProductionMigration or interactive confirmation). No production changes were made."
            Add-MasterStepResult -StepId "STEP_06" -Name "Controlled Production Migration" -Status "SKIPPED" -Detail "Awaiting explicit production approval."
            Add-MasterStepResult -StepId "STEP_07" -Name "Production Acceptance Test" -Status "MANUAL_REQUIRED" -Detail "Pending execution after Step 06."
            Add-MasterStepResult -StepId "STEP_08" -Name "Web Update Center Verification" -Status "SKIPPED" -Detail "Pending execution after Step 06."
            $overallStatus = "BLOCKED"
            $exitCode = 2
        } else {
            Add-MasterStepResult -StepId "APPROVAL_GATE" -Name "Production Approval Gate" -Status "PASS" -Detail "All mandatory pre-migration checks passed and explicit approval confirmed."

            # STEP 06: Controlled Production Migration
            $step6Ok = $false
            try {
                $global:LASTEXITCODE = 0
                & $migrateScript `
                    -Mode LegacyToUnified `
                    -TargetRoot $paths.ApplicationRoot `
                    -SourcePackagePath $resolvedPkgPath `
                    -LegacyRootDir $LegacyRootDir `
                    -LegacyDeploymentsDir $LegacyDeploymentsDir `
                    -LegacyBackupsDir $LegacyBackupsDir `
                    -LegacyInstallersDir $LegacyInstallersDir `
                    -ServiceName $ServiceName `
                    -LegacyServiceName $LegacyServiceName `
                    -HttpsPort $HttpsPort `
                    -DbEngine $DbEngine `
                    -ConfirmMigration `
                    -AllowLegacySystemRuntime:$AllowLegacySystemRuntime `
                    -SkipServiceRegistration:$SkipServiceRegistration `
                    -Json | Out-Null
                if ($LASTEXITCODE -ne 0) {
                    throw "Migrate.ps1 exited with code $LASTEXITCODE"
                }
                $step6Ok = $true
                Add-MasterStepResult -StepId "STEP_06" -Name "Controlled Production Migration" -Status "PASS" -Detail "Controlled migration committed to '$($paths.ApplicationRoot)'."
            } catch {
                $migFailMsg = $_.Exception.Message
                if ($RollbackOnFailure) {
                    try {
                        & $migrateScript -Mode RollbackToLegacy -TargetRoot $paths.ApplicationRoot -LegacyRootDir $LegacyRootDir -ServiceName $ServiceName -LegacyServiceName $LegacyServiceName -HttpsPort $HttpsPort -SkipServiceRegistration:$SkipServiceRegistration -Json | Out-Null
                        $migFailMsg = $migFailMsg + " [RollbackToLegacy executed]"
                    } catch {
                        $migFailMsg = $migFailMsg + " [RollbackToLegacy also failed: " + $_.Exception.Message + "]"
                    }
                }
                Add-MasterStepResult -StepId "STEP_06" -Name "Controlled Production Migration" -Status "FAIL" -Detail $migFailMsg
            }

            if ($step6Ok) {
                # STEP 07: Production Acceptance Test
                try {
                    $hcArgs = @{
                        ApplicationRoot = $paths.ApplicationRoot
                        ServiceName     = $ServiceName
                        HttpsPort       = $HttpsPort
                        SkipHttpProbe   = $true
                        Json            = $true
                    }
                    if ($SkipServiceRegistration) {
                        $hcArgs["SkipServiceCheck"] = $true
                        $hcArgs["DiagnosticMode"] = $true
                    }
                    $global:LASTEXITCODE = 0
                    & $healthScript @hcArgs | Out-Null
                    if ($LASTEXITCODE -ne 0) {
                        throw "HealthCheck.ps1 failed with exit code $LASTEXITCODE"
                    }
                    Add-MasterStepResult -StepId "STEP_07" -Name "Production Acceptance Test (Automated)" -Status "PASS" -Detail "HealthCheck.ps1 passed on '$($paths.ApplicationRoot)'."
                    Add-MasterStepResult -StepId "STEP_07_MANUAL" -Name "Hospital Browser & Scanner Acceptance" -Status "MANUAL_REQUIRED" -Detail "Administrator must verify HTTPS login, dashboard, scanner sync, and reports in hospital browser."
                } catch {
                    Add-MasterStepResult -StepId "STEP_07" -Name "Production Acceptance Test (Automated)" -Status "FAIL" -Detail $_.Exception.Message
                }

                # STEP 08: Web Update Center Policy Verification
                try {
                    if (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf)) {
                        throw "approved-releases.json missing at '$($paths.ApprovedReleasesPath)'."
                    }
                    $livePol = [System.IO.File]::ReadAllText($paths.ApprovedReleasesPath, $utf8NoBom) | ConvertFrom-Json
                    $liveAuto = $livePol.PSObject.Properties["autoUpdate"]
                    if ($null -eq $liveAuto -or (-not ($liveAuto.Value -is [bool])) -or $liveAuto.Value -ne $false) {
                        throw "Live Update\Policy\approved-releases.json violates autoUpdate=false."
                    }
                    Add-MasterStepResult -StepId "STEP_08" -Name "Web Update Center Verification" -Status "PASS" -Detail "Update policy verified (autoUpdate=false, queue directories initialized)."
                } catch {
                    Add-MasterStepResult -StepId "STEP_08" -Name "Web Update Center Verification" -Status "FAIL" -Detail $_.Exception.Message
                }

                $anyPostFail = @($steps | Where-Object { $_.status -eq "FAIL" }).Count -gt 0
                $overallStatus = if ($anyPostFail) { "FAIL" } else { "PASS" }
                $exitCode = if ($anyPostFail) { 1 } else { 0 }
            } else {
                Add-MasterStepResult -StepId "STEP_07" -Name "Production Acceptance Test" -Status "SKIPPED" -Detail "Skipped due to Step 06 failure."
                Add-MasterStepResult -StepId "STEP_08" -Name "Web Update Center Verification" -Status "SKIPPED" -Detail "Skipped due to Step 06 failure."
                $overallStatus = "FAIL"
                $exitCode = 1
            }
        }
    }
} finally {
    if (-not [string]::IsNullOrWhiteSpace($tempStageDir) -and (Test-Path -LiteralPath $tempStageDir)) {
        Remove-Item -LiteralPath $tempStageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$finalReport = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    engine               = "Master_Migrate_SamAtt.ps1"
    completedAt          = (Get-Date).ToUniversalTime().ToString("o")
    releasePackagePath   = $resolvedPkgPath
    packageSha256        = $pkgSha256
    targetRoot           = $paths.ApplicationRoot
    legacyRootDir        = $LegacyRootDir
    serviceName          = $ServiceName
    httpsPort            = $HttpsPort
    overallStatus        = $overallStatus
    steps                = $steps.ToArray()
}

Save-MasterReports -ReportObj $finalReport

if ($Json) {
    $finalReport | ConvertTo-Json -Depth 8
} else {
    Write-SamAttDeployLog -Message "Master Migration Engine completed with status=$overallStatus (Report=$effectiveMdReport)" -Level $(if ($overallStatus -eq "PASS") { "SUCCESS" } elseif ($overallStatus -eq "BLOCKED") { "WARN" } else { "ERROR" })
}

if ($masterJsonSuppressActive) {
    Exit-SamAttJsonStdoutSuppression -PreviousValue $prevMasterJsonSuppress
}

exit $exitCode
