<#
.SYNOPSIS
    Sam_Att V2 Standalone - Targeted Windows PowerShell 5.1 Gate 7n Acceptance Harness (V1.0.7)
.DESCRIPTION
    Executes the complete Gate 7n Prebuilt Deployment Compatibility, Scoped Robocopy Copy Policy,
    Package Completeness (Pre-ZIP & Post-Extract + Isolated cli-migrate/cli-preflight),
    Empty/Whitespace Argument Transport, Dual-Mode Node.js Argv Round-Trip (node -e & node probe.cjs),
    12-Check Real Read-Only DryRun (with VerifiedFileCount > 0), 15-Case Negative DryRun Matrix,
    and Worker+Bootstrap Failure Recovery suite independently before the full Windows Upgrade Regression Harness
    (default 3 consecutive iterations). Does NOT replace, skip, or weaken Full CI.
#>
[CmdletBinding()]
param(
    [string]$WorkspaceRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$NodeExecutablePath = "",
    [string]$ExpectedNodeVersion = "",
    [ValidateRange(1, 10)]
    [int]$Iterations = 3
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "BootstrapRuntime.ps1")

if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) {
    $env:SAM_ATT_EXPECTED_NODE_VERSION = $ExpectedNodeVersion
}
$nodeInfo = Resolve-SamAttNodeRuntime -ExplicitPath $NodeExecutablePath -ExpectedVersion $ExpectedNodeVersion
$env:NODE_EXECUTABLE_PATH = $nodeInfo.NodeExe
if (-not [string]::IsNullOrWhiteSpace($nodeInfo.NodeDir) -and (Test-Path -LiteralPath $nodeInfo.NodeDir)) {
    $env:PATH = "$($nodeInfo.NodeDir);$($env:PATH)"
}

$ps51Exe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not (Test-Path -LiteralPath $ps51Exe -PathType Leaf)) {
    throw "GATE7N_TARGETED_PS51_MISSING: Windows PowerShell 5.1 executable not found at '$ps51Exe'."
}

$targetCommit = "0123456789abcdef0123456789abcdef01234567"
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($null -ne $gitCmd) {
    $gitRes = Invoke-SamAttNativeCommand -Executable $gitCmd.Source -Arguments @("rev-parse", "HEAD") -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "GATE7N_GIT_HEAD"
    $global:LASTEXITCODE = 0
    if ($gitRes.ExitCode -eq 0) {
        $headCand = ($gitRes.StdOut | Out-String).Trim().ToLowerInvariant()
        if ($headCand -match '^[a-f0-9]{40}$') {
            $targetCommit = $headCand
        }
    }
}

$upgradeSafePs1 = Join-Path $WorkspaceRoot "scripts\Upgrade_Production_Safe.ps1"
$utf8NoBom7n = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Assert-Targeted7nCondition {
    param(
        [bool]$Condition,
        [string]$Message
    )
    if (-not $Condition) {
        throw "GATE7N_TARGETED_ASSERTION_FAILED: $Message"
    }
}

function Invoke-Targeted7nExpectedNegative {
    param(
        [Parameter(Mandatory = $true)][string]$SiteName,
        [Parameter(Mandatory = $true)][scriptblock]$Action,
        [string[]]$RequiredErrorPatterns = @()
    )
    $threw = $false
    $caughtMsg = ""
    try {
        [void](& $Action)
    } catch {
        $threw = $true
        $caughtMsg = [string]$_.Exception.Message
    }
    $global:LASTEXITCODE = 0
    Assert-Targeted7nCondition $threw "${SiteName}: Expected negative action to throw, but it succeeded."
    foreach ($pat in $RequiredErrorPatterns) {
        if ([string]::IsNullOrWhiteSpace($pat)) { continue }
        Assert-Targeted7nCondition ($caughtMsg -match $pat) "${SiteName}: Expected error matching '$pat', got '$caughtMsg'"
    }
}

function Assert-Targeted7nDryRunFailClosed {
    param(
        [Parameter(Mandatory = $true)][string]$CaseId,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$ScriptArguments,
        [Parameter(Mandatory = $true)][string[]]$ExpectedFailedChecks,
        [bool]$ExpectedReadOnlyVerified = $true,
        [string]$ExpectedErrorCode = "",
        [string]$ExpectedDetailPattern = ""
    )
    $res = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments (@(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgradeSafePs1
    ) + $ScriptArguments + @("-DryRun", "-Json")) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode ("GATE7N_TARGETED_NEG_" + ($CaseId -replace '[^A-Za-z0-9_]', '_'))
    $exitCode = [int]$res.ExitCode
    $global:LASTEXITCODE = 0
    $rawOut = ($res.StdOut | Out-String).Trim()
    $rawErr = ($res.StdErr | Out-String).Trim()
    $safeOut = Protect-SamAttLogText -Text $rawOut
    $safeErr = Protect-SamAttLogText -Text $rawErr
    $diagSnap = "ExitCode=$exitCode; StdOut=[$safeOut]; StdErr=[$safeErr]"
    Assert-Targeted7nCondition ($exitCode -eq 1) "${CaseId}: DryRun fail-closed must exit 1 ($diagSnap)"
    Assert-Targeted7nCondition (-not [string]::IsNullOrWhiteSpace($rawOut)) "${CaseId}: DryRun fail-closed StdOut must contain JSON ($diagSnap)"
    Assert-Targeted7nCondition ($rawOut.StartsWith("{") -and $rawOut.EndsWith("}")) "${CaseId}: DryRun -Json StdOut must be a single clean JSON object ($diagSnap)"
    $parsed = $null
    try {
        $parsed = $rawOut | ConvertFrom-Json
    } catch {
        Assert-Targeted7nCondition $false "${CaseId}: DryRun StdOut is not valid JSON ($($_.Exception.Message)): $diagSnap"
    }
    Assert-Targeted7nCondition ($null -ne $parsed) "${CaseId}: Parsed DryRun JSON must not be null ($diagSnap)"
    Assert-Targeted7nCondition ($parsed.ok -eq $false -and $parsed.dryRun -eq $true -and $parsed.allPreconditionsVerified -eq $false) "${CaseId}: DryRun fail-closed JSON must report ok=false, dryRun=true, allPreconditionsVerified=false ($diagSnap)"
    $fcList = @($parsed.failedChecks)
    Assert-Targeted7nCondition ($fcList.Count -gt 0) "${CaseId}: DryRun fail-closed JSON must report non-empty failedChecks ($diagSnap)"
    foreach ($expFc in $ExpectedFailedChecks) {
        Assert-Targeted7nCondition ($fcList -contains $expFc) "${CaseId}: failedChecks must include '$expFc' (got [$($fcList -join ', ')]): $diagSnap"
    }
    Assert-Targeted7nCondition ($null -ne $parsed.checks) "${CaseId}: DryRun JSON must include checks object ($diagSnap)"
    foreach ($reqCheckKey in @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")) {
        Assert-Targeted7nCondition ($null -ne $parsed.checks.PSObject.Properties[$reqCheckKey]) "${CaseId}: DryRun checks object missing '$reqCheckKey' ($diagSnap)"
    }
    Assert-Targeted7nCondition ($parsed.readOnlyVerified -is [bool] -and $parsed.readOnlyVerified -eq $ExpectedReadOnlyVerified) "${CaseId}: DryRun readOnlyVerified must equal $ExpectedReadOnlyVerified (got '$($parsed.readOnlyVerified)'): $diagSnap"
    if (-not [string]::IsNullOrWhiteSpace($ExpectedErrorCode)) {
        Assert-Targeted7nCondition ([string]$parsed.errorCode -eq $ExpectedErrorCode) "${CaseId}: Expected errorCode '$ExpectedErrorCode', got '$($parsed.errorCode)' ($diagSnap)"
    }
    if (-not [string]::IsNullOrWhiteSpace($ExpectedDetailPattern)) {
        $detailCorpus = [string]$parsed.error
        foreach ($expFc in $ExpectedFailedChecks) {
            if ($null -ne $parsed.checks.PSObject.Properties[$expFc] -and $null -ne $parsed.checks.$expFc.PSObject.Properties["detail"]) {
                $detailCorpus += " " + [string]$parsed.checks.$expFc.detail
            }
        }
        Assert-Targeted7nCondition ($detailCorpus -match $ExpectedDetailPattern) "${CaseId}: Expected failure detail matching '$ExpectedDetailPattern' (got '$detailCorpus'): $diagSnap"
    }
    foreach ($secTok in @("gate7n_real_dryrun_ephemeral_secret_32bytes_ok", "ci_upgrade_test_signing_secret_minimum_32_bytes_ok", 'Keep#Protected$Password123')) {
        Assert-Targeted7nCondition ((-not $rawOut.Contains($secTok)) -and (-not $rawErr.Contains($secTok))) "${CaseId}: DryRun output must NEVER leak raw secrets!"
    }
    return $parsed
}

Write-Host ("=== [Targeted Windows Gate 7n Acceptance V1.0.7] Node={0} ({1}), Commit={2}, Iterations={3} ===" -f $nodeInfo.NodeExe, $nodeInfo.NodeVersion, $targetCommit, $Iterations) -ForegroundColor Cyan

$allIterationsPassed = $false

for ($iter = 1; $iter -le $Iterations; $iter++) {
    Write-Host ("--- [Targeted Gate 7n Iteration {0}/{1}] ---" -f $iter, $Iterations) -ForegroundColor Cyan
    $iterTempRaw = Join-Path $env:TEMP ("sam_att_gate7n_targeted_" + $iter + "_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
    New-Item -ItemType Directory -Path $iterTempRaw -Force | Out-Null
    $iterTemp = Resolve-SamAttCanonicalLongPath -Path $iterTempRaw
    $iterPassed = $false

    try {
        # 7n-01: Upgrade_Production_Safe.ps1 AST + 7-bit ASCII
        $upgSafeAst = Test-SamAttScriptParamBlockAst -ScriptPath $upgradeSafePs1 -ExpectedParameters @("SamAttRoot", "BackupRootDir", "DeploymentsDir", "SourceArchivePath", "ApprovedReleaseId", "ApprovedReleasesPath", "TargetCommit", "DryRun") -RequireParamBlock -RequireAscii -FailureCode "UPGRADE_SAFE_AST_INVALID"
        Assert-Targeted7nCondition ($upgSafeAst.Ok -and $upgSafeAst.HasParamBlock -and $upgSafeAst.ParseErrorCount -eq 0) "7n-01: Upgrade_Production_Safe.ps1 must pass PS 5.1 AST + 7-bit ASCII validation"
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-01 Upgrade_Production_Safe.ps1 AST & 7-bit ASCII" -f $iter, $Iterations) -ForegroundColor Green

        # 7n-02 & 7n-02b & 7n-a/b/c: Prebuilt classification, canonical short/long path, manifest/winsw/dist tamper
        $pbStageProbe = Join-Path $iterTemp "gate7n_prebuilt_probe"
        New-Item -ItemType Directory -Path (Join-Path $pbStageProbe "backend\src\config"), (Join-Path $pbStageProbe "backend\src\database"), (Join-Path $pbStageProbe "backend\src\modules\deployment"), (Join-Path $pbStageProbe "database\migrations"), (Join-Path $pbStageProbe "dist\assets"), (Join-Path $pbStageProbe "Config") -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\application.config.example.json") -Destination (Join-Path $pbStageProbe "Config\application.config.example.json") -Force
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\winsw-sam-att.template.xml") -Destination (Join-Path $pbStageProbe "Config\winsw-sam-att.template.xml") -Force
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "database\migrations\008_department_shift_submissions.sql") -Destination (Join-Path $pbStageProbe "database\migrations\008_department_shift_submissions.sql") -Force
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "package.json"), '{"name":"sam-att-v2-standalone","version":"2.0.0"}', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "server.ts"), 'export const ok = true;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "approved-releases.json"), '{"autoUpdate":false,"approvedReleases":[]}', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "build-provenance.json"), ("{`"commitSha`":`"$targetCommit`"}"), $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\app.ts"), 'export const createExpressApp = () => ({});', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\server.ts"), 'export const s = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\config\env.ts"), 'export const e = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\config\release.ts"), 'export const r = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\database\adapter.ts"), 'export const d = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\database\cli-preflight.ts"), 'export const p = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\modules\deployment\cli-stage.ts"), 'export const c = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\modules\deployment\isolatedStaging.ts"), 'export const i = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\modules\deployment\releasePolicy.ts"), 'export const rp = 1;', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "dist\index.html"), '<!doctype html><html><body><script type="module" src="./assets/index.js"></script></body></html>', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "dist\assets\index.js"), 'console.log("ok");', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "release-manifest.json"), ("{`"schemaVersion`":1,`"version`":`"2.0.0`",`"commitSha`":`"$targetCommit`",`"prebuilt`":true,`"selfContained`":false,`"autoUpdate`":false}"), $utf8NoBom7n)
        $pbMap7n = [ordered]@{}
        foreach ($pf7n in @(Get-ChildItem -LiteralPath $pbStageProbe -Recurse -File | Sort-Object FullName)) {
            $rel7n = Get-SamAttCanonicalRelativePath -BaseDir $pbStageProbe -FullPath $pf7n.FullName -FailureCode "GATE7N_RELPATH_ERROR"
            $pbMap7n[$rel7n] = (Get-FileHash -LiteralPath $pf7n.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        $pbIntJson = ([ordered]@{ schemaVersion = 1; algorithm = "SHA-256"; fileCount = $pbMap7n.Count; files = $pbMap7n } | ConvertTo-Json -Depth 4) + "`n"
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), $pbIntJson, $utf8NoBom7n)

        $pbClass7n = Resolve-SamAttPackageDeploymentMode -RootDir $pbStageProbe -ExpectedCommitSha $targetCommit -FailureCode "GATE7N_PREBUILT_FAIL"
        Assert-Targeted7nCondition ($pbClass7n.Mode -eq "VERIFIED_PREBUILT" -and $pbClass7n.IsPrebuilt) "7n-02: Must classify as VERIFIED_PREBUILT"
        Assert-SamAttRequiredFilesComplete -RootDir $pbStageProbe -RequireDist -PackageMode AUTO -FailureCode "GATE7N_REQ_FAIL"

        $shortProbeBuf = New-Object System.Text.StringBuilder(4096)
        $shortProbeLen = [SamAttWin32PathUtil]::GetShortPathNameW($pbStageProbe, $shortProbeBuf, [uint32]4096)
        $pbStageProbeShort = if ($shortProbeLen -gt 0) { $shortProbeBuf.ToString() } else { Join-Path $iterTempRaw "gate7n_prebuilt_probe" }
        $longApprovedChild = Resolve-SamAttCanonicalLongPath -Path (Join-Path $pbStageProbe "approved-releases.json")
        $relFromShortBase = Get-SamAttCanonicalRelativePath -BaseDir $pbStageProbeShort -FullPath $longApprovedChild -FailureCode "GATE7N_SHORTPATH_REL_ERROR"
        Assert-Targeted7nCondition ($relFromShortBase -ceq "approved-releases.json") "7n-02b: Short-path base vs long-path child mismatch (got '$relFromShortBase')"
        $intValid7n = Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbeShort
        Assert-Targeted7nCondition ($intValid7n.Ok -eq $true -and [int]$intValid7n.VerifiedFileCount -gt 0 -and [int]$intValid7n.VerifiedFileCount -eq $pbMap7n.Count -and [int]$intValid7n.FileCount -eq $pbMap7n.Count) ("7n-02b: Manifest validation with short-path RootDir must report exact VerifiedFileCount=$($pbMap7n.Count) (got VerifiedFileCount=$($intValid7n.VerifiedFileCount), FileCount=$($intValid7n.FileCount))")
        Invoke-Targeted7nExpectedNegative -SiteName "7n-02b:OutsideBase" -RequiredErrorPatterns @("RELATIVE_PATH_BASE_MISMATCH") -Action {
            Get-SamAttCanonicalRelativePath -BaseDir $pbStageProbe -FullPath (Join-Path $WorkspaceRoot "package.json")
        }

        # 7n-a: Expanded File Integrity Manifest negative matrix (tampered, empty, malformed hash, missing file, duplicate normalized path, traversal)
        $origServerContent7n = [System.IO.File]::ReadAllText((Join-Path $pbStageProbe "server.ts"), [System.Text.Encoding]::UTF8)
        $origManifestContent7n = [System.IO.File]::ReadAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), [System.Text.Encoding]::UTF8)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "server.ts"), 'export const tampered = true;', $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-a:ManifestTamper" -RequiredErrorPatterns @("PREBUILT_INTEGRITY_HASH_MISMATCH") -Action {
            Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
        }
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "server.ts"), $origServerContent7n, $utf8NoBom7n)

        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), '{"schemaVersion":1,"algorithm":"SHA-256","fileCount":0,"files":{}}', $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-a2:EmptyManifest" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
            Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
        }

        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), '{"schemaVersion":1,"algorithm":"SHA-256","fileCount":1,"files":{"server.ts":"not-a-valid-sha256"}}', $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-a3:MalformedHash" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
            Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
        }

        $missingFileSha7n = ("a" * 64)
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), ("{`"schemaVersion`":1,`"algorithm`":`"SHA-256`",`"fileCount`":1,`"files`":{`"does-not-exist.ts`":`"$missingFileSha7n`"}}"), $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-a4:MissingListedFile" -RequiredErrorPatterns @("PREBUILT_INTEGRITY_HASH_MISMATCH") -Action {
            Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
        }

        $appSha7n = $pbMap7n["backend/src/app.ts"]
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), ("{`"schemaVersion`":1,`"algorithm`":`"SHA-256`",`"fileCount`":2,`"files`":{`"backend/src/app.ts`":`"$appSha7n`",`"backend\\src\\app.ts`":`"$appSha7n`"}}"), $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-a5:DuplicateNormalizedPath" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
            Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
        }

        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), ("{`"schemaVersion`":1,`"algorithm`":`"SHA-256`",`"fileCount`":1,`"files`":{`"../escape.txt`":`"$missingFileSha7n`"}}"), $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-a6:TraversalPath" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
            Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
        }
        [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), $origManifestContent7n, $utf8NoBom7n)

        # 7n-02c-copy-policy: V1.0.7 Scoped Robocopy Regression Tests (AppRoot protection vs SourceSubtree backend\src\config preservation)
        $cpTestRoot = Join-Path $iterTemp "gate7n_copy_policy"
        $cpSrcRoot  = Join-Path $cpTestRoot "src_app"
        $cpDstApp   = Join-Path $cpTestRoot "dst_app"
        $cpDstSub   = Join-Path $cpTestRoot "dst_backend_src"
        New-Item -ItemType Directory -Path (Join-Path $cpSrcRoot "Config"), (Join-Path $cpSrcRoot "Certs"), (Join-Path $cpSrcRoot "Logs"), (Join-Path $cpSrcRoot "State"), (Join-Path $cpSrcRoot "Data"), (Join-Path $cpSrcRoot "backend\src\config\nested"), (Join-Path $cpSrcRoot "backend\src\database"), (Join-Path $cpDstApp "Config"), (Join-Path $cpDstApp "Certs") -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Config\.env"), "JWT_SECRET=source_secret_must_never_copy`r`n", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Certs\server.key"), "SOURCE-PRIVATE-KEY-NEVER-COPY", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Certs\server.pem"), "SOURCE-PEM-NEVER-COPY", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Logs\app.log"), "runtime-log-line", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "State\scanner.lock"), "runtime-lock", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Data\prod.sqlite"), "sqlite-bytes", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Data\prod.sqlite-wal"), "sqlite-wal-bytes", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\env.ts"), "export const loadConfig = () => ({ ok: true });", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\release.ts"), "export const releaseInfo = 'v2';", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\nested\deep.ts"), "export const deep = 42;", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\database\cli-migrate.ts"), "export const migrate = true;", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\.env"), "STRAY_SECRET=must_be_excluded", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\leak.key"), "STRAY_KEY=must_be_excluded", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\temp.sqlite"), "STRAY_DB=must_be_excluded", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpDstApp "Config\.env"), "JWT_SECRET=existing_prod_config_must_stay_untouched`r`n", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $cpDstApp "Certs\server.key"), "EXISTING-PROD-KEY-UNTOUCHED", $utf8NoBom7n)
        $preDstEnvSha7n = (Get-FileHash -LiteralPath (Join-Path $cpDstApp "Config\.env") -Algorithm SHA256).Hash.ToLowerInvariant()
        $preDstKeySha7n = (Get-FileHash -LiteralPath (Join-Path $cpDstApp "Certs\server.key") -Algorithm SHA256).Hash.ToLowerInvariant()
        $srcEnvTsSha7n  = (Get-FileHash -LiteralPath (Join-Path $cpSrcRoot "backend\src\config\env.ts") -Algorithm SHA256).Hash.ToLowerInvariant()
        $srcRelTsSha7n  = (Get-FileHash -LiteralPath (Join-Path $cpSrcRoot "backend\src\config\release.ts") -Algorithm SHA256).Hash.ToLowerInvariant()
        $srcDeepTsSha7n = (Get-FileHash -LiteralPath (Join-Path $cpSrcRoot "backend\src\config\nested\deep.ts") -Algorithm SHA256).Hash.ToLowerInvariant()

        # Copy Policy A: AppRoot mode protects destination Config/.env & Certs/server.key, excludes Logs/State/Data/*.sqlite, preserves backend\src\config\*
        Invoke-SamAttRobocopyMirror -SourceDir $cpSrcRoot -DestDir $cpDstApp -CopyScope AppRoot -Mirror -FailureCode "GATE7N_COPY_POLICY_APPROOT"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "Config\.env") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preDstEnvSha7n) "7n-02c: AppRoot copy must leave destination Config\.env untouched"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "Certs\server.key") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preDstKeySha7n) "7n-02c: AppRoot copy must leave destination Certs\server.key untouched"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Certs\server.pem"))) "7n-02c: AppRoot copy must exclude Certs\server.pem"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Logs\app.log"))) "7n-02c: AppRoot copy must exclude root Logs"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "State\scanner.lock"))) "7n-02c: AppRoot copy must exclude root State"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Data\prod.sqlite"))) "7n-02c: AppRoot copy must exclude SQLite DB files"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Data\prod.sqlite-wal"))) "7n-02c: AppRoot copy must exclude SQLite WAL files"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "backend\src\config\env.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcEnvTsSha7n) "7n-02c: AppRoot copy must preserve backend\src\config\env.ts with exact SHA-256"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "backend\src\config\release.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcRelTsSha7n) "7n-02c: AppRoot copy must preserve backend\src\config\release.ts with exact SHA-256"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "backend\src\config\nested\deep.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcDeepTsSha7n) "7n-02c: AppRoot copy must preserve nested backend\src\config\nested\deep.ts"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "backend\src\config\.env"))) "7n-02c: AppRoot copy must exclude stray .env inside source tree"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "backend\src\config\leak.key"))) "7n-02c: AppRoot copy must exclude stray .key inside source tree"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "backend\src\config\temp.sqlite"))) "7n-02c: AppRoot copy must exclude stray .sqlite inside source tree"

        # Copy Policy B: SourceSubtree mode copies backend\src\config\* without accidental Config exclusion while still blocking secrets & sqlite files
        Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $cpSrcRoot "backend\src") -DestDir $cpDstSub -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_COPY_POLICY_SUBTREE"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstSub "config\env.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcEnvTsSha7n) "7n-02c: SourceSubtree copy of backend\src must preserve config\env.ts with exact SHA-256"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstSub "config\release.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcRelTsSha7n) "7n-02c: SourceSubtree copy of backend\src must preserve config\release.ts with exact SHA-256"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $cpDstSub "config\nested\deep.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcDeepTsSha7n) "7n-02c: SourceSubtree copy of backend\src must preserve nested config\nested\deep.ts"
        Assert-Targeted7nCondition (Test-Path -LiteralPath (Join-Path $cpDstSub "database\cli-migrate.ts") -PathType Leaf) "7n-02c: SourceSubtree copy must preserve database\cli-migrate.ts"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstSub "config\.env"))) "7n-02c: SourceSubtree copy must STILL exclude stray .env secret files"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstSub "config\leak.key"))) "7n-02c: SourceSubtree copy must STILL exclude stray .key secret files"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $cpDstSub "config\temp.sqlite"))) "7n-02c: SourceSubtree copy must STILL exclude stray .sqlite files"

        # Copy Policy C: Fail closed when combining -CopyScope SourceSubtree with -IncludeApprovedConfigTemplates
        Invoke-Targeted7nExpectedNegative -SiteName "7n-02c:InvalidSubtreeTemplates" -RequiredErrorPatterns @("CopyScope is AppRoot") -Action {
            Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $cpSrcRoot "backend\src") -DestDir $cpDstSub -CopyScope SourceSubtree -IncludeApprovedConfigTemplates -FailureCode "GATE7N_COPY_POLICY_GUARD"
        }

        $rtProbe7n = Join-Path $iterTemp "gate7n_rt_probe"
        New-Item -ItemType Directory -Path (Join-Path $rtProbe7n "Runtime\Node"), (Join-Path $rtProbe7n "Service\WinSW") -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Runtime\Node\node.exe"), "stub-node-binary", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Service\WinSW\SamAttV2Standalone.exe"), "stub-winsw-binary", $utf8NoBom7n)
        $stubNodeSha7n = (Get-FileHash -LiteralPath (Join-Path $rtProbe7n "Runtime\Node\node.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
        $stubWinSha7n  = (Get-FileHash -LiteralPath (Join-Path $rtProbe7n "Service\WinSW\SamAttV2Standalone.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
        $rtManOk7n = ([ordered]@{ nodeVersion = "v26.13.1"; nodeArch = "x64"; nodeExeSha256 = $stubNodeSha7n; winsw = [ordered]@{ sha256 = $stubWinSha7n } } | ConvertTo-Json -Depth 4)
        [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Runtime\Node\runtime-manifest.json"), $rtManOk7n, $utf8NoBom7n)
        $rtRes7n = Assert-SamAttPrivateRuntimeManifestValid -RootDir $rtProbe7n
        Assert-Targeted7nCondition ($rtRes7n.Ok -eq $true -and $rtRes7n.WinswSha256 -eq $stubWinSha7n) "7n-b: Nested winsw.sha256 must verify cleanly"
        [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Service\WinSW\SamAttV2Standalone.exe"), "tampered-winsw-binary", $utf8NoBom7n)
        Invoke-Targeted7nExpectedNegative -SiteName "7n-b:WinswTamper" -RequiredErrorPatterns @("PRIVATE_RUNTIME_HASH_MISMATCH") -Action {
            Assert-SamAttPrivateRuntimeManifestValid -RootDir $rtProbe7n
        }

        Remove-Item -LiteralPath (Join-Path $pbStageProbe "dist\assets\index.js") -Force
        Invoke-Targeted7nExpectedNegative -SiteName "7n-c:MissingDistAsset" -RequiredErrorPatterns @("PREBUILT_DIST_ASSET_MISSING") -Action {
            Assert-SamAttDistAssetsComplete -RootDir $pbStageProbe
        }
        Remove-Item -LiteralPath (Join-Path $pbStageProbe "dist\index.html") -Force
        Invoke-Targeted7nExpectedNegative -SiteName "7n-c:MissingDistIndex" -RequiredErrorPatterns @("PREBUILT_DIST_INDEX_MISSING") -Action {
            Assert-SamAttDistAssetsComplete -RootDir $pbStageProbe
        }
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-02 / 7n-02b / 7n-02c-copy-policy / 7n-a(1..6) / 7n-b / 7n-c Verified" -f $iter, $Iterations) -ForegroundColor Green

        # 7n-04a: Original negative DryRun + empty/whitespace deployments + floating ref
        $emptyProdRoot = Join-Path $iterTemp "empty_prod_root"
        $emptyProdDeploy = Join-Path $iterTemp "empty_prod_deploy"
        New-Item -ItemType Directory -Path $emptyProdRoot, $emptyProdDeploy -Force | Out-Null

        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04a" -ScriptArguments @(
            "-SamAttRoot", $emptyProdRoot,
            "-DeploymentsDir", $emptyProdDeploy
        ) -ExpectedFailedChecks @("approvedReleasePolicy", "artifactSha256") -ExpectedReadOnlyVerified $true)
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04a-empty-deployments" -ScriptArguments @(
            "-SamAttRoot", $emptyProdRoot,
            "-DeploymentsDir", ""
        ) -ExpectedFailedChecks @("preValidation") -ExpectedReadOnlyVerified $false -ExpectedErrorCode "INVALID_REQUIRED_PATH")
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04a-whitespace-deployments" -ScriptArguments @(
            "-SamAttRoot", $emptyProdRoot,
            "-DeploymentsDir", "   "
        ) -ExpectedFailedChecks @("preValidation") -ExpectedReadOnlyVerified $false -ExpectedErrorCode "INVALID_REQUIRED_PATH")
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04a-floating-ref" -ScriptArguments @(
            "-SamAttRoot", $emptyProdRoot,
            "-DeploymentsDir", $emptyProdDeploy,
            "-TargetCommit", "main"
        ) -ExpectedFailedChecks @("preValidation") -ExpectedReadOnlyVerified $false -ExpectedErrorCode "FLOATING_REF_FORBIDDEN")
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-04a Original DryRun Fail-Closed, Empty/Whitespace Deployments & Floating Ref" -f $iter, $Iterations) -ForegroundColor Green

        # 7n-04a-argv-roundtrip: PS51 (-File) + Node Mode 1 (node -e --) + Node Mode 2 (node probe.cjs)
        $argvProbeDir = Join-Path $iterTemp "gate7n_argv_roundtrip"
        New-Item -ItemType Directory -Path $argvProbeDir -Force | Out-Null
        $argvProbePs1 = Join-Path $argvProbeDir "probe_argv_roundtrip.ps1"
        $argvProbeSrc = @(
            'param(',
            '    [AllowEmptyString()][string]$EmptyVal = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$SpaceOnlyVal = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$SpacedPath = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$QuotedVal = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$TrailingSlashSpaced = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$TrailingSlashPlain = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$WinAbsPath = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$UnicodePath = "DEFAULT_NOT_BOUND",',
            '    [AllowEmptyString()][string]$OptionalVal = "OPTIONAL_DEFAULT_SENTINEL"',
            ')',
            '$b64 = [ordered]@{',
            '    EmptyVal            = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($EmptyVal))',
            '    SpaceOnlyVal        = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($SpaceOnlyVal))',
            '    SpacedPath          = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($SpacedPath))',
            '    QuotedVal           = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($QuotedVal))',
            '    TrailingSlashSpaced = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($TrailingSlashSpaced))',
            '    TrailingSlashPlain  = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($TrailingSlashPlain))',
            '    WinAbsPath          = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($WinAbsPath))',
            '    UnicodePath         = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($UnicodePath))',
            '    OptionalVal         = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($OptionalVal))',
            '}',
            'Write-Output ($b64 | ConvertTo-Json -Compress)'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($argvProbePs1, ($argvProbeSrc + "`r`n"), $utf8NoBom7n)

        $unicodeTestPath7n = "C:\Temp\SamAtt_" + [char]0x0E17 + [char]0x0E14 + [char]0x0E2A + [char]0x0E2D + [char]0x0E1A + "_" + [char]0x03B1 + [char]0x03B2
        $expectedArgvMap7n = [ordered]@{
            EmptyVal            = ""
            SpaceOnlyVal        = "   "
            SpacedPath          = "C:\Program Files\Sam Att\Deploy Dir"
            QuotedVal           = 'arg "quoted" value'
            TrailingSlashSpaced = "C:\Dir With Space\"
            TrailingSlashPlain  = "C:\PlainDir\"
            WinAbsPath          = "D:\WebApps\Sam_Att"
            UnicodePath         = $unicodeTestPath7n
            OptionalVal         = "OPTIONAL_DEFAULT_SENTINEL"
        }
        $psArgvProbeRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $argvProbePs1,
            "-EmptyVal", $expectedArgvMap7n.EmptyVal,
            "-SpaceOnlyVal", $expectedArgvMap7n.SpaceOnlyVal,
            "-SpacedPath", $expectedArgvMap7n.SpacedPath,
            "-QuotedVal", $expectedArgvMap7n.QuotedVal,
            "-TrailingSlashSpaced", $expectedArgvMap7n.TrailingSlashSpaced,
            "-TrailingSlashPlain", $expectedArgvMap7n.TrailingSlashPlain,
            "-WinAbsPath", $expectedArgvMap7n.WinAbsPath,
            "-UnicodePath", $expectedArgvMap7n.UnicodePath
        ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_TARGETED_ARGV_PS_FAILED"
        $psArgvObj = ($psArgvProbeRes.StdOut | Out-String).Trim() | ConvertFrom-Json
        foreach ($ak in $expectedArgvMap7n.Keys) {
            $decodedVal = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$psArgvObj.$ak))
            Assert-Targeted7nCondition ($decodedVal -ceq $expectedArgvMap7n[$ak]) ("7n-04a-argv-roundtrip (PS51): Argument '{0}' mismatch (expected len={1}, got len={2})" -f $ak, $expectedArgvMap7n[$ak].Length, $decodedVal.Length)
        }

        $nodeEvalArgvJs = 'const args = process.argv.slice(1); console.log(JSON.stringify({ mode: "eval", argc: args.length, argv: args.map(s => Buffer.from(s, "utf8").toString("base64")) }));'
        $nodeScriptProbePath = Join-Path $argvProbeDir "probe_argv_roundtrip.cjs"
        $nodeScriptProbeSrc = 'const args = process.argv.slice(2);' + "`n" + 'console.log(JSON.stringify({ mode: "script", argc: args.length, argv: args.map(s => Buffer.from(s, "utf8").toString("base64")) }));' + "`n"
        [System.IO.File]::WriteAllText($nodeScriptProbePath, $nodeScriptProbeSrc, $utf8NoBom7n)
        $nodeArgvProbeInputs = @(
            $expectedArgvMap7n.EmptyVal,
            $expectedArgvMap7n.SpaceOnlyVal,
            $expectedArgvMap7n.SpacedPath,
            $expectedArgvMap7n.QuotedVal,
            $expectedArgvMap7n.TrailingSlashSpaced,
            $expectedArgvMap7n.TrailingSlashPlain,
            $expectedArgvMap7n.WinAbsPath,
            $expectedArgvMap7n.UnicodePath
        )
        foreach ($nodeProbeMode in @(
            @{ Label = "Node-Eval"; ExpectedMode = "eval"; Args = (@("-e", $nodeEvalArgvJs, "--") + $nodeArgvProbeInputs) },
            @{ Label = "Node-Script"; ExpectedMode = "script"; Args = (@($nodeScriptProbePath) + $nodeArgvProbeInputs) }
        )) {
            $nodeArgvRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments $nodeProbeMode.Args -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode ("GATE7N_TARGETED_ARGV_" + ($nodeProbeMode.ExpectedMode.ToUpperInvariant()))
            $nodeExitCode = [int]$nodeArgvRes.ExitCode
            $global:LASTEXITCODE = 0
            $nodeRawOut = ($nodeArgvRes.StdOut | Out-String).Trim()
            $nodeRawErr = ($nodeArgvRes.StdErr | Out-String).Trim()
            $nodeDiag = "Mode=$($nodeProbeMode.Label); ExitCode=$nodeExitCode; StdOut=[$nodeRawOut]; StdErr=[$nodeRawErr]"
            Assert-Targeted7nCondition ($nodeExitCode -eq 0) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Node.js probe must exit 0 ($nodeDiag)"
            Assert-Targeted7nCondition ($nodeRawOut.StartsWith("{") -and $nodeRawOut.EndsWith("}")) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Node.js probe must output a structured JSON object ($nodeDiag)"
            $nodeArgvObj = $nodeRawOut | ConvertFrom-Json
            Assert-Targeted7nCondition ($null -ne $nodeArgvObj -and ([string]$nodeArgvObj.mode -eq $nodeProbeMode.ExpectedMode)) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): JSON mode mismatch ($nodeDiag)"
            Assert-Targeted7nCondition ([int]$nodeArgvObj.argc -eq $nodeArgvProbeInputs.Count) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Expected argc=$($nodeArgvProbeInputs.Count), got '$($nodeArgvObj.argc)' ($nodeDiag)"
            $nodeArgvList = @($nodeArgvObj.argv)
            Assert-Targeted7nCondition ($nodeArgvList.Count -eq $nodeArgvProbeInputs.Count) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Expected $($nodeArgvProbeInputs.Count) argv elements, got $($nodeArgvList.Count) ($nodeDiag)"
            for ($ai = 0; $ai -lt $nodeArgvProbeInputs.Count; $ai++) {
                $b64Item = [string]$nodeArgvList[$ai]
                $decNodeVal = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64Item))
                Assert-Targeted7nCondition ($decNodeVal -ceq $nodeArgvProbeInputs[$ai]) ("7n-04a-argv-roundtrip ({0}): argv[{1}] mismatch (expected len={2}, got len={3}; {4})" -f $nodeProbeMode.Label, $ai, $nodeArgvProbeInputs[$ai].Length, $decNodeVal.Length, $nodeDiag)
            }
        }
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-04a-argv-roundtrip PS51 (9 args) + Node-Eval (8 args) + Node-Script (8 args)" -f $iter, $Iterations) -ForegroundColor Green

        # 7n-04b: Real 12-check read-only DryRun PASS against valid prebuilt ZIP + isolated SQLite DB
        $dry7nRoot = Join-Path $iterTemp "gate7n_real_dryrun"
        $dry7nPkg  = Join-Path $dry7nRoot "pkg"
        $dry7nSam  = Join-Path $dry7nRoot "Sam_Att"
        $dry7nDep  = Join-Path $dry7nRoot "Deployments"
        $dry7nBak  = Join-Path $dry7nRoot "Backups"
        New-Item -ItemType Directory -Path (Join-Path $dry7nSam "Config"), (Join-Path $dry7nSam "Certs"), (Join-Path $dry7nSam "Data"), (Join-Path $dry7nDep "worker\scripts"), (Join-Path $dry7nDep "bootstrap\runtime"), $dry7nBak -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "scripts\LifecycleLock.ps1") -Destination (Join-Path $dry7nDep "worker\scripts\LifecycleLock.ps1") -Force
        [System.IO.File]::WriteAllText((Join-Path $dry7nDep "worker\sentinel_worker.txt"), "worker-preupgrade-v1", $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json"), '{"commit":"cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4"}', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $dry7nDep "bootstrap\runtime\sentinel_boot.txt"), "boot-preupgrade-v1", $utf8NoBom7n)

        $dry7nSqliteWin = Join-Path $dry7nSam "Data\dry7n.sqlite"
        $dry7nSqlite = $dry7nSqliteWin.Replace('\', '/')
        $dry7nEnvPath = Join-Path $dry7nSam "Config\.env"
        $dry7nEnvBody = @(
            "NODE_ENV=development",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_SQLITE_PATH=$dry7nSqlite",
            'JWT_SECRET="gate7n_real_dryrun_ephemeral_secret_32bytes_ok"'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($dry7nEnvPath, ($dry7nEnvBody + "`r`n"), $utf8NoBom7n)

        $dry7nTsxUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $WorkspaceRoot "node_modules\tsx\dist\loader.mjs")
        $dry7nSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
        try {
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $dry7nEnvPath, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "1", "Process")
            $seedDry7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $dry7nTsxUri, "backend/src/database/cli-migrate.ts", "--no-seed", "--json") -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_TARGETED_SEED_DB_FAILED"
            Assert-Targeted7nCondition ($seedDry7n.ExitCode -eq 0) "7n-04b: Seeding isolated SQLite DB to schema 008 failed"
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $dry7nSnap
        }

        New-Item -ItemType Directory -Path (Join-Path $dry7nPkg "dist\assets"), (Join-Path $dry7nPkg "Config"), (Join-Path $dry7nPkg "scripts\migration") -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "package.json") -Destination (Join-Path $dry7nPkg "package.json") -Force
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "server.ts") -Destination (Join-Path $dry7nPkg "server.ts") -Force
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\application.config.example.json") -Destination (Join-Path $dry7nPkg "Config\application.config.example.json") -Force
        Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\winsw-sam-att.template.xml") -Destination (Join-Path $dry7nPkg "Config\winsw-sam-att.template.xml") -Force
        Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $WorkspaceRoot "backend\src") -DestDir (Join-Path $dry7nPkg "backend\src") -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_TARGETED_COPY_BACKEND"
        Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $WorkspaceRoot "database\migrations") -DestDir (Join-Path $dry7nPkg "database\migrations") -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_TARGETED_COPY_MIG"
        Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $WorkspaceRoot "scripts") -DestDir (Join-Path $dry7nPkg "scripts") -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_TARGETED_COPY_SCRIPTS"
        [System.IO.File]::WriteAllText((Join-Path $dry7nPkg "dist\index.html"), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $dry7nPkg "dist\assets\app.js"), 'console.log("gate7n");', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $dry7nPkg "approved-releases.json"), '{"autoUpdate":false,"approvedReleases":[]}', $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $dry7nPkg "build-provenance.json"), ("{`"commitSha`":`"$targetCommit`"}"), $utf8NoBom7n)
        [System.IO.File]::WriteAllText((Join-Path $dry7nPkg "release-manifest.json"), ("{`"schemaVersion`":1,`"version`":`"2.1.19`",`"commitSha`":`"$targetCommit`",`"prebuilt`":true,`"selfContained`":false,`"autoUpdate`":false}"), $utf8NoBom7n)
        $dry7nMap = [ordered]@{}
        foreach ($pfD in @(Get-ChildItem -LiteralPath $dry7nPkg -Recurse -File | Sort-Object FullName)) {
            $relD = Get-SamAttCanonicalRelativePath -BaseDir $dry7nPkg -FullPath $pfD.FullName -FailureCode "GATE7N_TARGETED_DRY_RELPATH"
            $dry7nMap[$relD] = (Get-FileHash -LiteralPath $pfD.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        [System.IO.File]::WriteAllText((Join-Path $dry7nPkg "file-integrity-manifest.json"), (([ordered]@{ schemaVersion = 1; algorithm = "SHA-256"; fileCount = $dry7nMap.Count; files = $dry7nMap } | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom7n)

        $nmRoot7n = Join-Path $WorkspaceRoot "node_modules"
        $nmSeen7n = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        $nmQueue7n = New-Object System.Collections.Generic.Queue[string]
        foreach ($nmSeed in @("tsx", "esbuild", "@esbuild", "get-tsconfig", "resolve-pkg-maps", "dotenv", "mysql2", "better-sqlite3", "bindings", "file-uri-to-path", "prebuild-install")) {
            $nmQueue7n.Enqueue($nmSeed)
        }
        $nmTopDirs7n = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        while ($nmQueue7n.Count -gt 0) {
            $nmPkg = $nmQueue7n.Dequeue()
            if (-not $nmSeen7n.Add($nmPkg)) { continue }
            $nmPkgPath = Join-Path $nmRoot7n ($nmPkg.Replace('/', '\'))
            if (-not (Test-Path -LiteralPath $nmPkgPath -PathType Container)) { continue }
            $topEntry = if ($nmPkg.StartsWith("@")) { ($nmPkg -split '/')[0] } else { $nmPkg }
            [void]$nmTopDirs7n.Add($topEntry)
            $nmPjPath = Join-Path $nmPkgPath "package.json"
            if (Test-Path -LiteralPath $nmPjPath -PathType Leaf) {
                try {
                    $nmPjObj = ([System.IO.File]::ReadAllText($nmPjPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
                    foreach ($depSec in @("dependencies", "optionalDependencies")) {
                        if ($null -ne $nmPjObj.PSObject.Properties[$depSec] -and $null -ne $nmPjObj.$depSec) {
                            foreach ($dp in @($nmPjObj.$depSec.PSObject.Properties)) {
                                $dpName = [string]$dp.Name
                                if (-not [string]::IsNullOrWhiteSpace($dpName) -and (-not $nmSeen7n.Contains($dpName))) {
                                    $nmQueue7n.Enqueue($dpName)
                                }
                            }
                        }
                    }
                } catch {}
            }
        }
        foreach ($nmCopy in @($nmTopDirs7n | Sort-Object)) {
            $nmSrcPath = Join-Path $nmRoot7n $nmCopy
            if (Test-Path -LiteralPath $nmSrcPath -PathType Container) {
                Invoke-SamAttRobocopyMirror -SourceDir $nmSrcPath -DestDir (Join-Path $dry7nPkg ("node_modules\" + $nmCopy)) -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_TARGETED_COPY_NM"
            }
        }

        # V1.0.7 Section 05: Verify complete package BEFORE ZIP creation (SHA-256 parity + backend/src/config/env.ts + migrations 001..008 + runtime modules)
        $preZipComplete7n = Assert-SamAttPrebuiltPackageComplete -PackageRoot $dry7nPkg -ExpectedSourceRoot $WorkspaceRoot -RequireRuntimeModules -FailureCode "GATE7N_TARGETED_PREZIP_INCOMPLETE"
        Assert-Targeted7nCondition ($preZipComplete7n.Ok -eq $true -and [int]$preZipComplete7n.VerifiedFileCount -eq $dry7nMap.Count -and [int]$preZipComplete7n.VerifiedFileCount -gt 0) "7n-04b: Pre-ZIP package completeness check must verify all $($dry7nMap.Count) manifest entries"

        $dry7nZip = Join-Path $dry7nRoot "gate7n_prebuilt.zip"
        [System.IO.Compression.ZipFile]::CreateFromDirectory($dry7nPkg, $dry7nZip)
        $dry7nZipSha = (Get-FileHash -LiteralPath $dry7nZip -Algorithm SHA256).Hash.ToLowerInvariant()
        [System.IO.File]::WriteAllText("$dry7nZip.provenance.json", ("{`"commitSha`":`"$targetCommit`",`"releasePackageSha256`":`"$dry7nZipSha`"}"), $utf8NoBom7n)

        # V1.0.7 Section 05: Extract ZIP into clean isolated directory and verify completeness + live read-only cli-migrate & cli-preflight from extracted package
        $dry7nVerifyExtract = Join-Path $dry7nRoot "verify_extracted_pkg"
        [System.IO.Compression.ZipFile]::ExtractToDirectory($dry7nZip, $dry7nVerifyExtract)
        $postExtComplete7n = Assert-SamAttPrebuiltPackageComplete -PackageRoot $dry7nVerifyExtract -ExpectedSourceRoot $WorkspaceRoot -RequireRuntimeModules -FailureCode "GATE7N_TARGETED_EXTRACTED_INCOMPLETE"
        Assert-Targeted7nCondition ($postExtComplete7n.Ok -eq $true -and [int]$postExtComplete7n.VerifiedFileCount -eq $dry7nMap.Count) "7n-04b: Post-extract package completeness check must verify all $($dry7nMap.Count) manifest entries"
        $extTsxUri7n = ConvertTo-SamAttNodeFileUri -Path (Join-Path $dry7nVerifyExtract "node_modules\tsx\dist\loader.mjs")
        $extMigPath7n = Join-Path $dry7nVerifyExtract "backend\src\database\cli-migrate.ts"
        $extPrePath7n = Join-Path $dry7nVerifyExtract "backend\src\database\cli-preflight.ts"
        $extProbeSnap7n = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
        try {
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $dry7nEnvPath, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "1", "Process")
            $extMigRes7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $extTsxUri7n, $extMigPath7n, "--check-only", "--json") -WorkingDirectory $dry7nVerifyExtract -FailureCode "GATE7N_TARGETED_EXTRACTED_MIG_CHECK_FAILED"
            $extMigObj7n = ($extMigRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
            Assert-Targeted7nCondition ($extMigRes7n.ExitCode -eq 0 -and $extMigObj7n.schemaVerification.ok -eq $true -and $extMigObj7n.hasPendingMigrations -eq $false -and @($extMigObj7n.pendingFiles).Count -eq 0 -and (@($extMigObj7n.appliedVersions) -contains "008")) "7n-04b: Isolated extracted cli-migrate --check-only must pass with schema 008 and 0 pending migrations"
            $extPreRes7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $extTsxUri7n, $extPrePath7n, "--json") -WorkingDirectory $dry7nVerifyExtract -FailureCode "GATE7N_TARGETED_EXTRACTED_PREFLIGHT_FAILED"
            $extPreObj7n = ($extPreRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
            Assert-Targeted7nCondition ($extPreRes7n.ExitCode -eq 0 -and $extPreObj7n.ok -eq $true -and @($extPreObj7n.pendingMigrations).Count -eq 0) "7n-04b: Isolated extracted cli-preflight --json must pass with ok=true and 0 pending migrations"
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $extProbeSnap7n
        }
        Remove-Item -LiteralPath $dry7nVerifyExtract -Recurse -Force

        $dry7nPolicyPath = Join-Path $dry7nDep "approved-releases.json"
        $dry7nPolicyObj = [ordered]@{
            schemaVersion = 1
            autoUpdate = $false
            allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
            approvedReleases = @(
                [ordered]@{
                    id = "rel-gate7n-prebuilt"
                    version = "2.1.19"
                    commitSha = $targetCommit
                    artifactSha256 = $dry7nZipSha
                    minSchemaVersion = "006"
                    rollbackAllowed = $true
                }
            )
        }
        [System.IO.File]::WriteAllText($dry7nPolicyPath, (($dry7nPolicyObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom7n)

        $preWorkerSha7n    = (Get-FileHash -LiteralPath (Join-Path $dry7nDep "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
        $preBootStampSha7n = (Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant()
        $preBootFileSha7n  = (Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\sentinel_boot.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
        $preEnvSha7n       = (Get-FileHash -LiteralPath $dry7nEnvPath -Algorithm SHA256).Hash.ToLowerInvariant()
        $prePolicySha7n    = (Get-FileHash -LiteralPath $dry7nPolicyPath -Algorithm SHA256).Hash.ToLowerInvariant()
        $preSqliteSha7n    = (Get-FileHash -LiteralPath $dry7nSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant()

        $upgDryPassRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $upgradeSafePs1,
            "-SamAttRoot", $dry7nSam,
            "-DeploymentsDir", $dry7nDep,
            "-BackupRootDir", $dry7nBak,
            "-SourceArchivePath", $dry7nZip,
            "-ApprovedReleaseId", "rel-gate7n-prebuilt",
            "-ApprovedReleasesPath", $dry7nPolicyPath,
            "-TargetCommit", $targetCommit,
            "-NodeExecutablePath", $nodeInfo.NodeExe,
            "-DryRun", "-Json"
        ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_TARGETED_DRYRUN_PASS_FAILED"
        $upgDryRawOut = ($upgDryPassRes.StdOut | Out-String).Trim()
        Assert-Targeted7nCondition ($upgDryRawOut.StartsWith("{") -and $upgDryRawOut.EndsWith("}")) "7n-04b: Real DryRun -Json StdOut must be a single clean JSON object"
        $upgDryObj = $upgDryRawOut | ConvertFrom-Json
        Assert-Targeted7nCondition ($upgDryPassRes.ExitCode -eq 0 -and $upgDryObj.ok -eq $true -and $upgDryObj.dryRun -eq $true -and $upgDryObj.readOnlyVerified -eq $true -and $upgDryObj.allPreconditionsVerified -eq $true -and @($upgDryObj.failedChecks).Count -eq 0) "7n-04b: Real 12-check DryRun must pass cleanly"
        foreach ($req12Key in @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")) {
            Assert-Targeted7nCondition ($upgDryObj.checks.$req12Key.ok -eq $true) "7n-04b: DryRun precondition '$req12Key' must report ok=true"
        }
        Assert-Targeted7nCondition ([int]$upgDryObj.checks.fileIntegrityManifest.verifiedFileCount -gt 0 -and [int]$upgDryObj.checks.fileIntegrityManifest.verifiedFileCount -eq $dry7nMap.Count) ("7n-04b: DryRun fileIntegrityManifest.verifiedFileCount must equal $($dry7nMap.Count) (> 0), got '$($upgDryObj.checks.fileIntegrityManifest.verifiedFileCount)'")
        Assert-Targeted7nCondition ($upgDryObj.checks.buildProvenance.sidecarChecked -eq $true -and $upgDryObj.checks.migrationInventoryAndPreflight.currentSchemaVersion -eq "008" -and @($upgDryObj.checks.migrationInventoryAndPreflight.pendingMigrations).Count -eq 0 -and $upgDryObj.checks.lifecycleLockAvailability.status -eq "AVAILABLE") "7n-04b: DryRun must verify sidecar, schema 008, 0 pending migrations, and lock AVAILABLE"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "lifecycle.lock"))) "7n-04b: Must not create lifecycle.lock"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "logs"))) "7n-04b: Must not create logs dir"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath $dry7nEnvPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preEnvSha7n) "7n-04b: Config\.env untouched"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath $dry7nPolicyPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePolicySha7n) "7n-04b: Policy untouched"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath $dry7nSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preSqliteSha7n) "7n-04b: SQLite DB untouched"
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-04b Positive 12-Check Read-Only DryRun (VerifiedFileCount={2}, Zero Host Mutations)" -f $iter, $Iterations, [int]$upgDryObj.checks.fileIntegrityManifest.verifiedFileCount) -ForegroundColor Green

        # 7n-04c-01 .. 7n-04c-14: Complete 14-case Negative DryRun Matrix
        $negMatDir = Join-Path $dry7nRoot "neg_matrix"
        New-Item -ItemType Directory -Path $negMatDir -Force | Out-Null

        function New-Targeted7nNegPolicy {
            param([string]$ZipPath, [string]$OutPolicyPath, [string]$RelId = "rel-neg-7n")
            $zSha = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
            $pObj = [ordered]@{
                schemaVersion = 1
                autoUpdate = $false
                allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
                approvedReleases = @(
                    [ordered]@{
                        id = $RelId
                        version = "2.1.19"
                        commitSha = $targetCommit
                        artifactSha256 = $zSha
                        minSchemaVersion = "006"
                        rollbackAllowed = $true
                    }
                )
            }
            [System.IO.File]::WriteAllText($OutPolicyPath, (($pObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom7n)
        }

        function New-Targeted7nLightNegZip {
            param([string]$CaseName, [scriptblock]$Mutator)
            $dirN = Join-Path $negMatDir ("pkg_" + $CaseName)
            New-Item -ItemType Directory -Path (Join-Path $dirN "dist\assets"), (Join-Path $dirN "database\migrations"), (Join-Path $dirN "Config") -Force | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $dirN "package.json"), '{"name":"sam-att-v2-standalone","version":"2.1.19"}', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dirN "server.ts"), 'export const ok = true;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dirN "build-provenance.json"), ("{`"commitSha`":`"$targetCommit`"}"), $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dirN "release-manifest.json"), ("{`"schemaVersion`":1,`"version`":`"2.1.19`",`"commitSha`":`"$targetCommit`",`"prebuilt`":true,`"selfContained`":false,`"autoUpdate`":false}"), $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dirN "dist\index.html"), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dirN "dist\assets\app.js"), 'console.log("ok");', $utf8NoBom7n)
            Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "database\migrations\008_department_shift_submissions.sql") -Destination (Join-Path $dirN "database\migrations\008_department_shift_submissions.sql") -Force
            $mN = [ordered]@{}
            foreach ($fN in @(Get-ChildItem -LiteralPath $dirN -Recurse -File | Sort-Object FullName)) {
                $rN = Get-SamAttCanonicalRelativePath -BaseDir $dirN -FullPath $fN.FullName -FailureCode "GATE7N_TARGETED_NEG_REL"
                $mN[$rN] = (Get-FileHash -LiteralPath $fN.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            }
            [System.IO.File]::WriteAllText((Join-Path $dirN "file-integrity-manifest.json"), (([ordered]@{ schemaVersion = 1; algorithm = "SHA-256"; fileCount = $mN.Count; files = $mN } | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom7n)
            & $Mutator $dirN
            $zipN = Join-Path $negMatDir ($CaseName + ".zip")
            [System.IO.Compression.ZipFile]::CreateFromDirectory($dirN, $zipN)
            $polN = Join-Path $negMatDir ($CaseName + "_policy.json")
            New-Targeted7nNegPolicy -ZipPath $zipN -OutPolicyPath $polN
            return [PSCustomObject]@{ ZipPath = $zipN; PolicyPath = $polN }
        }

        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-01-MissingArchive" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", (Join-Path $negMatDir "does_not_exist.zip"), "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("artifactSha256") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "ARTIFACT_ARCHIVE_REQUIRED")
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-02-MissingReleaseId" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $dry7nZip, "-ApprovedReleaseId", "", "-ApprovedReleasesPath", $dry7nPolicyPath, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("approvedReleasePolicy") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "APPROVED_RELEASE_ID_REQUIRED")
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-03-MissingPolicy" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $dry7nZip, "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", (Join-Path $negMatDir "missing-policy.json"), "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("approvedReleasePolicy") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "POLICY_MISSING")
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-04-UnapprovedRelease" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $dry7nZip, "-ApprovedReleaseId", "rel-not-approved-999", "-ApprovedReleasesPath", $dry7nPolicyPath, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("approvedReleasePolicy") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "RELEASE_NOT_APPROVED")

        $badShaZip7n = Join-Path $negMatDir "bad_sha.zip"
        Copy-Item -LiteralPath $dry7nZip -Destination $badShaZip7n -Force
        Add-Content -LiteralPath $badShaZip7n -Value "tamper7n" -NoNewline
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-05-InvalidSha256" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $badShaZip7n, "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("artifactSha256") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "ARTIFACT_SHA256_MISMATCH")

        $corruptZip7n = Join-Path $negMatDir "corrupt.zip"
        [System.IO.File]::WriteAllText($corruptZip7n, "NOT_A_VALID_ZIP_ARCHIVE_BYTES", $utf8NoBom7n)
        $corruptPol7n = Join-Path $negMatDir "corrupt_policy.json"
        New-Targeted7nNegPolicy -ZipPath $corruptZip7n -OutPolicyPath $corruptPol7n
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-06-CorruptedZip" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $corruptZip7n, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $corruptPol7n, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("archiveStructureAndPathSafety") -ExpectedReadOnlyVerified $true)

        $travZip7n = Join-Path $negMatDir "traversal.zip"
        $travStream7n = [System.IO.File]::Open($travZip7n, [System.IO.FileMode]::Create)
        try {
            $travArc7n = New-Object System.IO.Compression.ZipArchive($travStream7n, [System.IO.Compression.ZipArchiveMode]::Create, $false)
            try {
                $travEnt7n = $travArc7n.CreateEntry("../evil_escape.txt")
                $travSw7n = New-Object System.IO.StreamWriter($travEnt7n.Open())
                try { $travSw7n.Write("escape-attempt") } finally { $travSw7n.Dispose() }
            } finally { $travArc7n.Dispose() }
        } finally { $travStream7n.Dispose() }
        $travPol7n = Join-Path $negMatDir "traversal_policy.json"
        New-Targeted7nNegPolicy -ZipPath $travZip7n -OutPolicyPath $travPol7n
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-07-ZipTraversal" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $travZip7n, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $travPol7n, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("archiveStructureAndPathSafety") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "UPGRADE_ZIP_UNSAFE")

        $n08 = New-Targeted7nLightNegZip -CaseName "bad_integrity" -Mutator { param($d); [System.IO.File]::WriteAllText((Join-Path $d "server.ts"), 'export const tampered = true;', $utf8NoBom7n) }
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-08-InvalidIntegrityManifest" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $n08.ZipPath, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $n08.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("fileIntegrityManifest") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "PREBUILT_INTEGRITY_HASH_MISMATCH")

        $n08b = New-Targeted7nLightNegZip -CaseName "empty_integrity" -Mutator { param($d); [System.IO.File]::WriteAllText((Join-Path $d "file-integrity-manifest.json"), '{"schemaVersion":1,"algorithm":"SHA-256","fileCount":0,"files":{}}', $utf8NoBom7n) }
        $n08bRes = Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-08b-EmptyIntegrityManifest" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $n08b.ZipPath, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $n08b.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("fileIntegrityManifest") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "INVALID_INTEGRITY_MANIFEST"
        Assert-Targeted7nCondition ([int]$n08bRes.checks.fileIntegrityManifest.verifiedFileCount -eq 0) "7n-04c-08b: Empty manifest failure must report verifiedFileCount=0"

        $n09 = New-Targeted7nLightNegZip -CaseName "missing_dist_index" -Mutator { param($d); Remove-Item -LiteralPath (Join-Path $d "dist\index.html") -Force }
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-09-MissingDistIndex" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $n09.ZipPath, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $n09.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("distAssets") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "PREBUILT_DIST_INDEX_MISSING")

        $n10 = New-Targeted7nLightNegZip -CaseName "missing_dist_asset" -Mutator { param($d); Remove-Item -LiteralPath (Join-Path $d "dist\assets\app.js") -Force }
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-10-MissingDistAsset" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $n10.ZipPath, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $n10.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("distAssets") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "PREBUILT_DIST_ASSET_MISSING")

        $n11 = New-Targeted7nLightNegZip -CaseName "invalid_private_runtime" -Mutator {
            param($d)
            [System.IO.File]::WriteAllText((Join-Path $d "release-manifest.json"), ("{`"schemaVersion`":1,`"version`":`"2.1.19`",`"commitSha`":`"$targetCommit`",`"prebuilt`":true,`"selfContained`":true,`"autoUpdate`":false}"), $utf8NoBom7n)
            New-Item -ItemType Directory -Path (Join-Path $d "Runtime\Node"), (Join-Path $d "Service\WinSW") -Force | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $d "Runtime\Node\node.exe"), "tampered-private-node", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $d "Service\WinSW\SamAttV2Standalone.exe"), "stub-winsw", $utf8NoBom7n)
            $badRtMan = ([ordered]@{ nodeVersion = "v26.13.1"; nodeArch = "x64"; nodeExeSha256 = ("0" * 64); winsw = [ordered]@{ sha256 = ("1" * 64) } } | ConvertTo-Json -Depth 4)
            [System.IO.File]::WriteAllText((Join-Path $d "Runtime\Node\runtime-manifest.json"), $badRtMan, $utf8NoBom7n)
        }
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-11-InvalidPrivateRuntime" -ScriptArguments @("-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $n11.ZipPath, "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $n11.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("privateRuntimeAndWinSW") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "PRIVATE_RUNTIME_HASH_MISMATCH")

        $ndSam7n = Join-Path $negMatDir "non_desc_sam"
        New-Item -ItemType Directory -Path (Join-Path $ndSam7n "App"), (Join-Path $ndSam7n "Config") -Force | Out-Null
        Copy-Item -LiteralPath $dry7nEnvPath -Destination (Join-Path $ndSam7n "Config\.env") -Force
        [System.IO.File]::WriteAllText((Join-Path $ndSam7n "App\release-manifest.json"), (([ordered]@{ serviceName = "Sam_Att V2 Standalone"; version = "2.0.0"; releaseId = "v2.0.0-bbbbbbbb"; commitSha = ("b" * 40); buildTimestamp = "2026-12-01T00:00:00.000Z"; provenance = "gate7n-non-descendant" } | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom7n)
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-12-NonDescendantCommit" -ScriptArguments @("-SamAttRoot", $ndSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $dry7nZip, "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("releaseIdAndCommitSha") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "ORDERING_UNPROVABLE|INVALID_ANCESTRY_PROOF|HISTORY_DIVERGED|DOWNGRADE_NOT_ALLOWED")

        $pendSam7n = Join-Path $negMatDir "pending_mig_sam"
        $pendMig007Dir = Join-Path $negMatDir "mig_001_007"
        New-Item -ItemType Directory -Path (Join-Path $pendSam7n "Config"), (Join-Path $pendSam7n "Data"), $pendMig007Dir -Force | Out-Null
        $mig007SrcFiles = @(Get-ChildItem -LiteralPath (Join-Path $WorkspaceRoot "database\migrations") -File | Where-Object { $_.Extension -ieq ".sql" -and (-not $_.Name.StartsWith("008_")) } | Sort-Object Name)
        foreach ($mf07 in $mig007SrcFiles) {
            Copy-Item -LiteralPath $mf07.FullName -Destination (Join-Path $pendMig007Dir $mf07.Name) -Force
        }
        $pendSqliteWin = Join-Path $pendSam7n "Data\pending007.sqlite"
        $pendSqlitePosix = $pendSqliteWin.Replace('\', '/')
        $pendEnvPath = Join-Path $pendSam7n "Config\.env"
        $pendEnvBody = @(
            "NODE_ENV=development",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_SQLITE_PATH=$pendSqlitePosix",
            'JWT_SECRET="gate7n_real_dryrun_ephemeral_secret_32bytes_ok"'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($pendEnvPath, ($pendEnvBody + "`r`n"), $utf8NoBom7n)
        $pendSeedSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
        try {
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $pendEnvPath, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "1", "Process")
            $pendCsv = (@($mig007SrcFiles | ForEach-Object { $_.Name })) -join ","
            $seed007Res = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $dry7nTsxUri, "backend/src/database/cli-migrate.ts", ("--migrations-dir=" + $pendMig007Dir), ("--approved-migrations=" + $pendCsv), "--no-seed", "--json") -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_TARGETED_SEED_007_FAILED"
            Assert-Targeted7nCondition ($seed007Res.ExitCode -eq 0) "7n-04c-13: Seeding schema 007 DB failed"
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $pendSeedSnap
        }
        $prePend007Sha = (Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant()
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-13-PendingMigration" -ScriptArguments @("-SamAttRoot", $pendSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $dry7nZip, "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("migrationInventoryAndPreflight") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "MIGRATION_APPROVAL_REQUIRED")
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePend007Sha) "7n-04c-13: Pending migration DryRun must execute ZERO DDL"

        $noEnvSam7n = Join-Path $negMatDir "no_env_sam"
        New-Item -ItemType Directory -Path $noEnvSam7n -Force | Out-Null
        [void](Assert-Targeted7nDryRunFailClosed -CaseId "7n-04c-14-DbPreflightFailure" -ScriptArguments @("-SamAttRoot", $noEnvSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak, "-SourceArchivePath", $dry7nZip, "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe) -ExpectedFailedChecks @("migrationInventoryAndPreflight") -ExpectedReadOnlyVerified $true -ExpectedDetailPattern "CONFIG_ENV_MISSING")

        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "lifecycle.lock"))) "7n-04c: Negative matrix must not create lifecycle.lock"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "logs"))) "7n-04c: Negative matrix must not create logs dir"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath $dry7nSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preSqliteSha7n) "7n-04c: Primary SQLite DB untouched"
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-04c-01..7n-04c-14 Complete 14-Case Negative DryRun Matrix (Zero Host Mutations)" -f $iter, $Iterations) -ForegroundColor Green

        # 7n-05: Injected failure after Worker + Bootstrap mutation -> hash-verified rollback
        $upgFaultRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $upgradeSafePs1,
            "-SamAttRoot", $dry7nSam,
            "-DeploymentsDir", $dry7nDep,
            "-BackupRootDir", $dry7nBak,
            "-SourceArchivePath", $dry7nZip,
            "-ApprovedReleaseId", "rel-gate7n-prebuilt",
            "-ApprovedReleasesPath", $dry7nPolicyPath,
            "-TargetCommit", $targetCommit,
            "-NodeExecutablePath", $nodeInfo.NodeExe,
            "-FaultInjectStage", "AfterWorkerBootstrapRefresh",
            "-AllowTestFaultInjection",
            "-Json"
        ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "GATE7N_TARGETED_FAULT_RECOVERY"
        $upgFaultExit = [int]$upgFaultRes.ExitCode
        $global:LASTEXITCODE = 0
        Assert-Targeted7nCondition ($upgFaultExit -eq 1) "7n-05: Injected failure must exit 1 (got $upgFaultExit)"
        $upgFaultObj = ($upgFaultRes.StdOut | Out-String).Trim() | ConvertFrom-Json
        Assert-Targeted7nCondition ($upgFaultObj.ok -eq $false -and $upgFaultObj.recovery.attempted -eq $true -and $upgFaultObj.recovery.ok -eq $true -and $upgFaultObj.recovery.allHashesVerified -eq $true -and $upgFaultObj.recovery.worker.ok -eq $true -and $upgFaultObj.recovery.bootstrap.ok -eq $true) "7n-05: Failure recovery must restore and SHA-256 verify BOTH Worker and Bootstrap"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preWorkerSha7n) "7n-05: Worker sentinel restored"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preBootStampSha7n) "7n-05: Bootstrap stamp restored"
        Assert-Targeted7nCondition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\sentinel_boot.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preBootFileSha7n) "7n-05: Bootstrap sentinel restored"
        Assert-Targeted7nCondition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "lifecycle.lock"))) "7n-05: lifecycle.lock released"
        Write-Host ("[PASS] [Iter {0}/{1}] 7n-05 Worker + Bootstrap Hash-Verified Rollback & Lock Release" -f $iter, $Iterations) -ForegroundColor Green

        $iterPassed = $true
    } finally {
        $cleanupErr = ""
        try {
            if (Test-Path -LiteralPath $iterTemp) {
                Remove-Item -LiteralPath $iterTemp -Recurse -Force -ErrorAction Stop
            }
            if (Test-Path -LiteralPath $iterTemp) {
                $cleanupErr = "CLEANUP_PATH_REMAINED: $iterTemp"
            }
        } catch {
            $cleanupErr = ("CLEANUP_REMOVE_FAILED ({0}): {1}" -f $iterTemp, $_.Exception.Message)
        }
        if (-not [string]::IsNullOrWhiteSpace($cleanupErr)) {
            if ($iterPassed) {
                throw "GATE7N_TARGETED_CLEANUP_FAILED: $cleanupErr"
            } else {
                Write-Warning "GATE7N_TARGETED_CLEANUP_WARN (primary failure preserved): $cleanupErr"
            }
        }
    }
}

$allIterationsPassed = $true
if (-not $allIterationsPassed) {
    throw "GATE7N_TARGETED_INCOMPLETE: Targeted Gate 7n harness did not complete all iterations."
}
if ($LASTEXITCODE -ne 0) {
    throw "GATE7N_TARGETED_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE) remained at completion."
}
Write-Host ("[PASS] Targeted Windows Gate 7n Acceptance V1.0.7 completed {0}/{0} iterations with ZERO failures." -f $Iterations) -ForegroundColor Green
exit 0
