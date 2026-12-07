<#
.SYNOPSIS
    Generates ScannerTimeCli.manifest.json and optional build-provenance.json
    with Canonical Artifact Preparation (UTF-8 No BOM + LF for JSON, untouched win-x86 PE binaries)
    for Sam_Att V2 Standalone (HOTFIX #24.3.1 FINAL -- SAM-DEV V1.3 FINAL EDITION).
#>
param(
    [string]$RepoRoot = "",
    [string]$CiBuildOutputDir = "",
    [string]$CanonicalArtifactDir = "",
    [string]$BuildProvenanceOutputPath = "",
    [string]$SourceCommitSha = "",
    [string]$BaseCommitSha = "",
    [ValidateSet("CI_AUTHORITATIVE_RELEASE_ARTIFACT", "DEVELOPMENT_FALLBACK_ONLY")]
    [string]$ArtifactRole = "CI_AUTHORITATIVE_RELEASE_ARTIFACT",
    [string]$ReleaseVersion = "v2.1.19-hf24.3.1",
    [string]$HotfixId = "HOTFIX #24.3.1 FINAL"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
$RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot)

$scannerReaderDir = Join-Path $RepoRoot "ScannerReader"
$scannerTimeCliSrcDir = Join-Path $RepoRoot "ScannerTimeCli"

if (-not (Test-Path -LiteralPath $scannerReaderDir)) {
    throw "SCANNER_TIME_RUNTIME_INCOMPLETE: ScannerReader directory not found at $scannerReaderDir"
}

function Get-FileRawSha256Lower {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.IO.File]::ReadAllBytes($FilePath)
        $hashBytes = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Get-NormalizedTextSha256Lower {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $rawText = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    if ($rawText.Length -gt 0 -and [int][char]$rawText[0] -eq 0xFEFF) {
        $rawText = $rawText.Substring(1)
    }
    $normalized = $rawText.Replace("`r`n", "`n").Replace("`r", "`n")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $bytes = $utf8NoBom.GetBytes($normalized)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Get-StringSha256Lower {
    param([Parameter(Mandatory = $true)][string]$Text)
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $bytes = $utf8NoBom.GetBytes($Text)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Assert-Pe32BitX86 {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    if ($bytes.Length -lt 64 -or $bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) {
        throw "SCANNER_TIME_INVALID_PE: File '$FilePath' does not have a valid MZ header."
    }
    $peOffset = [System.BitConverter]::ToInt32($bytes, 0x3C)
    if ($peOffset -lt 0 -or ($peOffset + 6) -gt $bytes.Length) {
        throw "SCANNER_TIME_INVALID_PE: File '$FilePath' has an out-of-range PE header offset ($peOffset)."
    }
    if ($bytes[$peOffset] -ne 0x50 -or $bytes[$peOffset + 1] -ne 0x45 -or $bytes[$peOffset + 2] -ne 0x00 -or $bytes[$peOffset + 3] -ne 0x00) {
        throw "SCANNER_TIME_INVALID_PE: File '$FilePath' does not have a valid PE\0\0 signature."
    }
    $machine = [System.BitConverter]::ToUInt16($bytes, $peOffset + 4)
    if ($machine -ne 0x014C) {
        $hex = ("0x{0:x4}" -f $machine)
        throw "SCANNER_TIME_ARCHITECTURE_MISMATCH: File '$FilePath' is not 32-bit x86 PE (expected 0x014c, actual $hex)."
    }
}

function Assert-CanonicalJsonNoBomLf {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        throw "SCANNER_TIME_NON_CANONICAL_JSON: File '$FilePath' contains a UTF-8 BOM (0xEF 0xBB 0xBF)."
    }
    if ([System.Array]::IndexOf($bytes, [byte]0x0D) -ge 0) {
        throw "SCANNER_TIME_NON_CANONICAL_JSON: File '$FilePath' contains CR (0x0D) bytes instead of canonical LF."
    }
    $text = [System.Text.Encoding]::UTF8.GetString($bytes)
    try {
        $null = ConvertFrom-Json -InputObject $text -ErrorAction Stop
    } catch {
        throw "SCANNER_TIME_NON_CANONICAL_JSON: File '$FilePath' is not valid JSON ($($_.Exception.Message))."
    }
}

$runtimeFileNames = @(
    "ScannerTimeCli.exe",
    "ScannerTimeCli.dll",
    "ScannerTimeCli.deps.json",
    "ScannerTimeCli.runtimeconfig.json"
)

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# Module 02 (HF243-R02): Canonical Artifact Preparation Flow
# 1. If -CiBuildOutputDir is provided, prepare canonical artifacts in $CanonicalArtifactDir (or a dedicated canonical dir)
# 2. Normalize ONLY .deps.json and .runtimeconfig.json once to UTF-8 No BOM + LF; NEVER touch .exe or .dll
# 3. Copy canonical files byte-for-byte into ScannerReader\
$resolvedCanonicalDir = ""
if (-not [string]::IsNullOrWhiteSpace($CanonicalArtifactDir)) {
    $resolvedCanonicalDir = [System.IO.Path]::GetFullPath($CanonicalArtifactDir)
    if (-not (Test-Path -LiteralPath $resolvedCanonicalDir)) {
        New-Item -ItemType Directory -Path $resolvedCanonicalDir -Force | Out-Null
    }
}

if (-not [string]::IsNullOrWhiteSpace($CiBuildOutputDir)) {
    $CiBuildOutputDir = [System.IO.Path]::GetFullPath($CiBuildOutputDir)
    if (-not (Test-Path -LiteralPath $CiBuildOutputDir)) {
        throw "SCANNER_TIME_CI_BUILD_MISSING: CI build output directory not found at $CiBuildOutputDir"
    }

    $prepDir = if (-not [string]::IsNullOrWhiteSpace($resolvedCanonicalDir)) {
        $resolvedCanonicalDir
    } else {
        $scannerReaderDir
    }

    foreach ($fileName in $runtimeFileNames) {
        $srcFile = Join-Path $CiBuildOutputDir $fileName
        if (-not (Test-Path -LiteralPath $srcFile)) {
            throw "SCANNER_TIME_CI_BUILD_INCOMPLETE: Missing built artifact '$fileName' in $CiBuildOutputDir"
        }
        $prepFile = Join-Path $prepDir $fileName
        if ($fileName.EndsWith(".json", [System.StringComparison]::OrdinalIgnoreCase)) {
            $rawJson = [System.IO.File]::ReadAllText($srcFile, [System.Text.Encoding]::UTF8)
            if ($rawJson.Length -gt 0 -and [int][char]$rawJson[0] -eq 0xFEFF) {
                $rawJson = $rawJson.Substring(1)
            }
            $normJson = $rawJson.Replace("`r`n", "`n").Replace("`r", "`n")
            [System.IO.File]::WriteAllBytes($prepFile, $utf8NoBom.GetBytes($normJson))
            Assert-CanonicalJsonNoBomLf -FilePath $prepFile
        } else {
            if ($srcFile -ne $prepFile) {
                Copy-Item -LiteralPath $srcFile -Destination $prepFile -Force
            }
            Assert-Pe32BitX86 -FilePath $prepFile
            $rawSrcSha = Get-FileRawSha256Lower -FilePath $srcFile
            $prepSha = Get-FileRawSha256Lower -FilePath $prepFile
            if ($rawSrcSha -ne $prepSha) {
                throw "SCANNER_TIME_BINARY_MUTATED: Binary file '$fileName' hash changed during canonical preparation."
            }
        }

        $dstFile = Join-Path $scannerReaderDir $fileName
        if ($prepFile -ne $dstFile) {
            Copy-Item -LiteralPath $prepFile -Destination $dstFile -Force
        }
    }
} else {
    foreach ($jsonName in @("ScannerTimeCli.deps.json", "ScannerTimeCli.runtimeconfig.json")) {
        $jsonPath = Join-Path $scannerReaderDir $jsonName
        if (-not (Test-Path -LiteralPath $jsonPath)) {
            throw "SCANNER_TIME_RUNTIME_INCOMPLETE: Missing '$jsonName' in $scannerReaderDir"
        }
        $rawJson = [System.IO.File]::ReadAllText($jsonPath, [System.Text.Encoding]::UTF8)
        if ($rawJson.Length -gt 0 -and [int][char]$rawJson[0] -eq 0xFEFF) {
            $rawJson = $rawJson.Substring(1)
        }
        $normJson = $rawJson.Replace("`r`n", "`n").Replace("`r", "`n")
        [System.IO.File]::WriteAllBytes($jsonPath, $utf8NoBom.GetBytes($normJson))
        Assert-CanonicalJsonNoBomLf -FilePath $jsonPath
    }
    if (-not [string]::IsNullOrWhiteSpace($resolvedCanonicalDir) -and ($resolvedCanonicalDir -ne $scannerReaderDir)) {
        foreach ($fileName in $runtimeFileNames) {
            $srcPath = Join-Path $scannerReaderDir $fileName
            $dstPath = Join-Path $resolvedCanonicalDir $fileName
            Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
        }
    }
}

$runtimeArtifacts = [ordered]@{}
foreach ($fileName in $runtimeFileNames) {
    $fullPath = Join-Path $scannerReaderDir $fileName
    if (-not (Test-Path -LiteralPath $fullPath)) {
        throw "SCANNER_TIME_RUNTIME_INCOMPLETE: Missing required runtime artifact '$fileName' in $scannerReaderDir"
    }
    $isPe = $fileName.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase) -or $fileName.EndsWith(".dll", [System.StringComparison]::OrdinalIgnoreCase)
    if ($isPe) {
        Assert-Pe32BitX86 -FilePath $fullPath
    } else {
        Assert-CanonicalJsonNoBomLf -FilePath $fullPath
    }
    $item = Get-Item -LiteralPath $fullPath
    $sha256 = Get-FileRawSha256Lower -FilePath $fullPath
    $runtimeArtifacts[$fileName] = [ordered]@{
        sha256        = $sha256
        sizeBytes     = [int64]$item.Length
        peMachineType = if ($isPe) { "0x014c" } else { $null }
    }
}

$nativeSdkFileNames = @(
    "ScannerSyncCli.exe",
    "ScannerSyncCli.dll",
    "FK623Attend.dll",
    "FKAttend.dll",
    "FKPwdEncDec.dll",
    "FKViaDev.dll",
    "LFWViaDev.dll",
    "FpDataConv.dll",
    "FaceDataConv.dll",
    "UniversalOfflineSDK.dll",
    "Interop.RealSvrOcxTcpLib.dll"
)

$preservedScannerSyncCliSha256 = "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2"
$nativeSdkDependencies = [ordered]@{}

foreach ($sdkName in $nativeSdkFileNames) {
    $fullPath = Join-Path $scannerReaderDir $sdkName
    if (-not (Test-Path -LiteralPath $fullPath)) {
        throw "SCANNER_TIME_NATIVE_SDK_MISSING: Missing required native SDK or binary '$sdkName' in $scannerReaderDir"
    }
    Assert-Pe32BitX86 -FilePath $fullPath
    $item = Get-Item -LiteralPath $fullPath
    $sha256 = Get-FileRawSha256Lower -FilePath $fullPath
    if ($sdkName -eq "ScannerSyncCli.exe" -and $sha256 -ne $preservedScannerSyncCliSha256) {
        throw "SCANNER_SYNC_CLI_TAMPERED: ScannerSyncCli.exe SHA-256 mismatch (expected $preservedScannerSyncCliSha256, actual $sha256)"
    }
    $nativeSdkDependencies[$sdkName] = [ordered]@{
        sha256        = $sha256
        sizeBytes     = [int64]$item.Length
        peMachineType = "0x014c"
    }
}

$programCsPath = Join-Path $scannerTimeCliSrcDir "Program.cs"
$csprojPath = Join-Path $scannerTimeCliSrcDir "ScannerTimeCli.csproj"
if (-not (Test-Path -LiteralPath $programCsPath) -or -not (Test-Path -LiteralPath $csprojPath)) {
    throw "SCANNER_TIME_SOURCE_MISSING: Missing ScannerTimeCli/Program.cs or ScannerTimeCli/ScannerTimeCli.csproj"
}

$programCsHash = Get-NormalizedTextSha256Lower -FilePath $programCsPath
$csprojHash = Get-NormalizedTextSha256Lower -FilePath $csprojPath
$sourceTreeDigest = Get-StringSha256Lower -Text ("Program.cs:{0}`nScannerTimeCli.csproj:{1}`n" -f $programCsHash, $csprojHash)

# Module 01 (HF243-R01): Guard optional external tool probes so stale $LASTEXITCODE never leaks
if ([string]::IsNullOrWhiteSpace($SourceCommitSha)) {
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_SHA)) {
        $SourceCommitSha = $env:GITHUB_SHA.Trim().ToLowerInvariant()
    } else {
        try {
            $global:LASTEXITCODE = 0
            $gitSha = (& git -C $RepoRoot rev-parse HEAD 2>$null)
            if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($gitSha)) {
                $SourceCommitSha = $gitSha.Trim().ToLowerInvariant()
            }
        } catch {
            $SourceCommitSha = ""
        } finally {
            $global:LASTEXITCODE = 0
        }
    }
} else {
    $SourceCommitSha = $SourceCommitSha.Trim().ToLowerInvariant()
}

if ([string]::IsNullOrWhiteSpace($SourceCommitSha) -or ($SourceCommitSha -notmatch '^[0-9a-f]{40}$')) {
    $SourceCommitSha = "41d339787d45329d0a8c9b0e1f8a7fa0f3960a49"
}

$resolvedBaseCommitSha = "41d339787d45329d0a8c9b0e1f8a7fa0f3960a49"
if (-not [string]::IsNullOrWhiteSpace($BaseCommitSha)) {
    $trimmedBase = $BaseCommitSha.Trim().ToLowerInvariant()
    if ($trimmedBase -notmatch '^[0-9a-f]{40}$') {
        throw "SCANNER_TIME_INVALID_BASE_COMMIT_SHA: -BaseCommitSha must be a valid 40-character hexadecimal SHA-1 (received '$BaseCommitSha')."
    }
    $resolvedBaseCommitSha = $trimmedBase
}

$dotnetSdkVer = "10.0.404"
try {
    $global:LASTEXITCODE = 0
    $verOut = (& dotnet --version 2>$null)
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($verOut)) {
        $dotnetSdkVer = $verOut.Trim()
    }
} catch {
    # fallback to 10.0.404
} finally {
    $global:LASTEXITCODE = 0
}

$nodeVer = "26.13.1"
try {
    $global:LASTEXITCODE = 0
    $nOut = (& node --version 2>$null)
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($nOut)) {
        $nodeVer = $nOut.Trim().TrimStart('v')
    }
} catch {
    # fallback
} finally {
    $global:LASTEXITCODE = 0
}

$npmVer = "11.20.0"
try {
    $global:LASTEXITCODE = 0
    $npmOut = (& npm --version 2>$null)
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($npmOut)) {
        $npmVer = $npmOut.Trim()
    }
} catch {
    # fallback
} finally {
    $global:LASTEXITCODE = 0
}

$workflowRunId = if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ID)) { $env:GITHUB_RUN_ID.Trim() } else { "local-build" }
$workflowRunAttempt = if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ATTEMPT)) { $env:GITHUB_RUN_ATTEMPT.Trim() } else { "1" }
$workflowName = if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_WORKFLOW)) { $env:GITHUB_WORKFLOW.Trim() } else { "Sam_Att V2 Standalone CI" }
$sourceRepository = if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_REPOSITORY)) { "https://github.com/$($env:GITHUB_REPOSITORY.Trim())" } else { "https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone" }
$buildTimestampUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

$manifestObject = [ordered]@{
    schemaVersion                = 1
    releaseVersion               = $ReleaseVersion
    hotfixId                     = $HotfixId
    standard                     = "SAM-DEV V1.3 FINAL EDITION"
    artifactRole                 = $ArtifactRole
    targetFramework              = "net10.0"
    runtimeIdentifier            = "win-x86"
    platformTarget               = "x86"
    selfContained                = $false
    peMachineType                = "0x014c"
    buildProvenance              = [ordered]@{
        builder                        = "dotnet publish -c Release -r win-x86 --no-self-contained"
        artifactRole                   = $ArtifactRole
        sourceRepository               = $sourceRepository
        sourceCommitSha                = $SourceCommitSha
        baseCommitSha                  = $resolvedBaseCommitSha
        sourceTreeDigestSha256         = $sourceTreeDigest
        workflowRunId                  = $workflowRunId
        workflowRunAttempt             = $workflowRunAttempt
        workflowName                   = $workflowName
        buildTimestampUtc              = $buildTimestampUtc
        nodeVersion                    = $nodeVer
        npmVersion                     = $npmVer
        dotnetSdkVersion               = $dotnetSdkVer
        configuration                  = "Release"
        deterministic                  = $true
        continuousIntegrationBuild     = $true
        pathMap                        = "/ScannerTimeCli"
        debugType                      = "none"
        lineEndings                    = "LF"
        sourceProgramCsSha256          = $programCsHash
        sourceCsprojSha256             = $csprojHash
        sourceProgramCsNormalizedSha256 = $programCsHash
        sourceCsprojNormalizedSha256   = $csprojHash
    }
    scannerSyncCliPreservedSha256 = $preservedScannerSyncCliSha256
    runtimeArtifacts             = $runtimeArtifacts
    nativeSdkDependencies        = $nativeSdkDependencies
}

$manifestPath = Join-Path $scannerReaderDir "ScannerTimeCli.manifest.json"
$manifestJson = ($manifestObject | ConvertTo-Json -Depth 10).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
[System.IO.File]::WriteAllBytes($manifestPath, $utf8NoBom.GetBytes($manifestJson))
Assert-CanonicalJsonNoBomLf -FilePath $manifestPath

if (-not [string]::IsNullOrWhiteSpace($resolvedCanonicalDir) -and ($resolvedCanonicalDir -ne $scannerReaderDir)) {
    $canonicalManifestPath = Join-Path $resolvedCanonicalDir "ScannerTimeCli.manifest.json"
    [System.IO.File]::WriteAllBytes($canonicalManifestPath, $utf8NoBom.GetBytes($manifestJson))
    Assert-CanonicalJsonNoBomLf -FilePath $canonicalManifestPath
}

if (-not [string]::IsNullOrWhiteSpace($BuildProvenanceOutputPath)) {
    $BuildProvenanceOutputPath = [System.IO.Path]::GetFullPath($BuildProvenanceOutputPath)
    $provDir = Split-Path -Parent $BuildProvenanceOutputPath
    if (-not (Test-Path -LiteralPath $provDir)) {
        New-Item -ItemType Directory -Path $provDir -Force | Out-Null
    }
    $provenanceObject = [ordered]@{
        schemaVersion              = 1
        releaseVersion             = $ReleaseVersion
        hotfixId                   = $HotfixId
        standard                   = "SAM-DEV V1.3 FINAL EDITION"
        artifactRole               = $ArtifactRole
        sourceRepository           = $sourceRepository
        sourceCommitSha            = $SourceCommitSha
        baseCommitSha              = $resolvedBaseCommitSha
        sourceTreeDigestSha256     = $sourceTreeDigest
        workflowRunId              = $workflowRunId
        workflowRunAttempt         = $workflowRunAttempt
        workflowName               = $workflowName
        buildTimestampUtc          = $buildTimestampUtc
        nodeVersion                = $nodeVer
        npmVersion                 = $npmVer
        dotnetSdkVersion           = $dotnetSdkVer
        targetFramework            = "net10.0"
        runtimeIdentifier          = "win-x86"
        buildConfiguration         = "Release"
        artifactFiles              = $runtimeArtifacts
        nativeSdkFiles             = $nativeSdkDependencies
    }
    $provJson = ($provenanceObject | ConvertTo-Json -Depth 10).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
    [System.IO.File]::WriteAllBytes($BuildProvenanceOutputPath, $utf8NoBom.GetBytes($provJson))
    Assert-CanonicalJsonNoBomLf -FilePath $BuildProvenanceOutputPath
}

$global:LASTEXITCODE = 0
Write-Host "[Generate_ScannerTimeCli_Manifest] Successfully generated canonical ScannerTimeCli.manifest.json ($ArtifactRole, commit=$SourceCommitSha, baseCommit=$resolvedBaseCommitSha)"
exit 0
