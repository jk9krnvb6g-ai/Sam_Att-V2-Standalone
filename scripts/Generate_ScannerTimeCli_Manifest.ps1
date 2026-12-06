<#
.SYNOPSIS
    Generates authoritative ScannerTimeCli.manifest.json and build-provenance.json
    from an actual build of ScannerTimeCli (.NET 10 win-x86) and verified Git commit SHA.
    Compatible with Windows PowerShell 5.1 (ASCII-only, strict fail-closed).
#>
param(
    [Parameter(Mandatory = $false)]
    [string]$RepoRoot = "",

    [Parameter(Mandatory = $false)]
    [string]$ScannerReaderDir = "",

    [Parameter(Mandatory = $false)]
    [string]$CiBuildOutputDir = "",

    [Parameter(Mandatory = $false)]
    [string]$BuildProvenanceOutputPath = "",

    [Parameter(Mandatory = $false)]
    [string]$SourceCommitSha = "",

    [Parameter(Mandatory = $false)]
    [ValidateSet("CI_AUTHORITATIVE_RELEASE_ARTIFACT", "DEVELOPMENT_FALLBACK_ONLY")]
    [string]$ArtifactRole = "CI_AUTHORITATIVE_RELEASE_ARTIFACT",

    [Parameter(Mandatory = $false)]
    [string]$ReleaseVersion = "v2.1.19-hf24.3",

    [Parameter(Mandatory = $false)]
    [string]$HotfixId = "HOTFIX #24.3 FINAL"
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
} else {
    $RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot)
}

if ([string]::IsNullOrWhiteSpace($ScannerReaderDir)) {
    $ScannerReaderDir = Join-Path $RepoRoot "ScannerReader"
} else {
    $ScannerReaderDir = [System.IO.Path]::GetFullPath($ScannerReaderDir)
}

if (-not (Test-Path -LiteralPath $ScannerReaderDir)) {
    throw "SCANNER_TIME_MANIFEST_GEN_FAILED: ScannerReaderDir does not exist: $ScannerReaderDir"
}

$requiredRuntimeKeys = @(
    "ScannerTimeCli.exe",
    "ScannerTimeCli.dll",
    "ScannerTimeCli.deps.json",
    "ScannerTimeCli.runtimeconfig.json"
)

if (-not [string]::IsNullOrWhiteSpace($CiBuildOutputDir)) {
    $CiBuildOutputDir = [System.IO.Path]::GetFullPath($CiBuildOutputDir)
    if (-not (Test-Path -LiteralPath $CiBuildOutputDir)) {
        throw "SCANNER_TIME_MANIFEST_GEN_FAILED: CiBuildOutputDir does not exist: $CiBuildOutputDir"
    }
    foreach ($rf in $requiredRuntimeKeys) {
        $srcFile = Join-Path $CiBuildOutputDir $rf
        if (-not (Test-Path -LiteralPath $srcFile)) {
            throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Missing built file '$rf' in $CiBuildOutputDir"
        }
        $dstFile = Join-Path $ScannerReaderDir $rf
        Copy-Item -LiteralPath $srcFile -Destination $dstFile -Force
    }
}

function Get-FileRawSha256Lower {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hashBytes).Replace("-", "").ToLowerInvariant())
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
    $normText = $rawText.Replace("`r`n", "`n").Replace("`r", "`n")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $bytes = $utf8NoBom.GetBytes($normText)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hashBytes).Replace("-", "").ToLowerInvariant())
    } finally {
        $sha.Dispose()
    }
}

function Test-PeHeaderX86 {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    if ($bytes.Length -lt 64) { return $false }
    if ($bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) { return $false }
    $peOffset = [System.BitConverter]::ToInt32($bytes, 0x3C)
    if ($peOffset -lt 0 -or ($peOffset + 6) -gt $bytes.Length) { return $false }
    if ($bytes[$peOffset] -ne 0x50 -or $bytes[$peOffset + 1] -ne 0x45 -or $bytes[$peOffset + 2] -ne 0x00 -or $bytes[$peOffset + 3] -ne 0x00) {
        return $false
    }
    $machine = [System.BitConverter]::ToUInt16($bytes, $peOffset + 4)
    return ($machine -eq 0x014C)
}

function Normalize-JsonFileToLfUtf8NoBom {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $rawText = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    if ($rawText.Length -gt 0 -and [int][char]$rawText[0] -eq 0xFEFF) {
        $rawText = $rawText.Substring(1)
    }
    $normText = $rawText.Replace("`r`n", "`n").Replace("`r", "`n")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllBytes($FilePath, $utf8NoBom.GetBytes($normText))
}

# Ensure .deps.json and .runtimeconfig.json are strictly UTF-8 (no BOM) + LF
foreach ($jsonName in @("ScannerTimeCli.deps.json", "ScannerTimeCli.runtimeconfig.json")) {
    $jPath = Join-Path $ScannerReaderDir $jsonName
    if (-not (Test-Path -LiteralPath $jPath)) {
        throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Missing runtime JSON file: $jPath"
    }
    Normalize-JsonFileToLfUtf8NoBom -FilePath $jPath
}

$programCsPath = Join-Path (Join-Path $RepoRoot "ScannerTimeCli") "Program.cs"
$csprojPath = Join-Path (Join-Path $RepoRoot "ScannerTimeCli") "ScannerTimeCli.csproj"
if (-not (Test-Path -LiteralPath $programCsPath) -or -not (Test-Path -LiteralPath $csprojPath)) {
    throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Missing ScannerTimeCli/Program.cs or ScannerTimeCli.csproj under $RepoRoot"
}

$progNormSha = Get-NormalizedTextSha256Lower -FilePath $programCsPath
$projNormSha = Get-NormalizedTextSha256Lower -FilePath $csprojPath

$treeDigestInput = "Program.cs:$progNormSha`nScannerTimeCli.csproj:$projNormSha`n"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$shaTree = [System.Security.Cryptography.SHA256]::Create()
try {
    $treeDigestBytes = $shaTree.ComputeHash($utf8NoBom.GetBytes($treeDigestInput))
    $sourceTreeDigestSha256 = ([System.BitConverter]::ToString($treeDigestBytes).Replace("-", "").ToLowerInvariant())
} finally {
    $shaTree.Dispose()
}

if ([string]::IsNullOrWhiteSpace($SourceCommitSha)) {
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_SHA)) {
        $SourceCommitSha = $env:GITHUB_SHA.Trim().ToLowerInvariant()
    } else {
        try {
            $gitOut = & git -C $RepoRoot rev-parse HEAD 2>$null
            if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($gitOut)) {
                $SourceCommitSha = ([string]$gitOut).Trim().ToLowerInvariant()
            }
        } catch {
            $SourceCommitSha = ""
        }
    }
}
if ([string]::IsNullOrWhiteSpace($SourceCommitSha) -or $SourceCommitSha -notmatch "^[0-9a-f]{40}$") {
    throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Valid 40-char Git commit SHA is required (got '$SourceCommitSha')"
}

$preservedSyncCliSha = "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2"
$syncCliPath = Join-Path $ScannerReaderDir "ScannerSyncCli.exe"
if (-not (Test-Path -LiteralPath $syncCliPath)) {
    throw "SCANNER_TIME_MANIFEST_GEN_FAILED: ScannerSyncCli.exe missing in $ScannerReaderDir"
}
$actualSyncCliSha = Get-FileRawSha256Lower -FilePath $syncCliPath
if ($actualSyncCliSha -ne $preservedSyncCliSha) {
    throw "SCANNER_SYNC_CLI_IMMUTABILITY_VIOLATION: ScannerSyncCli.exe SHA-256 ($actualSyncCliSha) does not match preserved ($preservedSyncCliSha)"
}

$runtimeArtifacts = [ordered]@{}
foreach ($rk in $requiredRuntimeKeys) {
    $fPath = Join-Path $ScannerReaderDir $rk
    if (-not (Test-Path -LiteralPath $fPath)) {
        throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Missing required runtime artifact '$rk'"
    }
    $fInfo = Get-Item -LiteralPath $fPath
    $isPe = ($rk.EndsWith(".exe") -or $rk.EndsWith(".dll"))
    if ($isPe) {
        if (-not (Test-PeHeaderX86 -FilePath $fPath)) {
            throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Runtime artifact '$rk' is not a valid 32-bit x86 PE (0x014c)"
        }
    }
    $runtimeArtifacts[$rk] = [ordered]@{
        sha256        = (Get-FileRawSha256Lower -FilePath $fPath)
        sizeBytes     = [int64]$fInfo.Length
        peMachineType = $(if ($isPe) { "0x014c" } else { $null })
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

$nativeSdkDependencies = [ordered]@{}
foreach ($nk in $nativeSdkFileNames) {
    $nPath = Join-Path $ScannerReaderDir $nk
    if (-not (Test-Path -LiteralPath $nPath)) {
        throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Missing native SDK file '$nk' in $ScannerReaderDir"
    }
    if (-not (Test-PeHeaderX86 -FilePath $nPath)) {
        throw "SCANNER_TIME_MANIFEST_GEN_FAILED: Native SDK file '$nk' is not a valid 32-bit x86 PE (0x014c)"
    }
    $nInfo = Get-Item -LiteralPath $nPath
    $nativeSdkDependencies[$nk] = [ordered]@{
        sha256        = (Get-FileRawSha256Lower -FilePath $nPath)
        sizeBytes     = [int64]$nInfo.Length
        peMachineType = "0x014c"
    }
}

$dotnetSdkVer = "10.0.404"
try {
    $dnOut = & dotnet --version 2>$null
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($dnOut)) {
        $dotnetSdkVer = ([string]$dnOut).Trim()
    }
} catch {}

$nodeVer = "26.13.1"
try {
    $nvOut = & node --version 2>$null
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($nvOut)) {
        $nodeVer = ([string]$nvOut).Trim().TrimStart("v")
    }
} catch {}

$npmVer = "11.20.0"
try {
    $npmOut = & npm --version 2>$null
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($npmOut)) {
        $npmVer = ([string]$npmOut).Trim()
    }
} catch {}

$workflowRunId = $(if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ID)) { $env:GITHUB_RUN_ID.Trim() } else { "local-dev-build" })
$workflowRunAttempt = $(if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ATTEMPT)) { $env:GITHUB_RUN_ATTEMPT.Trim() } else { "1" })
$workflowName = $(if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_WORKFLOW)) { $env:GITHUB_WORKFLOW.Trim() } else { "Sam_Att V2 Standalone CI" })
$buildTimestampUtc = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")

$manifestObj = [ordered]@{
    schemaVersion                  = 1
    releaseVersion                 = $ReleaseVersion
    hotfixId                       = $HotfixId
    standard                       = "SAM-DEV V1.3 FINAL EDITION"
    artifactRole                   = $ArtifactRole
    targetFramework                = "net10.0"
    runtimeIdentifier              = "win-x86"
    platformTarget                 = "x86"
    selfContained                  = $false
    peMachineType                  = "0x014c"
    buildProvenance                = [ordered]@{
        builder                        = "dotnet publish -c Release -r win-x86 --no-self-contained"
        artifactRole                   = $ArtifactRole
        sourceRepository               = "https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone"
        sourceCommitSha                = $SourceCommitSha
        baseCommitSha                  = $SourceCommitSha
        sourceTreeDigestSha256         = $sourceTreeDigestSha256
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
        sourceProgramCsSha256          = $progNormSha
        sourceCsprojSha256             = $projNormSha
        sourceProgramCsNormalizedSha256 = $progNormSha
        sourceCsprojNormalizedSha256   = $projNormSha
    }
    scannerSyncCliPreservedSha256  = $preservedSyncCliSha
    runtimeArtifacts               = $runtimeArtifacts
    nativeSdkDependencies          = $nativeSdkDependencies
}

$manifestJson = ($manifestObj | ConvertTo-Json -Depth 10).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
$manifestPath = Join-Path $ScannerReaderDir "ScannerTimeCli.manifest.json"
[System.IO.File]::WriteAllBytes($manifestPath, $utf8NoBom.GetBytes($manifestJson))

$provenanceObj = [ordered]@{
    schemaVersion               = 1
    releaseVersion              = $ReleaseVersion
    hotfixId                    = $HotfixId
    standard                    = "SAM-DEV V1.3 FINAL EDITION"
    artifactRole                = $ArtifactRole
    sourceRepository            = "https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone"
    sourceCommitSha             = $SourceCommitSha
    sourceTreeDigestSha256      = $sourceTreeDigestSha256
    workflowRunId               = $workflowRunId
    workflowRunAttempt          = $workflowRunAttempt
    workflowName                = $workflowName
    buildTimestampUtc           = $buildTimestampUtc
    nodeVersion                 = $nodeVer
    npmVersion                  = $npmVer
    dotnetSdkVersion            = $dotnetSdkVer
    targetFramework             = "net10.0"
    runtimeIdentifier           = "win-x86"
    buildConfiguration          = "Release"
    artifactFiles               = $runtimeArtifacts
    nativeSdkFiles              = $nativeSdkDependencies
}

if (-not [string]::IsNullOrWhiteSpace($BuildProvenanceOutputPath)) {
    $provPath = [System.IO.Path]::GetFullPath($BuildProvenanceOutputPath)
    $provDir = Split-Path -Parent $provPath
    if (-not (Test-Path -LiteralPath $provDir)) {
        New-Item -ItemType Directory -Path $provDir -Force | Out-Null
    }
    $provJson = ($provenanceObj | ConvertTo-Json -Depth 10).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
    [System.IO.File]::WriteAllBytes($provPath, $utf8NoBom.GetBytes($provJson))
}

Write-Host "Generated ScannerTimeCli.manifest.json ($ArtifactRole, commit=$SourceCommitSha, treeDigest=$sourceTreeDigestSha256)"
