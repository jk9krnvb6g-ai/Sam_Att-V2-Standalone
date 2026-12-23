<#
.SYNOPSIS
    Authoritative CI Release Bundle Packaging, Clean Extraction Verification,
    Module 04 (HOTFIX #20 State Directory Upgrade & SID ACL Provisioning),
    Module 03/05 (Backward-Compatible Rollback, Complete 25-File Scanner Fixture,
    7-Scenario Negative Exit-Code Isolation & M05-ST01..M05-ST08 Matrix),
    and Post-Cleanup 4-Artifact Integrity Verification (SAM-DEV V1.3 FINAL EDITION).
#>
[CmdletBinding()]
param(
    [string]$WorkspaceRoot = "",
    [string]$RunnerTempDir = "",
    [string]$CommitSha = ""
)

$ErrorActionPreference = "Stop"

$resolvedWorkspaceRoot = if (-not [string]::IsNullOrWhiteSpace($WorkspaceRoot)) {
    [System.IO.Path]::GetFullPath($WorkspaceRoot)
} else {
    [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
}
if (-not (Test-Path -LiteralPath $resolvedWorkspaceRoot -PathType Container)) {
    throw "RELEASE_CI_WORKSPACE_MISSING: WorkspaceRoot directory does not exist at '$resolvedWorkspaceRoot'."
}
Set-Location -LiteralPath $resolvedWorkspaceRoot

. .\scripts\BootstrapRuntime.ps1
. .\scripts\ReleaseIdentity.ps1

$candidateSha = if (-not [string]::IsNullOrWhiteSpace($CommitSha)) {
    $CommitSha.Trim()
} elseif (-not [string]::IsNullOrWhiteSpace($env:GITHUB_SHA)) {
    $env:GITHUB_SHA.Trim()
} else {
    ""
}
$actualCommitSha = if (-not [string]::IsNullOrWhiteSpace($candidateSha) -and $candidateSha -match '^[0-9a-fA-F]{40}$') {
    $candidateSha.ToLowerInvariant()
} else {
    (git rev-parse HEAD).Trim().ToLowerInvariant()
}
$shortSha = $actualCommitSha.Substring(0, 8)
if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
    throw 'RELEASE_BUNDLE_RUNNER_TEMP_MISSING: Expected $env:RUNNER_TEMP to be defined for actions/upload-artifact@v4.'
}
if (-not (Test-Path -LiteralPath $env:RUNNER_TEMP -PathType Container)) {
    throw "RELEASE_BUNDLE_RUNNER_TEMP_DIR_MISSING: RUNNER_TEMP directory does not exist at '$($env:RUNNER_TEMP)'."
}
$expectedRunnerTemp = if (-not [string]::IsNullOrWhiteSpace($RunnerTempDir)) {
    $RunnerTempDir.Trim()
} elseif (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_GHA_RUNNER_TEMP)) {
    $env:SAM_ATT_GHA_RUNNER_TEMP.Trim()
} else {
    $env:RUNNER_TEMP.Trim()
}
$normRunnerTempEnv  = [System.IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\', '/')
$normRunnerTempExpr = [System.IO.Path]::GetFullPath($expectedRunnerTemp).TrimEnd('\', '/')
if (-not [string]::Equals($normRunnerTempEnv, $normRunnerTempExpr, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "RELEASE_BUNDLE_RUNNER_TEMP_MISMATCH: RUNNER_TEMP ('$normRunnerTempEnv') does not match runner.temp ('$normRunnerTempExpr')."
}
$bundleRoot = Join-Path $env:RUNNER_TEMP "sam_att_ci_release_bundle"
if (Test-Path -LiteralPath $bundleRoot) {
    Remove-Item -LiteralPath $bundleRoot -Recurse -Force -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Path $bundleRoot -Force | Out-Null

$stageBundleApp = Join-Path $env:TEMP "sam_att_ci_package_stage_$shortSha"
if (Test-Path -LiteralPath $stageBundleApp) {
    Remove-Item -LiteralPath $stageBundleApp -Recurse -Force -ErrorAction SilentlyContinue
}
Invoke-SamAttRobocopyMirror -SourceDir $PWD.Path -DestDir $stageBundleApp -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates
Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stageBundleApp -ForbidExtraConfigFiles -FailureCode "RELEASE_PACKAGE_CONFIG_TEMPLATE_MISSING"
Assert-SamAttNoForbiddenRepoArtifacts -RootDir $stageBundleApp -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_RELEASE_PACKAGE"
Assert-SamAttScannerTimeCliIntegrity -RootDir $stageBundleApp -FailureCode "RELEASE_PACKAGE_SCANNER_TIME_INTEGRITY_FAILED" -ReleaseCapability "SCANNER_TIME_CAPABLE"

$relManObj = [ordered]@{
    serviceName    = "Sam_Att V2 Standalone"
    version        = "2.0.0"
    releaseId      = "v2.0.0-$shortSha"
    commitSha      = $actualCommitSha
    buildTimestamp = (Get-Date).ToUniversalTime().ToString("o")
    provenance     = "github-actions:windows-latest:$actualCommitSha"
}
$relManJson = ($relManObj | ConvertTo-Json -Depth 4).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
[System.IO.File]::WriteAllText((Join-Path $stageBundleApp "release-manifest.json"), $relManJson, (New-Object System.Text.UTF8Encoding($false)))

$zipName = "sam-att-2.0.0-$shortSha-win-x86.zip"
$zipPath = Join-Path $bundleRoot $zipName
$zipShaPath = "$zipPath.sha256"
$provSrcPath = Join-Path (Join-Path $env:TEMP "sam_att_scannertimecli_ci_authoritative") "build-provenance.json"
$provDstPath = Join-Path $bundleRoot "build-provenance.json"
$manDstPath  = Join-Path $bundleRoot "ScannerTimeCli.manifest.json"

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageBundleApp, $zipPath)
$zipSha256 = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText($zipShaPath, "$zipSha256  $zipName`n", (New-Object System.Text.UTF8Encoding($false)))
Copy-Item -LiteralPath $provSrcPath -Destination $provDstPath -Force
$repoScManPath = Join-Path $PWD "ScannerReader\ScannerTimeCli.manifest.json"
Copy-Item -LiteralPath $repoScManPath -Destination $manDstPath -Force

# Update build-provenance.json with package archive SHA-256 (canonical UTF-8 without BOM + LF-only)
$provObj = Get-Content -LiteralPath $provDstPath -Raw -Encoding UTF8 | ConvertFrom-Json
$provObj | Add-Member -NotePropertyName "releasePackageFileName" -NotePropertyValue $zipName -Force
$provObj | Add-Member -NotePropertyName "releasePackageSha256" -NotePropertyValue $zipSha256 -Force
$provJson = ($provObj | ConvertTo-Json -Depth 8).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
[System.IO.File]::WriteAllText($provDstPath, $provJson, (New-Object System.Text.UTF8Encoding($false)))

# Extract release package into clean directory and verify integrity + 32-bit x86 smoke test
$cleanExtractDir = Join-Path $env:TEMP "sam_att_ci_clean_extract_$shortSha"
if (Test-Path -LiteralPath $cleanExtractDir) {
    Remove-Item -LiteralPath $cleanExtractDir -Recurse -Force -ErrorAction SilentlyContinue
}
[System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $cleanExtractDir)
Assert-SamAttRequiredFilesComplete -RootDir $cleanExtractDir -FailureCode "EXTRACTED_PACKAGE_INCOMPLETE"
Assert-SamAttApprovedConfigTemplatesComplete -RootDir $cleanExtractDir -ForbidExtraConfigFiles -FailureCode "EXTRACTED_PACKAGE_CONFIG_TEMPLATE_MISSING"
Assert-SamAttScannerTimeCliIntegrity -RootDir $cleanExtractDir -FailureCode "EXTRACTED_PACKAGE_SCANNER_INTEGRITY_FAILED" -ReleaseCapability "SCANNER_TIME_CAPABLE"
$extractedScManPath = Join-Path $cleanExtractDir "ScannerReader\ScannerTimeCli.manifest.json"
$repoScManSha = (Get-FileHash -LiteralPath $repoScManPath -Algorithm SHA256).Hash.ToLowerInvariant()
$bundleScManSha = (Get-FileHash -LiteralPath $manDstPath -Algorithm SHA256).Hash.ToLowerInvariant()
$extractedScManSha = (Get-FileHash -LiteralPath $extractedScManPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($bundleScManSha -ne $repoScManSha -or $extractedScManSha -ne $repoScManSha) {
    throw "RELEASE_BUNDLE_MANIFEST_PARITY_MISMATCH: ScannerTimeCli.manifest.json SHA-256 drift (repo=$repoScManSha, bundle=$bundleScManSha, extracted=$extractedScManSha)."
}
$env:DOTNET_ROOT_X86 = "C:\Program Files (x86)\dotnet"
${env:DOTNET_ROOT(x86)} = "C:\Program Files (x86)\dotnet"
$extractedSmokeOut = (& (Join-Path $cleanExtractDir "ScannerReader\ScannerTimeCli.exe") --smoke-test) | Out-String
if ($LASTEXITCODE -ne 0) {
    throw "Extracted package ScannerTimeCli.exe --smoke-test failed with exit code $LASTEXITCODE"
}
$extractedSmokeObj = $extractedSmokeOut.Trim() | ConvertFrom-Json
if ($extractedSmokeObj.ok -ne $true -or $extractedSmokeObj.processArchitecture -ne "x86" -or [int]$extractedSmokeObj.pointerSizeBits -ne 32 -or $extractedSmokeObj.nativeSdkLoadVerified -ne $true) {
    throw "Extracted package smoke test failed verification: $extractedSmokeOut"
}
Write-Host "[PASS] Authoritative CI Release Package ($zipName, sha256=$zipSha256) extracted and verified in clean directory." -ForegroundColor Green

# Extracted Release Artifact Parity Gate (CI <-> Production Staging Parity):
# Execute dependency install, typecheck, lint, full backend test suite (including release-manifest.json parity), and production build directly inside the extracted release ZIP without .git/.github/Tools/tests.
$cleanParityApp = Join-Path $env:TEMP "sam_att_ci_clean_parity_$shortSha"
if (Test-Path -LiteralPath $cleanParityApp) {
    Remove-Item -LiteralPath $cleanParityApp -Recurse -Force -ErrorAction SilentlyContinue
}
Invoke-SamAttRobocopyMirror -SourceDir $cleanExtractDir -DestDir $cleanParityApp -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates
Assert-SamAttApprovedConfigTemplatesComplete -RootDir $cleanParityApp -ForbidExtraConfigFiles -FailureCode "EXTRACTED_PARITY_CONFIG_TEMPLATE_MISSING"
Assert-SamAttNoForbiddenRepoArtifacts -RootDir $cleanParityApp -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_EXTRACTED_PARITY"
$parityNodeRuntime = Resolve-SamAttNodeRuntime
$parityPmExe = if (-not [string]::IsNullOrWhiteSpace($parityNodeRuntime.PmCliJs)) { $parityNodeRuntime.NodeExe } else { $parityNodeRuntime.PmCmd }
[object[]]$parityPmPrefixArgs = @()
if (-not [string]::IsNullOrWhiteSpace($parityNodeRuntime.PmCliJs)) {
    [object[]]$parityPmPrefixArgs = @($parityNodeRuntime.PmCliJs)
}
Push-Location $cleanParityApp
try {
    $parityInstallEnv = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "npm_config_omit", "NPM_CONFIG_OMIT", "npm_config_include")
    try {
        $env:NODE_ENV = "development"
        Remove-Item Env:npm_config_omit -ErrorAction SilentlyContinue
        Remove-Item Env:NPM_CONFIG_OMIT -ErrorAction SilentlyContinue
        $env:npm_config_include = "dev"
        [void](Invoke-SamAttNativeCommand -Executable $parityPmExe -Arguments ($parityPmPrefixArgs + @("ci", "--include=dev", "--no-audit", "--no-fund")) -WorkingDirectory $cleanParityApp -StreamToConsole -FailureCode "EXTRACTED_PARITY_NPM_CI_FAILED")
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $parityInstallEnv
    }

    [void](Invoke-SamAttNativeCommand -Executable $parityPmExe -Arguments ($parityPmPrefixArgs + @("run", "typecheck")) -WorkingDirectory $cleanParityApp -StreamToConsole -FailureCode "EXTRACTED_PARITY_TYPECHECK_FAILED")
    [void](Invoke-SamAttNativeCommand -Executable $parityPmExe -Arguments ($parityPmPrefixArgs + @("run", "lint")) -WorkingDirectory $cleanParityApp -StreamToConsole -FailureCode "EXTRACTED_PARITY_LINT_FAILED")

    $parityTestSandbox = New-SamAttIsolatedTestSandbox -NodeExe $parityNodeRuntime.NodeExe -Prefix "sam_att_ci_extracted_parity_test"
    try {
        [void](Invoke-SamAttNativeCommand -Executable $parityPmExe -Arguments ($parityPmPrefixArgs + @("test")) -WorkingDirectory $cleanParityApp -StreamToConsole -FailureCode "EXTRACTED_PARITY_TEST_FAILED")
    } finally {
        Close-SamAttIsolatedTestSandbox -Sandbox $parityTestSandbox
    }

    $parityBuildEnv = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV")
    try {
        $env:NODE_ENV = "production"
        [void](Invoke-SamAttNativeCommand -Executable $parityPmExe -Arguments ($parityPmPrefixArgs + @("run", "build")) -WorkingDirectory $cleanParityApp -StreamToConsole -FailureCode "EXTRACTED_PARITY_BUILD_FAILED")
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $parityBuildEnv
    }
    if (-not (Test-Path -LiteralPath (Join-Path $cleanParityApp "dist\index.html") -PathType Leaf)) {
        throw "EXTRACTED_PARITY_BUILD_INCOMPLETE: dist\index.html missing after production Vite build in extracted release ZIP."
    }
    Assert-SamAttApprovedConfigTemplatesComplete -RootDir $cleanParityApp -ForbidExtraConfigFiles -FailureCode "EXTRACTED_PARITY_CONFIG_TEMPLATE_MISSING"
    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $cleanParityApp -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_EXTRACTED_PARITY"
    Write-Host "[PASS] Clean Extracted Release Parity Gate: npm ci, typecheck, lint, full npm test, and production Vite build passed inside .git-free extracted release ZIP." -ForegroundColor Green
} finally {
    Pop-Location
    if (Test-Path -LiteralPath $cleanParityApp) {
        Remove-Item -LiteralPath $cleanParityApp -Recurse -Force -ErrorAction Stop
    }
}
$global:LASTEXITCODE = 0

# Test Module 04 (HF243-R04 & HOTFIX #24.3.7 FINAL): Existing HOTFIX #20 Installation Upgrade State\scanner_locks DryRun vs Provisioned ACL & Lock/Ticket Probe
$repoBootstrapPath = Join-Path $PWD "scripts\BootstrapRuntime.ps1"
$repoBootstrapHash = (Get-FileHash -LiteralPath $repoBootstrapPath -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "[INFO] Module 04 PS=$($PSVersionTable.PSVersion), Commit=$actualCommitSha, BootstrapSha256=$repoBootstrapHash" -ForegroundColor Cyan

$hf20UpgradeTestRoot = Join-Path $env:TEMP "sam_att_ci_hf20_state_upg_$shortSha"
New-Item -ItemType Directory -Path (Join-Path $hf20UpgradeTestRoot "App"), (Join-Path $hf20UpgradeTestRoot "Config") -Force | Out-Null
if (Test-Path -LiteralPath (Join-Path $hf20UpgradeTestRoot "State")) {
    throw "Precondition failed: State directory must not exist before simulated HOTFIX #20 upgrade"
}
$dryStateRes = Initialize-SamAttScannerStateDirectory -SamAttRoot $hf20UpgradeTestRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
[object[]]$dryItems = @()
if ($null -ne $dryStateRes) {
    $dryItems = @($dryStateRes)
}
[int]$dryObjectCount = $dryItems.Length
if ($dryObjectCount -ne 1 -or ($dryItems[0] -isnot [PSCustomObject])) {
    [void](Assert-SamAttStateDirectoryResultContract -Result $dryStateRes -ExpectedDryRun $true -Context "Module 04 Repo DryRun" -BootstrapPath $repoBootstrapPath -FailureCode "DRYRUN_PIPELINE_CONTAMINATION")
}
[void](Assert-SamAttStateDirectoryResultContract -Result $dryStateRes -ExpectedDryRun $true -Context "Module 04 Repo DryRun" -BootstrapPath $repoBootstrapPath -FailureCode "DRYRUN_CONTRACT_VIOLATION")
if ($dryStateRes.AclVerified -ne $false -or $dryStateRes.WriteVerified -ne $false -or $dryStateRes.Status -ne "PLANNED" -or $dryStateRes.AclStatus -ne "NOT_VERIFIED" -or $dryStateRes.ServiceWriteProbeStatus -ne "NOT_VERIFIED") {
    throw "DryRun violation: Initialize-SamAttScannerStateDirectory -DryRun must return AclVerified=false, WriteVerified=false, Status=PLANNED"
}
if (Test-Path -LiteralPath (Join-Path $hf20UpgradeTestRoot "State")) {
    throw "DryRun filesystem violation: State directory was unexpectedly created during -DryRun at $hf20UpgradeTestRoot"
}

# 10x Windows PowerShell 5.1 DryRun repetition gate
for ($dryIter = 1; $dryIter -le 10; $dryIter++) {
    $iterDryRes = Initialize-SamAttScannerStateDirectory -SamAttRoot $hf20UpgradeTestRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
    [void](Assert-SamAttStateDirectoryResultContract -Result $iterDryRes -ExpectedDryRun $true -Context "Module 04 DryRun Loop #$dryIter" -BootstrapPath $repoBootstrapPath -FailureCode "DRYRUN_REPETITION_VIOLATION")
    if (Test-Path -LiteralPath (Join-Path $hf20UpgradeTestRoot "State")) {
        throw "DryRun repetition violation #${dryIter}: State directory created during -DryRun at $hf20UpgradeTestRoot"
    }
}

# Extracted authoritative release toolkit fresh PowerShell 5.1 DryRun + mandatory dependency integrity checks (#15 after packaging)
$freshPs51ExeMod04 = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
$cleanBootMod04 = Join-Path $cleanExtractDir "scripts\BootstrapRuntime.ps1"
$extractDryProbePath = Join-Path $env:TEMP "probe_hf2437_ci_mod04_dryrun_$shortSha.ps1"
$extractDryProbeBody = @(
    'param([string]$BootstrapPath, [string]$TargetRoot)'
    '$ErrorActionPreference = "Stop"'
    '. $BootstrapPath'
    'if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {'
    '    throw "MANDATORY_DEPENDENCY_MISSING: Missing mandatory function dependency(ies) in Extracted DryRun Probe: Assert-SamAttMandatoryFunctionsLoaded"'
    '}'
    '[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Module 04 Extracted DryRun" -FailureCode "MANDATORY_DEPENDENCY_MISSING" -FunctionNames @('
    '    "Assert-SamAttCoHostedIsolation",'
    '    "Resolve-SamAttPrincipalSecurityIdentifier",'
    '    "Test-SamAttDirectoryAccessRulesCompliant",'
    '    "Test-SamAttServiceIdentityLockProbe",'
    '    "Initialize-SamAttScannerStateDirectory",'
    '    "Assert-SamAttStateDirectoryResultContract"'
    '))'
    '$res = Initialize-SamAttScannerStateDirectory -SamAttRoot $TargetRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun'
    '[void](Assert-SamAttStateDirectoryResultContract -Result $res -ExpectedDryRun $true -Context "Module 04 Extracted DryRun" -BootstrapPath $BootstrapPath -FailureCode "EXTRACTED_DRYRUN_CONTRACT_VIOLATION")'
    'if (Test-Path -LiteralPath (Join-Path $TargetRoot "State")) { throw "EXTRACTED_DRYRUN_STATE_CREATED" }'
    '[object[]]$resItems = @()'
    'if ($null -ne $res) { $resItems = @($res) }'
    'Write-Output ("EXTRACTED_DRYRUN_OK_COUNT=" + $resItems.Length)'
) -join "`r`n"
[System.IO.File]::WriteAllText($extractDryProbePath, ($extractDryProbeBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
[void](Test-SamAttScriptParamBlockAst -ScriptPath $extractDryProbePath -ExpectedParameters @("BootstrapPath", "TargetRoot") -RequireParamBlock -RequireAscii -FailureCode "MODULE04_PROBE_AST_INVALID")
$extractDryProbeRes = Invoke-SamAttNativeCommand -Executable $freshPs51ExeMod04 -Arguments @(
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", $extractDryProbePath,
    "-BootstrapPath", $cleanBootMod04,
    "-TargetRoot", $hf20UpgradeTestRoot
) -WorkingDirectory $env:TEMP -FailureCode "EXTRACTED_DRYRUN_PS51_FAILED"
if ($extractDryProbeRes.StdOut -notmatch "EXTRACTED_DRYRUN_OK_COUNT=1") {
    Remove-Item -LiteralPath $extractDryProbePath -Force -ErrorAction SilentlyContinue
    throw "Extracted toolkit fresh PS 5.1 DryRun probe did not report single object: $($extractDryProbeRes.StdOut)"
}

$extractNegBootPath = Join-Path $env:TEMP "probe_hf2439_extracted_missing_boot_$shortSha.ps1"
$extractNegRoot = Join-Path $env:TEMP "sam_att_ci_extract_neg_root_$shortSha"
$extractNegAllOk = $false
try {
    $origExtBoot = [System.IO.File]::ReadAllText($cleanBootMod04, [System.Text.UTF8Encoding]::new($false))
    $modExtBoot = $origExtBoot -replace '(?m)^function\s+Test-SamAttServiceIdentityLockProbe\b', 'function Removed_Extracted_Probe_ForTest'
    [System.IO.File]::WriteAllText($extractNegBootPath, $modExtBoot, [System.Text.UTF8Encoding]::new($false))
    $extractPreLastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    $extractNegRes = Invoke-SamAttNativeCommand -Executable $freshPs51ExeMod04 -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $extractDryProbePath,
        "-BootstrapPath", $extractNegBootPath,
        "-TargetRoot", $extractNegRoot
    ) -WorkingDirectory $env:TEMP -AllowNonZeroExit -FailureCode "EXTRACTED_NEG_PROBE_EXEC"
    $extractPostInvokeLastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$LASTEXITCODE } else { -1 }
    $extractNegCombined = ($extractNegRes.StdOut + "`n" + $extractNegRes.StdErr)
    if ($extractNegRes.ExitCode -eq 0 -or $extractPostInvokeLastExit -ne $extractNegRes.ExitCode -or ($extractNegCombined -notmatch "MANDATORY_DEPENDENCY_MISSING") -or ($extractNegCombined -notmatch "Test-SamAttServiceIdentityLockProbe") -or ($extractNegCombined -match "EXTRACTED_DRYRUN_OK_COUNT") -or (Test-Path -LiteralPath (Join-Path $extractNegRoot "State"))) {
        throw "Extracted authoritative toolkit negative stripped-dependency probe did not fail closed properly (Pre=$extractPreLastExit, Exit=$($extractNegRes.ExitCode), PostInvoke=$extractPostInvokeLastExit): $extractNegCombined"
    }
    $global:LASTEXITCODE = 0
    Write-Host ("[INFO] HF24.3.10 Isolation (Module04:ExtractedNegProbe): PreLastExit={0}, ChildExit={1}, PostInvokeLastExit={2}, PostAssertLastExit={3}" -f $extractPreLastExit, $extractNegRes.ExitCode, $extractPostInvokeLastExit, [int]$LASTEXITCODE) -ForegroundColor Cyan
    $extractNegAllOk = $true
} finally {
    foreach ($rmTarget in @($extractDryProbePath, $extractNegBootPath, $extractNegRoot)) {
        if (Test-Path -LiteralPath $rmTarget) {
            try {
                Remove-Item -LiteralPath $rmTarget -Recurse -Force -ErrorAction Stop
            } catch {
                if ($extractNegAllOk) {
                    throw "EXTRACTED_NEG_CLEANUP_FAILED: Failed to clean up '$rmTarget': $($_.Exception.Message)"
                } else {
                    Write-Warning "EXTRACTED_NEG_CLEANUP_WARN: Failed to clean up '$rmTarget': $($_.Exception.Message)"
                }
            }
        }
    }
}

$stateInitRes = Initialize-SamAttScannerStateDirectory -SamAttRoot $hf20UpgradeTestRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -VerifyServiceIdentityProbe
[void](Assert-SamAttStateDirectoryResultContract -Result $stateInitRes -ExpectedDryRun $false -Context "Module 04 Repo Provisioning" -BootstrapPath $repoBootstrapPath -FailureCode "STATE_INIT_CONTRACT_VIOLATION")
if (-not $stateInitRes.Ok -or -not $stateInitRes.AclVerified -or $stateInitRes.ServiceSid -ne "S-1-5-20" -or -not $stateInitRes.WriteVerified -or $stateInitRes.DirectoryStatus -ne "CREATED" -or -not (Test-Path -LiteralPath (Join-Path $hf20UpgradeTestRoot "State\scanner_locks") -PathType Container)) {
    throw "Initialize-SamAttScannerStateDirectory failed SID-based ACL provisioning/verification on State\scanner_locks on simulated HOTFIX #20 installation"
}
$sidSpaceCheck = Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\NETWORK SERVICE"
if ($sidSpaceCheck.SidValue -ne "S-1-5-20") {
    throw "Resolve-SamAttPrincipalSecurityIdentifier failed to resolve 'NT AUTHORITY\NETWORK SERVICE' to S-1-5-20"
}
$sidComplianceCheck = Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath (Join-Path $hf20UpgradeTestRoot "State\scanner_locks") -ServiceSid "NT AUTHORITY\NetworkService" -RequiredServiceAccess "Modify"
if (-not $sidComplianceCheck.Ok -or $sidComplianceCheck.ServiceSid -ne "S-1-5-20") {
    throw "Test-SamAttDirectoryAccessRulesCompliant failed SID-based ACL check on State\scanner_locks"
}
if ($stateInitRes.AdminProbeStatus -ne "VERIFIED" -or $stateInitRes.ServiceIdentityWriteVerified -ne $false -or $stateInitRes.ServiceWriteProbeStatus -ne "NOT_VERIFIED" -or $stateInitRes.CrossAppIsolationStatus -ne "NOT_VERIFIED") {
    throw "P1-03 violation: Passing -VerifyServiceIdentityProbe under Administrator CI runner token must NOT claim ServiceIdentityWriteVerified=true or ServiceWriteProbeStatus=VERIFIED!"
}
Write-Host "[PASS] Module 04: Single-object DryRun contract (10x + extracted PS 5.1), real SID-based State\scanner_locks provisioning (ServiceSid=S-1-5-20, AclVerified=True), and P1-03 Windows token SID check verified." -ForegroundColor Green

# Test Module 03 & Module 05 (HF243-R03, HF243-R05, P0-02, P1-04 & CI #94 Rollback Fixture Completeness):
# Distinct Evidence Classification: SYNTHETIC_FIXTURE vs HISTORICAL_CHECKOUT_STATIC_VERIFICATION vs ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST
. .\scripts\ReleaseIdentity.ps1
$rbTestRoot = Join-Path $env:TEMP "sam_att_ci_rb_compat_$shortSha"
$rbApp      = Join-Path $rbTestRoot "App"
$rbCfg      = Join-Path $rbTestRoot "Config"
$rbCerts    = Join-Path $rbTestRoot "Certs"
$rbData     = Join-Path $rbTestRoot "data"
$rbBackup   = Join-Path $rbTestRoot "Backups"
$rbDeploy   = Join-Path $rbTestRoot "Deployments"
New-Item -ItemType Directory -Path $rbApp, (Join-Path $rbApp "ScannerReader"), $rbCfg, $rbCerts, $rbData, $rbBackup, $rbDeploy -Force | Out-Null

$rbEnvFile      = Join-Path $rbCfg ".env"
$rbCertFile     = Join-Path $rbCerts "server.crt"
$rbKeyFile      = Join-Path $rbCerts "server.key"
$rbDbSentinel   = Join-Path $rbData "sam_att_mod05_sentinel.sqlite"
[System.IO.File]::WriteAllText($rbEnvFile, 'SAM_ATT_DB_PASSWORD="RollbackCompatPassword123"' + "`r`n", [System.Text.Encoding]::ASCII)
[System.IO.File]::WriteAllText($rbCertFile, "-----BEGIN CERTIFICATE-----`r`nMOD05_CERT_SENTINEL`r`n-----END CERTIFICATE-----`r`n", [System.Text.Encoding]::ASCII)
[System.IO.File]::WriteAllText($rbKeyFile, "-----BEGIN PRIVATE KEY-----`r`nMOD05_KEY_SENTINEL`r`n-----END PRIVATE KEY-----`r`n", [System.Text.Encoding]::ASCII)
[System.IO.File]::WriteAllText($rbDbSentinel, "SQLITE_DB_SENTINEL_DO_NOT_TOUCH`r`n", [System.Text.Encoding]::ASCII)

$rbStateInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $rbTestRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService"
[void](Assert-SamAttStateDirectoryResultContract -Result $rbStateInit -ExpectedDryRun $false -Context "Module 05 State Init" -BootstrapPath $repoBootstrapPath -FailureCode "MODULE05_STATE_INIT_FAILED")
$rbStateLockDir = Join-Path $rbTestRoot "State\scanner_locks"
$rbStateMarker  = Join-Path $rbStateLockDir "persistent-state-marker.txt"
[System.IO.File]::WriteAllText($rbStateMarker, "MOD05_PROTECTED_STATE_SENTINEL`r`n", [System.Text.UTF8Encoding]::new($false))

$rbPreEnvHash      = (Get-FileHash -LiteralPath $rbEnvFile -Algorithm SHA256).Hash.ToLowerInvariant()
$rbPreCertHash     = (Get-FileHash -LiteralPath $rbCertFile -Algorithm SHA256).Hash.ToLowerInvariant()
$rbPreKeyHash      = (Get-FileHash -LiteralPath $rbKeyFile -Algorithm SHA256).Hash.ToLowerInvariant()
$rbPreDbHash       = (Get-FileHash -LiteralPath $rbDbSentinel -Algorithm SHA256).Hash.ToLowerInvariant()
$rbPreStateHash    = (Get-FileHash -LiteralPath $rbStateMarker -Algorithm SHA256).Hash.ToLowerInvariant()
$rbPreStateAclSddl = ([System.IO.Directory]::GetAccessControl($rbStateLockDir, [System.Security.AccessControl.AccessControlSections]::Access)).Sddl

function Assert-Module05ProtectedResourcesUnchanged {
    param([Parameter(Mandatory = $true)][string]$Context)
    if (-not (Test-Path -LiteralPath $rbEnvFile -PathType Leaf) -or ((Get-FileHash -LiteralPath $rbEnvFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $rbPreEnvHash)) {
        throw "MODULE05_PROTECTED_ENV_MUTATED (${Context}): Config\.env was modified or removed."
    }
    if (-not (Test-Path -LiteralPath $rbCertFile -PathType Leaf) -or ((Get-FileHash -LiteralPath $rbCertFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $rbPreCertHash)) {
        throw "MODULE05_PROTECTED_CERT_MUTATED (${Context}): Certs\server.crt was modified or removed."
    }
    if (-not (Test-Path -LiteralPath $rbKeyFile -PathType Leaf) -or ((Get-FileHash -LiteralPath $rbKeyFile -Algorithm SHA256).Hash.ToLowerInvariant() -ne $rbPreKeyHash)) {
        throw "MODULE05_PROTECTED_KEY_MUTATED (${Context}): Certs\server.key was modified or removed."
    }
    if (-not (Test-Path -LiteralPath $rbDbSentinel -PathType Leaf) -or ((Get-FileHash -LiteralPath $rbDbSentinel -Algorithm SHA256).Hash.ToLowerInvariant() -ne $rbPreDbHash)) {
        throw "MODULE05_PROTECTED_DB_MUTATED (${Context}): Database sentinel was modified or removed."
    }
    if (-not (Test-Path -LiteralPath $rbStateMarker -PathType Leaf) -or ((Get-FileHash -LiteralPath $rbStateMarker -Algorithm SHA256).Hash.ToLowerInvariant() -ne $rbPreStateHash)) {
        throw "MODULE05_PROTECTED_STATE_MUTATED (${Context}): Protected State\scanner_locks marker was modified or removed."
    }
    $curStateAclSddl = ([System.IO.Directory]::GetAccessControl($rbStateLockDir, [System.Security.AccessControl.AccessControlSections]::Access)).Sddl
    if ($curStateAclSddl -ne $rbPreStateAclSddl) {
        throw "MODULE05_PROTECTED_STATE_ACL_MUTATED (${Context}): Protected State\scanner_locks ACL SDDL changed."
    }
}

# [HISTORICAL_CHECKOUT_STATIC_VERIFICATION: Static Classification & Schema Floor Verification on Real Git History Commits]
$verifiedHistCommits = @()
foreach ($histSpec in @(
    @{ Commit = "7297ce867133bef666ff338a50318c9b7d1efa3b"; Label = "HOTFIX #20"; ExpectedSchemaFloor = "006" },
    @{ Commit = "8b7eebea6017c72a85c2b6d4c9a9d8e20159502d"; Label = "HOTFIX #23"; ExpectedSchemaFloor = "007" }
)) {
    $histCommit = $histSpec.Commit
    $global:LASTEXITCODE = 0
    & git cat-file -e "$histCommit^{commit}" 2>$null
    if ($LASTEXITCODE -eq 0) {
        $histWorktree = Join-Path $env:TEMP ("sam_att_hist_" + $histCommit.Substring(0, 8))
        if (Test-Path -LiteralPath $histWorktree) {
            & git worktree remove --force $histWorktree 2>$null
            Remove-Item -LiteralPath $histWorktree -Recurse -Force -ErrorAction SilentlyContinue
        }
        & git worktree add --detach $histWorktree $histCommit
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to checkout authentic historical commit $histCommit ($($histSpec.Label))"
        }
        try {
            if (Test-Path -LiteralPath (Join-Path $histWorktree "ScannerReader\ScannerTimeCli.exe")) {
                throw "Authentic historical commit $histCommit ($($histSpec.Label)) must NOT contain ScannerTimeCli.exe"
            }
            [System.IO.File]::WriteAllText((Join-Path $histWorktree "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.0.0","releaseId":"v2.0.0-' + $histCommit.Substring(0, 8) + '","commitSha":"' + $histCommit + '"}' + "`n"), [System.Text.UTF8Encoding]::new($false))
            $histCap = Resolve-SamAttReleaseCapabilityClassification -AppDir $histWorktree
            if (-not $histCap.ok -or $histCap.Classification -ne "LEGACY_PRE_SCANNER_TIME") {
                throw "Authentic historical commit $histCommit ($($histSpec.Label)) failed LEGACY_PRE_SCANNER_TIME classification: $($histCap | ConvertTo-Json -Compress)"
            }
            foreach ($schemaCase in @(
                @{ Label = "007"; Versions = @("001","002","003","004","005","006","007") },
                @{ Label = "008"; Versions = @("001","002","003","004","005","006","007","008") }
            )) {
                $histDbCompat = Test-SamAttRollbackDatabaseCompatibility -ReleaseCapability "LEGACY_PRE_SCANNER_TIME" -TargetSnapshotAppDir $histWorktree -ActiveAppDir $PWD.Path -AppliedSchemaVersions $schemaCase.Versions -TargetCommitSha $histCommit -MariaDbCompatibilityVerified
                if (-not $histDbCompat.ok -or $histDbCompat.RequiredSchemaFloor -ne $histSpec.ExpectedSchemaFloor) {
                    throw "Authentic historical commit $histCommit ($($histSpec.Label)) DB compatibility check failed for applied schema $($schemaCase.Label)"
                }
                if ($histDbCompat.SqliteSandboxVerificationStatus -ne "NOT_VERIFIED" -or $histDbCompat.MariaDbVerificationStatus -ne "NOT_VERIFIED") {
                    throw "P0-02 violation: SqliteSandboxVerificationStatus must not be hardcoded to VERIFIED and bare -MariaDbCompatibilityVerified flag without runtime probe evidence must remain NOT_VERIFIED"
                }
                if ($schemaCase.Label -eq "008" -and (-not $histDbCompat.ForwardMigration008BridgeUsed -or $histDbCompat.MaxBackwardCompatibleSchema -ne "008")) {
                    throw "Migration 008 backward-compatibility bridge telemetry mismatch for $histCommit ($($histSpec.Label))"
                }
            }

            # Negative fail-closed verification: unverified schema 009 & unverified MariaDB runtime evidence must throw
            $neg009Blocked = $false
            try {
                [void](Test-SamAttRollbackDatabaseCompatibility -ReleaseCapability "LEGACY_PRE_SCANNER_TIME" -TargetSnapshotAppDir $histWorktree -ActiveAppDir $PWD.Path -AppliedSchemaVersions @("001","002","003","004","005","006","007","008","009") -TargetCommitSha $histCommit)
            } catch {
                if ($_.Exception.Message -match "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED") { $neg009Blocked = $true }
            }
            if (-not $neg009Blocked) {
                throw "Fail-closed guard failure: Applied schema 009 was not blocked by Test-SamAttRollbackDatabaseCompatibility"
            }

            $negMariaBlocked = $false
            try {
                [void](Test-SamAttRollbackDatabaseCompatibility -ReleaseCapability "LEGACY_PRE_SCANNER_TIME" -TargetSnapshotAppDir $histWorktree -ActiveAppDir $PWD.Path -AppliedSchemaVersions @("001","002","003","004","005","006","007","008") -TargetCommitSha $histCommit -MariaDbCompatibilityVerified -RequireMariaDbRuntimeVerification)
            } catch {
                if ($_.Exception.Message -match "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED") { $negMariaBlocked = $true }
            }
            if (-not $negMariaBlocked) {
                throw "Fail-closed guard failure: RequireMariaDbRuntimeVerification without runtime probe evidence was not blocked"
            }

            $verifiedHistCommits += $histCommit
            Write-Host "[PASS] [HISTORICAL_CHECKOUT_STATIC_VERIFICATION] Verified $($histSpec.Label) ($histCommit, requiredSchemaFloor=$($histSpec.ExpectedSchemaFloor), schemas=007+008, negativeGuards=009+MariaDBRuntime, SqliteSandboxVerificationStatus=NOT_VERIFIED, MariaDbVerificationStatus=NOT_VERIFIED)." -ForegroundColor Green
        } finally {
            & git worktree remove --force $histWorktree 2>$null
            Remove-Item -LiteralPath $histWorktree -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $global:LASTEXITCODE = 0
}

# Complete Scanner Artifact Inventory Definition (sourced from verified authoritative CI release bundle $cleanExtractDir)
$authScannerReaderDir = Join-Path $cleanExtractDir "ScannerReader"
$requiredScannerSyncRuntimeFiles = @(
    "ScannerSyncCli.exe",
    "ScannerSyncCli.dll",
    "ScannerSyncCli.deps.json",
    "ScannerSyncCli.runtimeconfig.json",
    "MySqlConnector.dll",
    "Microsoft.Extensions.DependencyInjection.Abstractions.dll",
    "Microsoft.Extensions.Logging.Abstractions.dll"
)
$requiredScannerNativeSdkFiles = @(
    "FK623Attend.dll",
    "FKAttend.dll",
    "FKPwdEncDec.dll",
    "FKViaDev.dll",
    "LFWViaDev.dll",
    "FpDataConv.dll",
    "FaceDataConv.dll",
    "UniversalOfflineSDK.dll",
    "Interop.RealSvrOcxTcpLib.dll",
    "LIBCURL.DLL",
    "mb.dll",
    "ShockwaveFlashObjects.dll",
    "stdole.dll"
)
$requiredScannerTimeRuntimeFiles = @(
    "ScannerTimeCli.exe",
    "ScannerTimeCli.dll",
    "ScannerTimeCli.deps.json",
    "ScannerTimeCli.runtimeconfig.json",
    "ScannerTimeCli.manifest.json"
)
$legacyScannerArtifactInventory = @($requiredScannerSyncRuntimeFiles + $requiredScannerNativeSdkFiles)
$modernScannerArtifactInventory = @($requiredScannerSyncRuntimeFiles + $requiredScannerNativeSdkFiles + $requiredScannerTimeRuntimeFiles)

function Assert-Module05ModernScannerFixturePreflight {
    param(
        [Parameter(Mandatory = $true)][string]$CandidateAppDir,
        [Parameter(Mandatory = $true)][string]$AuthoritativeBundleDir,
        [string]$FailureCode = "MODERN_FIXTURE_PREFLIGHT_FAILED"
    )
    $issues = New-Object System.Collections.Generic.List[string]
    $candScannerDir = Join-Path $CandidateAppDir "ScannerReader"
    $authScannerDir = Join-Path $AuthoritativeBundleDir "ScannerReader"

    if (-not (Test-Path -LiteralPath $candScannerDir -PathType Container)) {
        [void]$issues.Add("Missing candidate ScannerReader directory '$candScannerDir'")
    }
    if (-not (Test-Path -LiteralPath $authScannerDir -PathType Container)) {
        [void]$issues.Add("Missing authoritative ScannerReader directory '$authScannerDir'")
    }

    # 1. Build union of explicit inventory + authoritative ScannerTimeCli.manifest.json + ScannerSyncCli.deps.json
    $expectedFileSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
    foreach ($fName in $modernScannerArtifactInventory) {
        [void]$expectedFileSet.Add([string]$fName)
    }

    $authManifestPath = Join-Path $authScannerDir "ScannerTimeCli.manifest.json"
    $authManifestObj = $null
    if (Test-Path -LiteralPath $authManifestPath -PathType Leaf) {
        $authManifestObj = Get-Content -LiteralPath $authManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -ne $authManifestObj.runtimeArtifacts) {
            foreach ($p in $authManifestObj.runtimeArtifacts.PSObject.Properties) {
                [void]$expectedFileSet.Add([string]$p.Name)
            }
        }
        if ($null -ne $authManifestObj.nativeSdkDependencies) {
            foreach ($p in $authManifestObj.nativeSdkDependencies.PSObject.Properties) {
                [void]$expectedFileSet.Add([string]$p.Name)
            }
        }
    } else {
        [void]$issues.Add("Missing authoritative ScannerTimeCli.manifest.json at '$authManifestPath'")
    }

    $authSyncDepsPath = Join-Path $authScannerDir "ScannerSyncCli.deps.json"
    if (Test-Path -LiteralPath $authSyncDepsPath -PathType Leaf) {
        $syncDepsObj = Get-Content -LiteralPath $authSyncDepsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $winX86Target = $syncDepsObj.targets.PSObject.Properties[".NETCoreApp,Version=v10.0/win-x86"]
        if ($null -ne $winX86Target -and $null -ne $winX86Target.Value) {
            foreach ($libProp in $winX86Target.Value.PSObject.Properties) {
                if ($null -ne $libProp.Value.runtime) {
                    foreach ($rtProp in $libProp.Value.runtime.PSObject.Properties) {
                        $rtFileName = Split-Path -Leaf ([string]$rtProp.Name)
                        if (-not [string]::IsNullOrWhiteSpace($rtFileName)) {
                            [void]$expectedFileSet.Add($rtFileName)
                        }
                    }
                }
            }
        }
    } else {
        [void]$issues.Add("Missing authoritative ScannerSyncCli.deps.json at '$authSyncDepsPath'")
    }

    # 2. Verify every required file exists in BOTH authoritative bundle and candidate fixture with matching size and SHA-256
    foreach ($reqFile in @($expectedFileSet)) {
        $authFile = Join-Path $authScannerDir $reqFile
        $candFile = Join-Path $candScannerDir $reqFile
        if (-not (Test-Path -LiteralPath $authFile -PathType Leaf)) {
            [void]$issues.Add("Authoritative bundle missing required scanner artifact '$reqFile'")
            continue
        }
        if (-not (Test-Path -LiteralPath $candFile -PathType Leaf)) {
            [void]$issues.Add("Candidate fixture missing required scanner artifact '$reqFile'")
            continue
        }
        $authItem = Get-Item -LiteralPath $authFile -Force
        $candItem = Get-Item -LiteralPath $candFile -Force
        if ($candItem.Length -le 0) {
            [void]$issues.Add("Candidate fixture artifact '$reqFile' is empty (0 bytes)")
        }
        if ($candItem.Length -ne $authItem.Length) {
            [void]$issues.Add("Size mismatch for '$reqFile' (candidate=$($candItem.Length), authoritative=$($authItem.Length))")
        }
        $authSha = (Get-FileHash -LiteralPath $authFile -Algorithm SHA256).Hash.ToLowerInvariant()
        $candSha = (Get-FileHash -LiteralPath $candFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($candSha -ne $authSha) {
            [void]$issues.Add("SHA-256 mismatch against authoritative bundle for '$reqFile' (candidate=$candSha, authoritative=$authSha)")
        }
    }

    # 3. Verify candidate ScannerTimeCli.manifest.json correspondence against candidate files on disk
    $candManifestPath = Join-Path $candScannerDir "ScannerTimeCli.manifest.json"
    if (Test-Path -LiteralPath $candManifestPath -PathType Leaf) {
        try {
            $candMan = Get-Content -LiteralPath $candManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $manifestSections = @()
            if ($null -ne $candMan.runtimeArtifacts) {
                foreach ($p in $candMan.runtimeArtifacts.PSObject.Properties) {
                    $manifestSections += [PSCustomObject]@{ FileName = [string]$p.Name; Meta = $p.Value }
                }
            }
            if ($null -ne $candMan.nativeSdkDependencies) {
                foreach ($p in $candMan.nativeSdkDependencies.PSObject.Properties) {
                    $manifestSections += [PSCustomObject]@{ FileName = [string]$p.Name; Meta = $p.Value }
                }
            }
            foreach ($mEntry in $manifestSections) {
                $mFile = Join-Path $candScannerDir $mEntry.FileName
                if (-not (Test-Path -LiteralPath $mFile -PathType Leaf)) {
                    [void]$issues.Add("Manifest-referenced file '$($mEntry.FileName)' missing on disk")
                } else {
                    $mItem = Get-Item -LiteralPath $mFile -Force
                    $mHash = (Get-FileHash -LiteralPath $mFile -Algorithm SHA256).Hash.ToLowerInvariant()
                    $expLen = [int64]$mEntry.Meta.sizeBytes
                    $expSha = ([string]$mEntry.Meta.sha256).ToLowerInvariant()
                    if ($mItem.Length -ne $expLen) {
                        [void]$issues.Add("Manifest size mismatch for '$($mEntry.FileName)' (expected=$expLen, actual=$($mItem.Length))")
                    }
                    if ($mHash -ne $expSha) {
                        [void]$issues.Add("Manifest SHA-256 mismatch for '$($mEntry.FileName)' (expected=$expSha, actual=$mHash)")
                    }
                }
            }
        } catch {
            [void]$issues.Add("Failed to parse candidate ScannerTimeCli.manifest.json: $($_.Exception.Message)")
        }
    }

    if ($issues.Count -gt 0) {
        throw "${FailureCode}: Modern scanner fixture preflight failed with $($issues.Count) issue(s): $($issues -join '; ')"
    }

    # 4. Run production scanner integrity contract & release capability classification contract
    Assert-SamAttScannerTimeCliIntegrity -RootDir $CandidateAppDir -FailureCode "${FailureCode}_CONTRACT" -ReleaseCapability "SCANNER_TIME_CAPABLE"
    $capRes = Resolve-SamAttReleaseCapabilityClassification -AppDir $CandidateAppDir
    if (-not $capRes.ok -or $capRes.Classification -ne "SCANNER_TIME_CAPABLE") {
        throw "${FailureCode}: Expected SCANNER_TIME_CAPABLE classification during preflight, got $($capRes | ConvertTo-Json -Compress)"
    }
}

# [SYNTHETIC_FIXTURE: Backup & Rollback File Restoration Verification]
# Populate authentic pre-HF24 legacy fixture with complete ScannerSyncCli + native SDK runtime set (and ZERO ScannerTimeCli files) from verified authoritative bundle
$legacyCommit = "7297ce867133bef666ff338a50318c9b7d1efa3b"
[System.IO.File]::WriteAllText((Join-Path $rbApp "package.json"), '{"name":"sam-att-v2-standalone","version":"2.1.12"}' + "`n", [System.Text.UTF8Encoding]::new($false))
Copy-Item -LiteralPath (Join-Path $cleanExtractDir "server.ts") -Destination (Join-Path $rbApp "server.ts") -Force
foreach ($legacyScannerFile in $legacyScannerArtifactInventory) {
    $srcLegacyPath = Join-Path $authScannerReaderDir $legacyScannerFile
    $dstLegacyPath = Join-Path $rbApp ("ScannerReader\" + $legacyScannerFile)
    if (-not (Test-Path -LiteralPath $srcLegacyPath -PathType Leaf)) {
        throw "MODULE05_AUTHORITATIVE_BUNDLE_INCOMPLETE: Missing '$legacyScannerFile' in '$authScannerReaderDir'"
    }
    Copy-Item -LiteralPath $srcLegacyPath -Destination $dstLegacyPath -Force
}
[System.IO.File]::WriteAllText((Join-Path $rbApp "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.1.12","releaseId":"v2.1.12-7297ce86","commitSha":"' + $legacyCommit + '"}' + "`n"), [System.Text.UTF8Encoding]::new($false))
$legacyBackupOut = (& .\scripts\migration\Backup_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -Json) | Out-String
if ($LASTEXITCODE -ne 0) { throw "Failed creating legacy pre-HF24 snapshot: $legacyBackupOut" }
$legacyBackupObj = $legacyBackupOut | ConvertFrom-Json
$legacySnapDir = Join-Path $rbBackup $legacyBackupObj.snapshotName
$legacyCapCheck = Resolve-SamAttReleaseCapabilityClassification -SnapshotDir $legacySnapDir
if (-not $legacyCapCheck.Ok -or $legacyCapCheck.Classification -ne "LEGACY_PRE_SCANNER_TIME") {
    throw "Expected LEGACY_PRE_SCANNER_TIME classification for legacy snapshot, got: $($legacyCapCheck | ConvertTo-Json -Compress)"
}

$module05NegativeTrace = [System.Collections.Generic.List[object]]::new()

function Invoke-Module05ExpectedNegativeAction {
    param(
        [Parameter(Mandatory = $true)][string]$ScenarioId,
        [Parameter(Mandatory = $true)][scriptblock]$Action,
        [Parameter(Mandatory = $true)][string]$ExpectedErrorCode,
        [Parameter(Mandatory = $true)][string]$ExpectedErrorReason,
        [string[]]$AdditionalErrorPatterns = @(),
        [int[]]$AllowedPostInvokeExitCodes = @(0),
        [switch]$VerifyActiveAppUnchanged,
        [switch]$VerifyProtectedResourcesUnchanged,
        [string[]]$CleanupPaths = @(),
        [scriptblock]$CustomPostCheck = $null
    )
    $preLastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    if ($preLastExit -ne 0) {
        throw "MODULE05_NEG_DIRTY_PRE_LASTEXITCODE (${ScenarioId}): Expected PreLastExit=0 before negative scenario, got $preLastExit."
    }

    $threwException = $false
    $caughtMessage = ""
    $actionOutput = ""
    try {
        $actionOutput = (& $Action 2>&1) | Out-String
    } catch {
        $threwException = $true
        $caughtMessage = [string]$_.Exception.Message
    }

    $childExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    $postInvokeLastExit = $childExit
    $combinedDiag = ($caughtMessage + "`n" + $actionOutput).Trim()

    # Condition 1 & 3: Expected failure must occur; unexpected success must be rejected
    if (-not $threwException -and $childExit -eq 0) {
        throw "MODULE05_NEG_UNEXPECTED_SUCCESS (${ScenarioId}): Negative scenario succeeded unexpectedly without throwing or setting non-zero exit code."
    }
    if (-not $threwException) {
        throw "MODULE05_NEG_MISSING_EXCEPTION (${ScenarioId}): Expected terminating exception with code '$ExpectedErrorCode', but action completed without throwing (ChildExit=$childExit). Output: $combinedDiag"
    }

    # Condition 2 & 4: Exact expected error code and reason verified; unexpected failure propagated
    if ($combinedDiag -notmatch [regex]::Escape($ExpectedErrorCode)) {
        throw "MODULE05_NEG_WRONG_ERROR_CODE (${ScenarioId}): Expected error code '$ExpectedErrorCode', got: $combinedDiag"
    }
    if ($combinedDiag -notmatch $ExpectedErrorReason) {
        throw "MODULE05_NEG_WRONG_ERROR_REASON (${ScenarioId}): Expected error reason matching '$ExpectedErrorReason', got: $combinedDiag"
    }
    foreach ($extraPattern in $AdditionalErrorPatterns) {
        if (-not [string]::IsNullOrWhiteSpace($extraPattern) -and ($combinedDiag -notmatch $extraPattern)) {
            throw "MODULE05_NEG_MISSING_DETAIL (${ScenarioId}): Expected diagnostic pattern '$extraPattern', got: $combinedDiag"
        }
    }

    # Condition 5 & 6: Active application hashes unchanged and protected resources unchanged
    if ($VerifyActiveAppUnchanged) {
        Assert-Module05ActiveAppUnchanged -Context $ScenarioId
    } elseif ($VerifyProtectedResourcesUnchanged) {
        Assert-Module05ProtectedResourcesUnchanged -Context $ScenarioId
    }

    if ($null -ne $CustomPostCheck) {
        & $CustomPostCheck
    }

    # Condition 7: Required cleanup succeeds without silent suppression
    $cleanupResult = "NO_CLEANUP_PATHS"
    if ($CleanupPaths.Count -gt 0) {
        $cleanedCount = 0
        foreach ($cp in $CleanupPaths) {
            if ([string]::IsNullOrWhiteSpace($cp)) { continue }
            if (Test-Path -LiteralPath $cp) {
                try {
                    Remove-Item -LiteralPath $cp -Recurse -Force -ErrorAction Stop
                } catch {
                    throw "MODULE05_NEG_CLEANUP_FAILED (${ScenarioId}): Failed to remove '$cp': $($_.Exception.Message)"
                }
                if (Test-Path -LiteralPath $cp) {
                    throw "MODULE05_NEG_CLEANUP_FAILED (${ScenarioId}): Path still exists after Remove-Item: '$cp'"
                }
                $cleanedCount++
            }
        }
        $cleanupResult = "CLEANED_${cleanedCount}_OF_$($CleanupPaths.Count)"
    }

    # Enforce explicit PostInvokeLastExit contract BEFORE normalizing caller $global:LASTEXITCODE = 0
    if ($AllowedPostInvokeExitCodes -notcontains $postInvokeLastExit) {
        throw "MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT (${ScenarioId}): Expected PostInvokeLastExit in [$($AllowedPostInvokeExitCodes -join ',')], got $postInvokeLastExit (ThrewException=$threwException, CombinedDiag=$combinedDiag)"
    }

    # Isolate $global:LASTEXITCODE = 0 strictly AFTER all assertions and cleanup pass
    $global:LASTEXITCODE = 0
    $postAssertLastExit = [int]$global:LASTEXITCODE
    if ($postAssertLastExit -ne 0) {
        throw "MODULE05_NEG_ISOLATION_FAILED (${ScenarioId}): Expected PostAssertLastExit=0, got $postAssertLastExit"
    }

    $traceRecord = [PSCustomObject]@{
        ScenarioId          = $ScenarioId
        ThrewException      = $threwException
        PreLastExit         = $preLastExit
        ChildExit           = $childExit
        PostInvokeLastExit  = $postInvokeLastExit
        ExpectedErrorCode   = $ExpectedErrorCode
        ExpectedErrorReason = $ExpectedErrorReason
        PostAssertLastExit  = $postAssertLastExit
        CleanupResult       = $cleanupResult
    }
    [void]$module05NegativeTrace.Add($traceRecord)
    Write-Host "[INFO] Module 05 Negative Isolation ($ScenarioId): ThrewException=$threwException PreLastExit=$preLastExit ChildExit=$childExit PostInvokeLastExit=$postInvokeLastExit ExpectedErrorCode=$ExpectedErrorCode ExpectedErrorReason=$ExpectedErrorReason PostAssertLastExit=$postAssertLastExit CleanupResult=$cleanupResult" -ForegroundColor DarkCyan
    return $traceRecord
}

# Verify Mandatory Fixture Preflight fails early with a complete list of missing files when fixture is incomplete (e.g. missing ScannerSyncCli.dll + ScannerTimeCli.* as in CI #94)
$incompletePreflightProbeDir = Join-Path $env:TEMP "sam_att_ci_mod05_incomplete_probe_$shortSha"
New-Item -ItemType Directory -Path (Join-Path $incompletePreflightProbeDir "ScannerReader") -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $authScannerReaderDir "ScannerSyncCli.exe"), (Join-Path $authScannerReaderDir "FK623Attend.dll") -Destination (Join-Path $incompletePreflightProbeDir "ScannerReader") -Force
[void](Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "IncompleteFixturePreflight" `
    -Action { Assert-Module05ModernScannerFixturePreflight -CandidateAppDir $incompletePreflightProbeDir -AuthoritativeBundleDir $cleanExtractDir } `
    -ExpectedErrorCode "MODERN_FIXTURE_PREFLIGHT_FAILED" `
    -ExpectedErrorReason "Candidate fixture missing required scanner artifact 'ScannerSyncCli\.dll'" `
    -AdditionalErrorPatterns @("FKAttend\.dll", "MySqlConnector\.dll", "ScannerTimeCli\.exe", "ScannerTimeCli\.manifest\.json") `
    -VerifyProtectedResourcesUnchanged `
    -CleanupPaths @($incompletePreflightProbeDir))

# Upgrade $rbApp to complete modern SCANNER_TIME_CAPABLE by populating ALL required scanner artifacts from verified authoritative CI release bundle ($cleanExtractDir)
Copy-Item -LiteralPath (Join-Path $cleanExtractDir "package.json") -Destination (Join-Path $rbApp "package.json") -Force
Copy-Item -LiteralPath (Join-Path $cleanExtractDir "server.ts") -Destination (Join-Path $rbApp "server.ts") -Force
foreach ($modernScannerFile in $modernScannerArtifactInventory) {
    $srcModernPath = Join-Path $authScannerReaderDir $modernScannerFile
    $dstModernPath = Join-Path $rbApp ("ScannerReader\" + $modernScannerFile)
    if (-not (Test-Path -LiteralPath $srcModernPath -PathType Leaf)) {
        throw "MODULE05_AUTHORITATIVE_BUNDLE_INCOMPLETE: Missing '$modernScannerFile' in '$authScannerReaderDir'"
    }
    Copy-Item -LiteralPath $srcModernPath -Destination $dstModernPath -Force
}
[System.IO.File]::WriteAllText((Join-Path $rbApp "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.1.19","releaseId":"v2.1.19-' + $shortSha + '","commitSha":"' + $actualCommitSha + '"}' + "`n"), [System.Text.UTF8Encoding]::new($false))

# Execute Mandatory Fixture Preflight BEFORE creating modern snapshot
Assert-Module05ModernScannerFixturePreflight -CandidateAppDir $rbApp -AuthoritativeBundleDir $cleanExtractDir
Write-Host "[PASS] Module 05 Mandatory Fixture Preflight: Verified all $($modernScannerArtifactInventory.Count) ScannerSyncCli, native SDK, and ScannerTimeCli artifacts match authoritative CI bundle SHA-256." -ForegroundColor Green

Start-Sleep -Seconds 1
$modernBackupOut = (& .\scripts\migration\Backup_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -Json) | Out-String
if ($LASTEXITCODE -ne 0) { throw "Failed creating modern SCANNER_TIME_CAPABLE snapshot: $modernBackupOut" }
$modernBackupObj = $modernBackupOut | ConvertFrom-Json
$modernSnapDir = Join-Path $rbBackup $modernBackupObj.snapshotName
$modernCapCheck = Resolve-SamAttReleaseCapabilityClassification -SnapshotDir $modernSnapDir
if (-not $modernCapCheck.Ok -or $modernCapCheck.Classification -ne "SCANNER_TIME_CAPABLE") {
    throw "Expected SCANNER_TIME_CAPABLE classification for modern snapshot, got: $($modernCapCheck | ConvertTo-Json -Compress)"
}
Assert-Module05ModernScannerFixturePreflight -CandidateAppDir (Join-Path $modernSnapDir "AppSnapshot") -AuthoritativeBundleDir $cleanExtractDir

# (Test 1 / 4a) Legacy snapshot rollback succeeds and preserves protected resources
& .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $legacySnapDir -SkipServiceRestart
if ($LASTEXITCODE -ne 0) { throw "Rollback to verified LEGACY_PRE_SCANNER_TIME snapshot failed!" }
if (Test-Path -LiteralPath (Join-Path $rbApp "ScannerReader\ScannerTimeCli.exe")) {
    throw "Restored LEGACY_PRE_SCANNER_TIME app must not contain ScannerTimeCli.exe"
}
foreach ($legFile in $legacyScannerArtifactInventory) {
    $restoredLegPath = Join-Path $rbApp ("ScannerReader\" + $legFile)
    if (-not (Test-Path -LiteralPath $restoredLegPath -PathType Leaf)) {
        throw "Legacy rollback failed to restore required ScannerSyncCli artifact '$legFile'"
    }
}
Assert-Module05ProtectedResourcesUnchanged -Context "Test1_LegacySnapshotRollback"

# (Test 2, 3, 4 / 4b) Complete modern snapshot rollback succeeds and restores ScannerSyncCli.exe + dependencies and ScannerTimeCli.exe + dependencies
Remove-Item -LiteralPath (Join-Path $rbApp "ScannerReader\ScannerSyncCli.dll"), (Join-Path $rbApp "ScannerReader\MySqlConnector.dll"), (Join-Path $rbApp "ScannerReader\FKAttend.dll") -Force
& .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $modernSnapDir -SkipServiceRestart
if ($LASTEXITCODE -ne 0) { throw "Rollback to intact SCANNER_TIME_CAPABLE snapshot failed!" }
Assert-Module05ModernScannerFixturePreflight -CandidateAppDir $rbApp -AuthoritativeBundleDir $cleanExtractDir
Assert-Module05ProtectedResourcesUnchanged -Context "Test2_3_4_ModernSnapshotRollback"

# (Test 5 / 4b-2) HOTFIX #24.3.3 FINAL: Execute Rollback_Sam_Att.ps1 from $cleanExtractDir inside a FRESH PowerShell 5.1 process (WorkingDirectory = $env:TEMP, no repo context)
Remove-Item -LiteralPath (Join-Path $rbApp "ScannerReader\ScannerTimeCli.manifest.json"), (Join-Path $rbApp "ScannerReader\ScannerSyncCli.dll") -Force
$freshPsExe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
$cleanRbScript = Join-Path $cleanExtractDir "scripts\migration\Rollback_Sam_Att.ps1"
$freshExtractedRb = Invoke-SamAttNativeCommand -Executable $freshPsExe -Arguments @(
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", $cleanRbScript,
    "-SamAttRoot", $rbTestRoot,
    "-BackupRootDir", $rbBackup,
    "-DeploymentsDir", $rbDeploy,
    "-SnapshotDir", $modernSnapDir,
    "-SkipServiceRestart"
) -WorkingDirectory $env:TEMP -FailureCode "EXTRACTED_BUNDLE_FRESH_PS51_ROLLBACK_FAILED"
if ($freshExtractedRb.ExitCode -ne 0) {
    throw "Fresh PS 5.1 extracted bundle Rollback_Sam_Att.ps1 failed with exit code $($freshExtractedRb.ExitCode)"
}
Assert-Module05ModernScannerFixturePreflight -CandidateAppDir $rbApp -AuthoritativeBundleDir $cleanExtractDir
Assert-Module05ProtectedResourcesUnchanged -Context "Test5_FreshPs51ExtractedBundleRollback"
$regWorkerText = Get-Content -LiteralPath (Join-Path $cleanExtractDir "scripts\Register_UpdateWorker.ps1") -Raw -Encoding UTF8
if (-not $regWorkerText.Contains("scripts\ReleaseIdentity.ps1")) {
    throw "Register_UpdateWorker.ps1 must package scripts\ReleaseIdentity.ps1 for standalone worker Rollback/Backup"
}
Write-Host "[PASS] HOTFIX #24.3.3 & Module 05 Tests 1-5: Legacy rollback, complete modern rollback, ScannerSyncCli + ScannerTimeCli dependency restoration, and fresh PS 5.1 extracted bundle rollback verified." -ForegroundColor Green

# Capture baseline file hashes of active application ($rbApp) to verify zero mutation across all negative rollback tests (Tests 6-11)
$activeAppBaselineHashes = @{}
foreach ($af in @(Get-ChildItem -LiteralPath $rbApp -Recurse -File | Sort-Object FullName)) {
    $activeAppBaselineHashes[$af.FullName] = (Get-FileHash -LiteralPath $af.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Assert-Module05ActiveAppUnchanged {
    param([Parameter(Mandatory = $true)][string]$Context)
    $currentFiles = @(Get-ChildItem -LiteralPath $rbApp -Recurse -File | Sort-Object FullName)
    if ($currentFiles.Count -ne $activeAppBaselineHashes.Count) {
        throw "MODULE05_ACTIVE_APP_MUTATED (${Context}): Active App file count changed from $($activeAppBaselineHashes.Count) to $($currentFiles.Count) during failed rollback."
    }
    foreach ($cf in $currentFiles) {
        if (-not $activeAppBaselineHashes.ContainsKey($cf.FullName)) {
            throw "MODULE05_ACTIVE_APP_MUTATED (${Context}): Unexpected new file '$($cf.FullName)' appeared in Active App during failed rollback."
        }
        $curHash = (Get-FileHash -LiteralPath $cf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($curHash -ne $activeAppBaselineHashes[$cf.FullName]) {
            throw "MODULE05_ACTIVE_APP_MUTATED (${Context}): Active App file '$($cf.FullName)' SHA-256 changed during failed rollback."
        }
    }
    Assert-Module05ProtectedResourcesUnchanged -Context $Context
}

function New-Module05IsolatedSnapshotCopy {
    param(
        [Parameter(Mandatory = $true)][string]$SourceSnapshotDir,
        [Parameter(Mandatory = $true)][string]$Suffix
    )
    $preCopyExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    if ($preCopyExit -ne 0) {
        throw "MODULE05_SNAPSHOT_COPY_DIRTY_PRE_EXIT (${Suffix}): Refusing to copy snapshot while LASTEXITCODE=$preCopyExit (unisolated prior command)."
    }
    $copyDir = Join-Path $rbBackup ("app_snapshot_neg_" + $Suffix + "_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))
    Invoke-SamAttRobocopyMirror -SourceDir $SourceSnapshotDir -DestDir $copyDir -Mirror
    $global:LASTEXITCODE = 0
    Write-Host "[INFO] Module 05 Snapshot Copy ($Suffix): PreLastExit=$preCopyExit PostCopyLastExit=$global:LASTEXITCODE CopyDir=$copyDir" -ForegroundColor DarkGray
    return $copyDir
}

function Update-Module05SnapshotManifestAfterTamper {
    param(
        [Parameter(Mandatory = $true)][string]$SnapshotDir,
        [string[]]$RemovedRelativePaths = @(),
        [string]$UpdatedRelativePath = ""
    )
    $bManPath = Join-Path $SnapshotDir "backup-manifest.json"
    $bManObj = Get-Content -LiteralPath $bManPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($RemovedRelativePaths.Count -gt 0) {
        $bManObj.files = @($bManObj.files | Where-Object { $RemovedRelativePaths -notcontains [string]$_.relativePath })
    }
    if (-not [string]::IsNullOrWhiteSpace($UpdatedRelativePath)) {
        $diskFile = Join-Path (Join-Path $SnapshotDir "AppSnapshot") ($UpdatedRelativePath.Replace('/', '\'))
        $diskItem = Get-Item -LiteralPath $diskFile -Force
        $diskHash = (Get-FileHash -LiteralPath $diskFile -Algorithm SHA256).Hash
        foreach ($fEntry in @($bManObj.files)) {
            if ([string]$fEntry.relativePath -eq $UpdatedRelativePath) {
                $fEntry.sizeBytes = [int64]$diskItem.Length
                $fEntry.sha256    = $diskHash
            }
        }
    }
    $bManObj.requiredFilesCount = @($bManObj.files).Count
    [System.IO.File]::WriteAllText($bManPath, (($bManObj | ConvertTo-Json -Depth 6) + "`n"), [System.Text.UTF8Encoding]::new($false))
    $newBManSha = (Get-FileHash -LiteralPath $bManPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText("$bManPath.sha256", "$newBManSha`n", [System.Text.UTF8Encoding]::new($false))
}

# Direct Contract Check A: Optional offline DB probe captures non-zero native cli-preflight.ts exit code internally (PreflightProbeExitCode = 1) while normalizing caller LASTEXITCODE = 0
$offlineProbeResult = Get-SamAttAppliedDatabaseMigrations `
    -SamAttRoot $rbTestRoot `
    -AppDir $rbApp `
    -AllowFallbackToDiskWhenOfflineSandbox `
    -FailureCode "MODULE05_OPTIONAL_DB_PROBE_UNEXPECTED_FAIL"
if ($LASTEXITCODE -ne 0) {
    throw "MODULE05_OPTIONAL_DB_PROBE_LEAKED_EXIT: Expected caller LASTEXITCODE=0 after optional offline DB fallback probe, got $LASTEXITCODE."
}
if (-not $offlineProbeResult.ok -or
    $offlineProbeResult.Source -ne "OFFLINE_SANDBOX_DISK_MIGRATIONS" -or
    -not $offlineProbeResult.PreflightProbeExecuted -or
    $null -eq $offlineProbeResult.PreflightProbeExitCode -or
    [int]$offlineProbeResult.PreflightProbeExitCode -eq 0) {
    throw "MODULE05_OPTIONAL_DB_PROBE_CONTRACT_FAILED: Expected OFFLINE_SANDBOX_DISK_MIGRATIONS with PreflightProbeExecuted=True and non-zero PreflightProbeExitCode, got $($offlineProbeResult | ConvertTo-Json -Compress)"
}
Write-Host "[PASS] Module 05 OptionalOfflineDbProbeContract: Source=$($offlineProbeResult.Source) PreflightProbeExecuted=$($offlineProbeResult.PreflightProbeExecuted) PreflightProbeExitCode=$($offlineProbeResult.PreflightProbeExitCode) CallerLASTEXITCODE=$LASTEXITCODE" -ForegroundColor Green

# Direct Contract Check B: Mandatory DB probe (without -AllowFallbackToDiskWhenOfflineSandbox) fails closed when cli-preflight.ts returns non-zero while keeping caller LASTEXITCODE normalized
$mandatoryDbProbeThrew = $false
$mandatoryDbProbeMsg = ""
try {
    [void](Get-SamAttAppliedDatabaseMigrations `
        -SamAttRoot $rbTestRoot `
        -AppDir $rbApp `
        -FailureCode "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED")
} catch {
    $mandatoryDbProbeThrew = $true
    $mandatoryDbProbeMsg = [string]$_.Exception.Message
}
$mandatoryDbProbePostExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
if (-not $mandatoryDbProbeThrew -or
    $mandatoryDbProbeMsg -notmatch "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED" -or
    $mandatoryDbProbeMsg -notmatch "PreflightProbeExecuted=True" -or
    $mandatoryDbProbeMsg -notmatch "PreflightProbeExitCode=1" -or
    $mandatoryDbProbePostExit -ne 0) {
    throw "MODULE05_MANDATORY_DB_PROBE_CONTRACT_FAILED: Expected fail-closed ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED with PreflightProbeExecuted=True, PreflightProbeExitCode=1, and normalized LASTEXITCODE=0 (Threw=$mandatoryDbProbeThrew, PostExit=$mandatoryDbProbePostExit, Msg=$mandatoryDbProbeMsg)"
}
Write-Host "[PASS] Module 05 MandatoryDbProbeFailClosedContract: Enforced ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED with PreflightProbeExitCode=1 and CallerLASTEXITCODE=$mandatoryDbProbePostExit" -ForegroundColor Green

# (Test 6a) Missing ScannerSyncCli.dll on disk (unmanifested deletion) fails closed at Test-SnapshotIntegrityBeforeStop (ReleaseIdentity.ps1:509) without mutating active app
$negSnap6a = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "missing_sync_dll_disk"
Remove-Item -LiteralPath (Join-Path $negSnap6a "AppSnapshot\ScannerReader\ScannerSyncCli.dll") -Force
[void](Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "Test6a_MissingScannerSyncCliDllDisk" `
    -Action { & .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $negSnap6a -SkipServiceRestart } `
    -ExpectedErrorCode "SNAPSHOT_FILE_MISSING" `
    -ExpectedErrorReason "Required file 'ScannerReader/ScannerSyncCli\.dll' listed in manifest is missing" `
    -VerifyActiveAppUnchanged `
    -CleanupPaths @($negSnap6a))

# (Test 6b) Missing ScannerSyncCli.dll with resigned backup-manifest runs Get-SamAttAppliedDatabaseMigrations (cli-preflight.ts runs internally with PreflightProbeExitCode=1 and finally normalizes caller LASTEXITCODE=0) and fails closed via terminating throw at Assert-SamAttScannerTimeCliIntegrity (BootstrapRuntime.ps1:497)
$negSnap6b = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "missing_sync_dll_manifest"
Remove-Item -LiteralPath (Join-Path $negSnap6b "AppSnapshot\ScannerReader\ScannerSyncCli.dll") -Force
Update-Module05SnapshotManifestAfterTamper -SnapshotDir $negSnap6b -RemovedRelativePaths @("ScannerReader/ScannerSyncCli.dll")
$trace6b = Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "Test6b_MissingScannerSyncCliDllContract" `
    -Action { & .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $negSnap6b -SkipServiceRestart } `
    -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
    -ExpectedErrorReason "Missing scanner artifact 'ScannerSyncCli\.dll' at '" `
    -VerifyActiveAppUnchanged `
    -CleanupPaths @($negSnap6b)
if (-not $trace6b.ThrewException -or $trace6b.PostInvokeLastExit -ne 0 -or $trace6b.PostAssertLastExit -ne 0) {
    throw "Test 6b exit-code contract violation: expected ThrewException=True, PostInvokeLastExit=0 (normalized after offline cli-preflight.ts), and PostAssertLastExit=0, got $($trace6b | ConvertTo-Json -Compress)"
}

# (Test 7) Missing required ScannerTimeCli artifact (ScannerTimeCli.dll) fails closed via terminating throw at Assert-SamAttScannerTimeCliIntegrity (BootstrapRuntime.ps1:497) with normalized caller LASTEXITCODE=0 and without mutating active app
$negSnap7 = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "missing_time_dll"
Remove-Item -LiteralPath (Join-Path $negSnap7 "AppSnapshot\ScannerReader\ScannerTimeCli.dll") -Force
Update-Module05SnapshotManifestAfterTamper -SnapshotDir $negSnap7 -RemovedRelativePaths @("ScannerReader/ScannerTimeCli.dll")
$trace7 = Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "Test7_MissingScannerTimeCliDll" `
    -Action { & .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $negSnap7 -SkipServiceRestart } `
    -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
    -ExpectedErrorReason "Missing scanner artifact 'ScannerTimeCli\.dll' at '" `
    -VerifyActiveAppUnchanged `
    -CleanupPaths @($negSnap7)
if (-not $trace7.ThrewException -or $trace7.PostInvokeLastExit -ne 0 -or $trace7.PostAssertLastExit -ne 0) {
    throw "Test 7 exit-code contract violation: expected ThrewException=True, PostInvokeLastExit=0, and PostAssertLastExit=0, got $($trace7 | ConvertTo-Json -Compress)"
}

# (Test 8a) Modified scanner binary (ScannerTimeCli.exe) fails backup-manifest SHA-256 verification before stop (ReleaseIdentity.ps1:529) without mutating active app
$negSnap8a = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "tampered_time_exe_raw"
$tamperedExe8a = Join-Path $negSnap8a "AppSnapshot\ScannerReader\ScannerTimeCli.exe"
$exeBytes8a = [System.IO.File]::ReadAllBytes($tamperedExe8a)
$exeBytes8a[$exeBytes8a.Length - 1] = [byte]($exeBytes8a[$exeBytes8a.Length - 1] -bxor 0xFF)
[System.IO.File]::WriteAllBytes($tamperedExe8a, $exeBytes8a)
[void](Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "Test8a_TamperedScannerTimeCliExe" `
    -Action { & .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $negSnap8a -SkipServiceRestart } `
    -ExpectedErrorCode "SNAPSHOT_FILE_HASH_MISMATCH" `
    -ExpectedErrorReason "File 'ScannerReader/ScannerTimeCli\.exe' failed SHA-256 verification" `
    -VerifyActiveAppUnchanged `
    -CleanupPaths @($negSnap8a))

# (Test 8b) Modified ScannerSyncCli.dll with resigned backup-manifest fails ScannerTimeCli.manifest.json SHA-256 verification via terminating throw (BootstrapRuntime.ps1:509) with normalized caller LASTEXITCODE=0
$negSnap8b = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "tampered_sync_dll_resigned"
$tamperedDll8b = Join-Path $negSnap8b "AppSnapshot\ScannerReader\ScannerSyncCli.dll"
$dllBytes8b = [System.IO.File]::ReadAllBytes($tamperedDll8b)
$dllBytes8b[$dllBytes8b.Length - 1] = [byte]($dllBytes8b[$dllBytes8b.Length - 1] -bxor 0xFF)
[System.IO.File]::WriteAllBytes($tamperedDll8b, $dllBytes8b)
Update-Module05SnapshotManifestAfterTamper -SnapshotDir $negSnap8b -UpdatedRelativePath "ScannerReader/ScannerSyncCli.dll"
$trace8b = Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "Test8b_TamperedScannerSyncCliDll" `
    -Action { & .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $negSnap8b -SkipServiceRestart } `
    -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
    -ExpectedErrorReason "SHA-256 mismatch for 'ScannerSyncCli\.dll' in '" `
    -VerifyActiveAppUnchanged `
    -CleanupPaths @($negSnap8b)
if (-not $trace8b.ThrewException -or $trace8b.PostInvokeLastExit -ne 0 -or $trace8b.PostAssertLastExit -ne 0) {
    throw "Test 8b exit-code contract violation: expected ThrewException=True, PostInvokeLastExit=0, and PostAssertLastExit=0, got $($trace8b | ConvertTo-Json -Compress)"
}

# (Test 9 / 4c) Missing modern manifest cannot downgrade the snapshot to LEGACY_PRE_SCANNER_TIME; MUST fail closed via terminating throw at Assert-SamAttScannerTimeCliIntegrity (BootstrapRuntime.ps1:421: "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing ScannerTimeCli.manifest.json in '$scannerReaderDir'.") with normalized caller LASTEXITCODE=0
$negSnap9 = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "missing_modern_manifest"
Remove-Item -LiteralPath (Join-Path $negSnap9 "AppSnapshot\ScannerReader\ScannerTimeCli.manifest.json") -Force
Update-Module05SnapshotManifestAfterTamper -SnapshotDir $negSnap9 -RemovedRelativePaths @("ScannerReader/ScannerTimeCli.manifest.json")
$negSnap9Cap = Resolve-SamAttReleaseCapabilityClassification -SnapshotDir $negSnap9
if (-not $negSnap9Cap.ok -or $negSnap9Cap.Classification -ne "SCANNER_TIME_CAPABLE") {
    throw "Test 9 failed: Deleting ScannerTimeCli.manifest.json from modern snapshot must keep classification as SCANNER_TIME_CAPABLE, got: $($negSnap9Cap | ConvertTo-Json -Compress)"
}
$trace9 = Invoke-Module05ExpectedNegativeAction `
    -ScenarioId "Test9_MissingModernManifestNoDowngrade" `
    -Action { & .\scripts\migration\Rollback_Sam_Att.ps1 -SamAttRoot $rbTestRoot -BackupRootDir $rbBackup -DeploymentsDir $rbDeploy -SnapshotDir $negSnap9 -SkipServiceRestart } `
    -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
    -ExpectedErrorReason "Missing ScannerTimeCli\.manifest\.json in '" `
    -AdditionalErrorPatterns @("ScannerReader") `
    -VerifyActiveAppUnchanged `
    -CleanupPaths @($negSnap9)
if (-not $trace9.ThrewException -or $trace9.PostInvokeLastExit -ne 0 -or $trace9.PostAssertLastExit -ne 0) {
    throw "Test 9 exit-code contract violation: expected ThrewException=True, PostInvokeLastExit=0, and PostAssertLastExit=0, got $($trace9 | ConvertTo-Json -Compress)"
}
if ($module05NegativeTrace.Count -ne 7) {
    throw "Expected exactly 7 isolated negative Module 05 traces (IncompleteFixturePreflight, Test 6a, Test 6b, Test 7, Test 8a, Test 8b, Test 9), got $($module05NegativeTrace.Count)"
}

# (Test 9b) Out-of-process child PowerShell invocation (powershell.exe -File Rollback_Sam_Att.ps1) MUST exit non-zero at the OS process boundary when rejecting missing modern manifest, preserve Active App & protected resources, clean temp copy, and isolate caller LASTEXITCODE = 0
$negSnap9b = New-Module05IsolatedSnapshotCopy -SourceSnapshotDir $modernSnapDir -Suffix "outofproc_missing_manifest"
Remove-Item -LiteralPath (Join-Path $negSnap9b "AppSnapshot\ScannerReader\ScannerTimeCli.manifest.json") -Force
Update-Module05SnapshotManifestAfterTamper -SnapshotDir $negSnap9b -RemovedRelativePaths @("ScannerReader/ScannerTimeCli.manifest.json")
try {
    $outProcRb = Invoke-SamAttNativeCommand -Executable $freshPsExe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $cleanRbScript,
        "-SamAttRoot", $rbTestRoot,
        "-BackupRootDir", $rbBackup,
        "-DeploymentsDir", $rbDeploy,
        "-SnapshotDir", $negSnap9b,
        "-SkipServiceRestart"
    ) -WorkingDirectory $env:TEMP -AllowNonZeroExit
    $outProcCombined = ([string]$outProcRb.StdOut + "`n" + [string]$outProcRb.StdErr).Trim()
    if ($outProcRb.ExitCode -eq 0) {
        throw "Test9b_OutOfProcessChildRollbackExitNonZero FAILED: Child powershell.exe must exit non-zero on ROLLBACK_SCANNER_ARTIFACT_TAMPERED, got ExitCode=0. Output: $outProcCombined"
    }
    if ($outProcCombined -notmatch "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" -or $outProcCombined -notmatch "Missing ScannerTimeCli\.manifest\.json in '") {
        throw "Test9b_OutOfProcessChildRollbackExitNonZero FAILED: Child powershell.exe output missing expected ROLLBACK_SCANNER_ARTIFACT_TAMPERED diagnostic. Output: $outProcCombined"
    }
    Assert-Module05ActiveAppUnchanged -Context "Test9b_OutOfProcessChildRollbackExitNonZero"
    Write-Host "[PASS] Module 05 Test9b_OutOfProcessChildRollbackExitNonZero: ChildExit=$($outProcRb.ExitCode) ErrorCode=ROLLBACK_SCANNER_ARTIFACT_TAMPERED CallerPostAssertLastExit=0" -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $negSnap9b) {
        Remove-Item -LiteralPath $negSnap9b -Recurse -Force -ErrorAction Stop
        if (Test-Path -LiteralPath $negSnap9b) {
            throw "MODULE05_NEG_CLEANUP_FAILED (Test9b_OutOfProcessChildRollbackExitNonZero): Path still exists after Remove-Item: '$negSnap9b'"
        }
    }
    $global:LASTEXITCODE = 0
}
Write-Host "[PASS] Module 05 Tests 6-11: All 7 in-process negative rollback & preflight scenarios ($($module05NegativeTrace.Count)/7, ThrewException=True, PostInvokeLastExit=0, PostAssertLastExit=0), OptionalOfflineDbProbeContract (PreflightProbeExitCode=1, CallerLASTEXITCODE=0), MandatoryDbProbeFailClosedContract, Out-of-Process Child Non-Zero Exit (Test9b), active app immutability, and protected DB/.env/Certs/State preservation verified." -ForegroundColor Green

# ====================================================================
# Mandatory Windows PowerShell 5.1 Self-Test Matrix (M05-ST01..M05-ST10)
# ====================================================================
Write-Host "=== Module 05 Exit-Code Isolation Self-Test Matrix (M05-ST01..M05-ST10) ===" -ForegroundColor Cyan

# M05-ST01: If a negative rollback unexpectedly succeeds, the test fails closed
$st01Rejected = $false
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST01_UnexpectedSuccess" `
        -Action { $global:LASTEXITCODE = 0; Write-Output "UNEXPECTED_OK" } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll")
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_UNEXPECTED_SUCCESS") {
        $st01Rejected = $true
    }
}
if (-not $st01Rejected) {
    throw "M05-ST01 FAILED: Invoke-Module05ExpectedNegativeAction must reject unexpected success."
}

# M05-ST02: If a negative rollback fails with the wrong error code, the test fails closed and does not reset LASTEXITCODE
$st02Rejected = $false
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST02_WrongErrorCode" `
        -Action { $global:LASTEXITCODE = 1; throw "UNRELATED_ERROR_CODE: Missing scanner artifact 'ScannerSyncCli.dll'" } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll")
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_WRONG_ERROR_CODE" -and $global:LASTEXITCODE -eq 1) {
        $st02Rejected = $true
    }
}
$global:LASTEXITCODE = 0
if (-not $st02Rejected) {
    throw "M05-ST02 FAILED: Invoke-Module05ExpectedNegativeAction must reject wrong error code and preserve non-zero LASTEXITCODE."
}

# M05-ST03: If a negative rollback fails with the wrong error reason, the test fails closed and does not reset LASTEXITCODE
$st03Rejected = $false
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST03_WrongErrorReason" `
        -Action { $global:LASTEXITCODE = 1; throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'WrongFile.dll'" } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll")
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_WRONG_ERROR_REASON" -and $global:LASTEXITCODE -eq 1) {
        $st03Rejected = $true
    }
}
$global:LASTEXITCODE = 0
if (-not $st03Rejected) {
    throw "M05-ST03 FAILED: Invoke-Module05ExpectedNegativeAction must reject wrong error reason and preserve non-zero LASTEXITCODE."
}

# M05-ST04: If an unexpected native command fails (sets LASTEXITCODE != 0 without expected exception or leaves dirty PreLastExit), the test fails closed
$st04aRejected = $false
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST04a_NativeNonZeroWithoutThrow" `
        -Action { $global:LASTEXITCODE = 1; Write-Output "NATIVE_EXIT_ONLY" } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll")
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_MISSING_EXCEPTION" -and $global:LASTEXITCODE -eq 1) {
        $st04aRejected = $true
    }
}
$global:LASTEXITCODE = 0
$st04bRejected = $false
try {
    $global:LASTEXITCODE = 1
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST04b_DirtyPreLastExit" `
        -Action { throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: ScannerSyncCli.dll" } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll")
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_DIRTY_PRE_LASTEXITCODE") {
        $st04bRejected = $true
    }
}
$global:LASTEXITCODE = 0
if (-not ($st04aRejected -and $st04bRejected)) {
    throw "M05-ST04 FAILED: Invoke-Module05ExpectedNegativeAction must reject unexpected native non-zero exit and dirty PreLastExit."
}

# M05-ST05: If protected resources or active app are modified during negative rollback, the test fails closed before resetting LASTEXITCODE
$st05Rejected = $false
$origEnvBytesSt05 = [System.IO.File]::ReadAllBytes($rbEnvFile)
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST05_ProtectedResourceMutated" `
        -Action {
            $global:LASTEXITCODE = 1
            [System.IO.File]::WriteAllText($rbEnvFile, "TAMPERED_ENV=1`n", [System.Text.UTF8Encoding]::new($false))
            throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'"
        } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll" `
        -VerifyActiveAppUnchanged)
} catch {
    if ($_.Exception.Message -match "MODULE05_PROTECTED_ENV_MUTATED" -and $global:LASTEXITCODE -eq 1) {
        $st05Rejected = $true
    }
} finally {
    [System.IO.File]::WriteAllBytes($rbEnvFile, $origEnvBytesSt05)
    $global:LASTEXITCODE = 0
}
Assert-Module05ActiveAppUnchanged -Context "M05_ST05_PostRestoreVerify"
if (-not $st05Rejected) {
    throw "M05-ST05 FAILED: Invoke-Module05ExpectedNegativeAction must fail closed when protected resources are modified."
}

# M05-ST06: If cleanup fails (e.g. CustomPostCheck / cleanup error), the test fails closed before resetting LASTEXITCODE
$st06Rejected = $false
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST06_CleanupFailure" `
        -Action {
            $global:LASTEXITCODE = 1
            throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'"
        } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll" `
        -CustomPostCheck { throw "MODULE05_NEG_CLEANUP_FAILED (M05_ST06_CleanupFailure): Simulated locked handle during cleanup" })
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_CLEANUP_FAILED" -and $global:LASTEXITCODE -eq 1) {
        $st06Rejected = $true
    }
}
$global:LASTEXITCODE = 0
if (-not $st06Rejected) {
    throw "M05-ST06 FAILED: Invoke-Module05ExpectedNegativeAction must fail closed when cleanup fails and keep non-zero LASTEXITCODE."
}

# M05-ST07: When all assertions pass, LASTEXITCODE is 0
if ($LASTEXITCODE -ne 0) {
    throw "M05-ST07 FAILED: Expected LASTEXITCODE=0 after all positive and isolated negative checks, got $LASTEXITCODE."
}

# M05-ST08: If an unhandled LASTEXITCODE=1 reaches completion in a fresh PS 5.1 child probe, MODULE0405_UNEXPECTED_LASTEXITCODE triggers
$st08ProbePath = Join-Path $env:TEMP "sam_att_m05_st08_boundary_probe_$shortSha.ps1"
$st08Lines = @(
    '$ErrorActionPreference = "Stop"',
    '$global:LASTEXITCODE = 1',
    'if ($LASTEXITCODE -ne 0) {',
    '  throw "MODULE0405_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE) at completion boundary."',
    '}',
    'exit 0'
)
[System.IO.File]::WriteAllText($st08ProbePath, (($st08Lines -join "`r`n") + "`r`n"), [System.Text.UTF8Encoding]::new($false))
try {
    $st08Res = Invoke-SamAttNativeCommand -Executable $freshPsExe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $st08ProbePath
    ) -WorkingDirectory $env:TEMP -AllowNonZeroExit
    $global:LASTEXITCODE = 0
    $st08Combined = ([string]$st08Res.StdOut + "`n" + [string]$st08Res.StdErr).Trim()
    if ($st08Res.ExitCode -eq 0 -or $st08Combined -notmatch "MODULE0405_UNEXPECTED_LASTEXITCODE") {
        throw "M05-ST08 FAILED: Unhandled LASTEXITCODE=1 must fail closed with MODULE0405_UNEXPECTED_LASTEXITCODE (ExitCode=$($st08Res.ExitCode), Output=$st08Combined)"
    }
} finally {
    if (Test-Path -LiteralPath $st08ProbePath) {
        Remove-Item -LiteralPath $st08ProbePath -Force -ErrorAction Stop
    }
}
# M05-ST09: If a scenario declaring AllowedPostInvokeExitCodes=@(0) leaks LASTEXITCODE=1 after throwing, Invoke-Module05ExpectedNegativeAction fails closed with MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT and preserves LASTEXITCODE=1
$st09Rejected = $false
try {
    [void](Invoke-Module05ExpectedNegativeAction `
        -ScenarioId "M05_ST09_UnexpectedPostInvokeExitLeak" `
        -Action { $global:LASTEXITCODE = 1; throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'" } `
        -ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" `
        -ExpectedErrorReason "ScannerSyncCli\.dll")
} catch {
    if ($_.Exception.Message -match "MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT" -and $global:LASTEXITCODE -eq 1) {
        $st09Rejected = $true
    }
}
$global:LASTEXITCODE = 0
if (-not $st09Rejected) {
    throw "M05-ST09 FAILED: Invoke-Module05ExpectedNegativeAction must fail closed on unexpected leaked PostInvokeLastExit=1 when AllowedPostInvokeExitCodes=@(0)."
}

# M05-ST10: Subsequent clean positive probe after isolated negative failures succeeds with caller LASTEXITCODE=0
$st10Result = Get-SamAttAppliedDatabaseMigrations `
    -SamAttRoot $rbTestRoot `
    -AppDir $rbApp `
    -AllowFallbackToDiskWhenOfflineSandbox `
    -FailureCode "M05_ST10_SUBSEQUENT_POSITIVE_FAILED"
if ($LASTEXITCODE -ne 0 -or -not $st10Result.ok -or @($st10Result.AppliedSchemaVersions).Count -eq 0) {
    throw "M05-ST10 FAILED: Subsequent positive operation after isolated negative failures must complete with LASTEXITCODE=0 (got $LASTEXITCODE)."
}

Write-Host "[PASS] Module 05 Exit-Code Isolation Self-Test Matrix (M05-ST01..M05-ST10): All 10 fail-closed, boundary, leak-rejection, and clean-recovery checks verified." -ForegroundColor Green

# (Test 12 / 4d) P1-04 Evidence Classification Check: report ActualHistoricalRollbackStatus = "NOT_VERIFIED" when full historical build->activate->healthcheck->rollback cycle was not executed
$rbEvidence = Get-SamAttLegacyRollbackVerificationEvidence -SyntheticFixtureRollbackVerified -HistoricalCheckoutStaticVerified:($verifiedHistCommits.Count -gt 0) -VerifiedHistoricalCommits $verifiedHistCommits
if ($rbEvidence.SyntheticFixtureStatus -ne "VERIFIED" -or $rbEvidence.ActualHistoricalRollbackStatus -ne "NOT_VERIFIED") {
    throw "P1-04 violation: ActualHistoricalRollbackStatus must be NOT_VERIFIED when only static historical checkout classification and synthetic fixture rollback were executed!"
}
Write-Host "[PASS] Module 05 & P1-04 (Test 12): SyntheticFixtureStatus=$($rbEvidence.SyntheticFixtureStatus), HistoricalCheckoutStaticVerificationStatus=$($rbEvidence.HistoricalCheckoutStaticVerificationStatus), ActualHistoricalRollbackStatus=$($rbEvidence.ActualHistoricalRollbackStatus)." -ForegroundColor Green

$preFinalCleanupExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
foreach ($modRmDir in @($stageBundleApp, $cleanExtractDir, $hf20UpgradeTestRoot, $rbTestRoot)) {
    if (Test-Path -LiteralPath $modRmDir) {
        Remove-Item -LiteralPath $modRmDir -Recurse -Force -ErrorAction Stop
    }
}

# Verify authoritative release bundle directory and all 4 required artifacts exist, are non-empty, and remain intact after cleanup
if (-not (Test-Path -LiteralPath $bundleRoot -PathType Container)) {
    throw "RELEASE_BUNDLE_DIR_MISSING_AFTER_CLEANUP: Release bundle directory missing at '$bundleRoot'."
}
$absBundleRoot = [System.IO.Path]::GetFullPath($bundleRoot)
$expectedUploadDir = [System.IO.Path]::GetFullPath((Join-Path $expectedRunnerTemp "sam_att_ci_release_bundle"))
if (-not [string]::Equals($absBundleRoot.TrimEnd('\', '/'), $expectedUploadDir.TrimEnd('\', '/'), [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "RELEASE_BUNDLE_UPLOAD_PATH_MISMATCH: Bundle directory '$absBundleRoot' does not match upload-artifact directory '$expectedUploadDir'."
}

$requiredBundleArtifacts = @(
    @{ Label = "Release ZIP"; Path = $zipPath; ExpectedName = $zipName },
    @{ Label = "Release ZIP .sha256"; Path = $zipShaPath; ExpectedName = "$zipName.sha256" },
    @{ Label = "build-provenance.json"; Path = $provDstPath; ExpectedName = "build-provenance.json" },
    @{ Label = "ScannerTimeCli.manifest.json"; Path = $manDstPath; ExpectedName = "ScannerTimeCli.manifest.json" }
)
foreach ($artifactSpec in $requiredBundleArtifacts) {
    if (-not (Test-Path -LiteralPath $artifactSpec.Path -PathType Leaf)) {
        throw "RELEASE_BUNDLE_ARTIFACT_MISSING: Required artifact '$($artifactSpec.Label)' ($($artifactSpec.ExpectedName)) is missing at '$($artifactSpec.Path)' after cleanup."
    }
    $artifactItem = Get-Item -LiteralPath $artifactSpec.Path -ErrorAction Stop
    if ($artifactItem.Length -le 0) {
        throw "RELEASE_BUNDLE_ARTIFACT_EMPTY: Required artifact '$($artifactSpec.Label)' ($($artifactSpec.ExpectedName)) is empty (0 bytes) at '$($artifactSpec.Path)'."
    }
}

$recalcZipSha256 = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($recalcZipSha256 -ne $zipSha256) {
    throw "RELEASE_BUNDLE_ZIP_SHA256_DRIFT: Recalculated ZIP SHA-256 ($recalcZipSha256) does not match initial package SHA-256 ($zipSha256)."
}
$shaFileRaw = (Get-Content -LiteralPath $zipShaPath -Raw -Encoding UTF8).Trim()
$expectedShaLine = "$recalcZipSha256  $zipName"
if (-not [string]::Equals($shaFileRaw, $expectedShaLine, [System.StringComparison]::Ordinal)) {
    throw "RELEASE_BUNDLE_CHECKSUM_FILE_MISMATCH: Checksum file '$zipShaPath' content '$shaFileRaw' does not match expected '$expectedShaLine'."
}
$finalProvObj = Get-Content -LiteralPath $provDstPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $finalProvObj -or
    [string]$finalProvObj.releasePackageFileName -ne $zipName -or
    ([string]$finalProvObj.releasePackageSha256).ToLowerInvariant() -ne $recalcZipSha256 -or
    ([string]$finalProvObj.sourceCommitSha).ToLowerInvariant() -ne $actualCommitSha -or
    $null -eq $finalProvObj.artifactFiles -or
    $null -eq $finalProvObj.nativeSdkFiles) {
    throw "RELEASE_BUNDLE_PROVENANCE_MISMATCH: build-provenance.json metadata (file='$($finalProvObj.releasePackageFileName)', sha256='$($finalProvObj.releasePackageSha256)', commit='$($finalProvObj.sourceCommitSha)') does not match recalculated ZIP ($zipName, sha256=$recalcZipSha256, commit=$actualCommitSha)."
}
$finalManBytes = [System.IO.File]::ReadAllBytes($manDstPath)
if ($finalManBytes.Length -ge 3 -and $finalManBytes[0] -eq 0xEF -and $finalManBytes[1] -eq 0xBB -and $finalManBytes[2] -eq 0xBF) {
    throw "RELEASE_BUNDLE_MANIFEST_BOM_DETECTED: ScannerTimeCli.manifest.json in '$bundleRoot' must be UTF-8 without BOM."
}
if ($finalManBytes -contains 13) {
    throw "RELEASE_BUNDLE_MANIFEST_CRLF_DETECTED: ScannerTimeCli.manifest.json in '$bundleRoot' must contain zero CR (0x0D) bytes."
}
$finalProvBytes = [System.IO.File]::ReadAllBytes($provDstPath)
if ($finalProvBytes.Length -ge 3 -and $finalProvBytes[0] -eq 0xEF -and $finalProvBytes[1] -eq 0xBB -and $finalProvBytes[2] -eq 0xBF) {
    throw "RELEASE_BUNDLE_PROVENANCE_BOM_DETECTED: build-provenance.json in '$bundleRoot' must be UTF-8 without BOM."
}
if ($finalProvBytes -contains 13) {
    throw "RELEASE_BUNDLE_PROVENANCE_CRLF_DETECTED: build-provenance.json in '$bundleRoot' must contain zero CR (0x0D) bytes."
}
$finalManObj = Get-Content -LiteralPath $manDstPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $finalManObj -or
    $null -eq $finalManObj.runtimeArtifacts -or
    $null -eq $finalManObj.nativeSdkDependencies -or
    $null -eq $finalManObj.buildProvenance -or
    ([string]$finalManObj.buildProvenance.sourceCommitSha).ToLowerInvariant() -ne $actualCommitSha) {
    throw "RELEASE_BUNDLE_MANIFEST_INVALID: ScannerTimeCli.manifest.json in '$bundleRoot' does not match actual generated manifest schema (runtimeArtifacts, nativeSdkDependencies, buildProvenance.sourceCommitSha)."
}

Write-Host "=== Authoritative Release Bundle Post-Cleanup Verification (Pre-Upload) ===" -ForegroundColor Cyan
Write-Host "Bundle Directory (Absolute) : $absBundleRoot" -ForegroundColor Cyan
Write-Host "RUNNER_TEMP (Verified)      : $normRunnerTempEnv" -ForegroundColor Cyan
foreach ($artifactSpec in $requiredBundleArtifacts) {
    $fi = Get-Item -LiteralPath $artifactSpec.Path -ErrorAction Stop
    $fSha = (Get-FileHash -LiteralPath $fi.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Host ("  [ARTIFACT] {0,-36} | Size={1,10} bytes | SHA256={2}" -f $fi.Name, $fi.Length, $fSha) -ForegroundColor Green
}

$postFinalCleanupExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
Write-Host "[INFO] Module 04/05 Final Cleanup & Completion Boundary: PreCleanupLastExit=$preFinalCleanupExit PostCleanupLastExit=$postFinalCleanupExit" -ForegroundColor DarkCyan
if ($LASTEXITCODE -ne 0) {
    throw "MODULE0405_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE) at completion boundary."
}
exit 0
