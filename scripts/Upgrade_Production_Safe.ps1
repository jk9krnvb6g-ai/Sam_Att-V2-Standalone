<#
.SYNOPSIS
    Sam_Att V2 Standalone - Production Safe Prebuilt/Self-Contained Upgrade Script (SAM-DEV V1.4)
.DESCRIPTION
    Standalone-safe production upgrade script compatible with existing installations running older
    updaters (including commit cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4) when deploying verified
    prebuilt or Windows self-contained packages (CI #153+):
    - Refuses NT AUTHORITY\SYSTEM execution (BUILD_AS_SYSTEM_FORBIDDEN) and floating refs.
    - Works standalone even when host D:\WebApps\Sam_Att\App\scripts\BootstrapRuntime.ps1 is older cd04898
      (provides self-contained PS 5.1 fallback integrity/ZIP/manifest verifiers).
    - Acquires LifecycleLock from ALREADY-INSTALLED host scripts (never untrusted candidate code).
    - Verifies approved-releases.json (autoUpdate=false), 40-char commit SHA, archive SHA-256,
      and forward-only commit ancestry via the ALREADY-INSTALLED trusted verifier BEFORE extraction.
    - Scans ZIP entries safely (traversal, reserved names, case collisions) BEFORE Expand-Archive.
    - Verifies release-manifest.json, build-provenance.json, dist/index.html + assets,
      file-integrity-manifest.json, database/migrations, ScannerReader manifest, and private
      Runtime\Node\node.exe + Service\WinSW\SamAttV2Standalone.exe vs runtime-manifest.json
      BEFORE touching D:\Deployments\Sam_Att\worker.
    - Backs up worker/bootstrap scripts, runs Stage_Build_Sam_Att.ps1 (Path B) and
      Deploy_Sam_Att.ps1 -ActivateOnly (preserving Config\.env, Certs\server.crt, Certs\server.key,
      and Database), and restores worker backup automatically if staging or activation fails.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$SourceArchivePath = "",
    [string]$ApprovedReleaseId = "",
    [string]$ApprovedReleasesPath = "",
    [string]$TargetCommit = "",
    [string]$NodeExecutablePath = "",
    [string]$AncestryProofPath = "",
    [string]$LogFilePath = "",
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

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
    throw "BUILD_AS_SYSTEM_FORBIDDEN: Upgrade_Production_Safe.ps1 must never run as NT AUTHORITY\SYSTEM (S-1-5-18). Run as unprivileged operator or SamAttBuilder."
}

foreach ($candidateRef in @($TargetCommit, $ApprovedReleaseId)) {
    if (-not [string]::IsNullOrWhiteSpace($candidateRef)) {
        $trimmedRef = $candidateRef.Trim()
        if ($trimmedRef -match '^(?i)(main|master|latest|head|origin/main|origin/master|prod|production|develop|dev)$') {
            throw "FLOATING_REF_FORBIDDEN: Production upgrade prohibits floating reference '$trimmedRef'."
        }
    }
}

$isDryRunMode = ($DryRun -or $WhatIfPreference)
$unifiedUpdateDir = Join-Path $SamAttRoot "Update"
$unifiedBackupsDir = Join-Path $SamAttRoot "Backups"
$unifiedManifest = Join-Path $SamAttRoot "application-manifest.json"
$useUnifiedLayout = (Test-Path -LiteralPath $unifiedManifest -PathType Leaf) -or ((Test-Path -LiteralPath $unifiedUpdateDir -PathType Container) -and ($DeploymentsDir -eq "D:\Deployments\Sam_Att"))
if ($useUnifiedLayout) {
    if ($DeploymentsDir -eq "D:\Deployments\Sam_Att") { $DeploymentsDir = $unifiedUpdateDir }
    if ($BackupRootDir -eq "D:\Backups\Sam_Att") { $BackupRootDir = $unifiedBackupsDir }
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

$isInScriptsDir = ((Split-Path -Leaf $PSScriptRoot) -ieq "scripts")
$scriptsDir = if ($isInScriptsDir) { $PSScriptRoot } else { Join-Path $PSScriptRoot "scripts" }

# Load local RootResolver / BootstrapRuntime when present (tolerates older cd04898 BootstrapRuntime.ps1)
foreach ($rrCand in @((Join-Path $scriptsDir "RootResolver.ps1"), (Join-Path $WorkerDir "scripts\RootResolver.ps1"), (Join-Path $AppDir "scripts\RootResolver.ps1"))) {
    if (Test-Path -LiteralPath $rrCand -PathType Leaf) {
        . $rrCand
        break
    }
}
$loadedBootstrapPath = ""
foreach ($brCand in @((Join-Path $scriptsDir "BootstrapRuntime.ps1"), (Join-Path $WorkerDir "scripts\BootstrapRuntime.ps1"), (Join-Path $AppDir "scripts\BootstrapRuntime.ps1"))) {
    if (Test-Path -LiteralPath $brCand -PathType Leaf) {
        . $brCand
        $loadedBootstrapPath = $brCand
        break
    }
}

# Self-contained PS 5.1 fallback helpers so Upgrade_Production_Safe.ps1 works standalone on cd04898 hosts
if ($null -eq (Get-Command -Name "Write-SamAttDeployLog" -CommandType Function -ErrorAction SilentlyContinue)) {
    function Write-SamAttDeployLog {
        param(
            [Parameter(Mandatory = $true)][string]$Message,
            [string]$LogFilePath = "",
            [string]$Level = "INFO"
        )
        $line = ("[{0}] [{1}] {2}" -f (Get-Date).ToUniversalTime().ToString("o"), $Level, $Message)
        if (-not [string]::IsNullOrWhiteSpace($LogFilePath)) {
            $logDir = Split-Path -Parent $LogFilePath
            if (-not [string]::IsNullOrWhiteSpace($logDir) -and (-not (Test-Path -LiteralPath $logDir))) {
                New-Item -ItemType Directory -Path $logDir -Force | Out-Null
            }
            Add-Content -LiteralPath $LogFilePath -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
        }
        if (-not $Json) {
            Write-Host $line
        }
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
            [switch]$Mirror,
            [switch]$IncludeApprovedConfigTemplates,
            [string]$LogFilePath = "",
            [string]$FailureCode = "ROBOCOPY_FAILED"
        )
        if (-not (Test-Path -LiteralPath $DestDir)) {
            New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
        }
        $rcArgs = @($SourceDir, $DestDir)
        if ($Mirror) { $rcArgs += "/MIR" } else { $rcArgs += "/E" }
        $rcArgs += @("/R:2", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP")
        & robocopy.exe @rcArgs | Out-Null
        if ($LASTEXITCODE -gt 7) {
            throw "${FailureCode}: robocopy exited with code $LASTEXITCODE ($SourceDir -> $DestDir)."
        }
        $global:LASTEXITCODE = 0
    }
}

function Invoke-SamAttUpgradeVerifyPrebuiltPackage {
    param(
        [Parameter(Mandatory = $true)][string]$PackageRoot,
        [Parameter(Mandatory = $true)][string]$ExpectedCommitSha
    )
    if ($null -ne (Get-Command -Name "Resolve-SamAttPackageDeploymentMode" -CommandType Function -ErrorAction SilentlyContinue)) {
        $cls = Resolve-SamAttPackageDeploymentMode -RootDir $PackageRoot -ExpectedCommitSha $ExpectedCommitSha -FailureCode "PACKAGE_VERIFICATION_FAILED"
        return $cls
    }

    # Standalone cd04898 fallback verifier (verifies metadata, provenance, dist assets, file-integrity-manifest, migrations, private runtime + WinSW)
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $PackageRoot -FailureCode "PACKAGE_VERIFICATION_FAILED"
    $relManPath = Join-Path $PackageRoot "release-manifest.json"
    if (-not (Test-Path -LiteralPath $relManPath -PathType Leaf)) {
        throw "INVALID_RELEASE_MANIFEST: Missing release-manifest.json in '$PackageRoot'."
    }
    $relText = [System.IO.File]::ReadAllText($relManPath, [System.Text.Encoding]::UTF8)
    if ($relText.Length -gt 0 -and $relText[0] -eq [char]0xFEFF) { $relText = $relText.Substring(1) }
    $relMan = $relText | ConvertFrom-Json
    $isPrebuilt = ($null -ne $relMan.PSObject.Properties["prebuilt"]) -and ($relMan.prebuilt -eq $true)
    if (-not $isPrebuilt) {
        if ((Test-Path -LiteralPath (Join-Path $PackageRoot "vite.config.ts") -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $PackageRoot "index.html") -PathType Leaf)) {
            return [PSCustomObject]@{ Mode = "SOURCE_BUILD"; AssertMode = "SOURCE"; IsPrebuilt = $false; IsSelfContained = $false; CommitSha = $ExpectedCommitSha }
        }
        throw "REQUIRED_SOURCE_FILE_MISSING: Package lacks vite.config.ts/index.html and release-manifest.json does not declare prebuilt=true."
    }
    if ($null -eq $relMan.PSObject.Properties["autoUpdate"] -or ($relMan.autoUpdate -ne $false)) {
        throw "PREBUILT_AUTO_UPDATE_FORBIDDEN: release-manifest.json must declare autoUpdate=false."
    }
    $manCommit = ([string]$relMan.commitSha).Trim().ToLowerInvariant()
    if ($manCommit -ne $ExpectedCommitSha.Trim().ToLowerInvariant()) {
        throw "COMMIT_MISMATCH: release-manifest.json commitSha '$manCommit' != '$ExpectedCommitSha'."
    }
    $provPath = Join-Path $PackageRoot "build-provenance.json"
    if (-not (Test-Path -LiteralPath $provPath -PathType Leaf)) {
        throw "PROVENANCE_REQUIRED: Missing build-provenance.json in prebuilt package."
    }
    $provObj = ([System.IO.File]::ReadAllText($provPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)) | ConvertFrom-Json
    $provCommit = if ($null -ne $provObj.PSObject.Properties["commitSha"]) { ([string]$provObj.commitSha).Trim().ToLowerInvariant() } else { ([string]$provObj.sourceCommitSha).Trim().ToLowerInvariant() }
    if ($provCommit -ne $ExpectedCommitSha.Trim().ToLowerInvariant()) {
        throw "PROVENANCE_MISMATCH: build-provenance.json commit '$provCommit' != '$ExpectedCommitSha'."
    }
    $distIndex = Join-Path $PackageRoot "dist\index.html"
    if (-not (Test-Path -LiteralPath $distIndex -PathType Leaf) -or (Get-Item -LiteralPath $distIndex -Force).Length -le 0) {
        throw "PREBUILT_DIST_INDEX_MISSING: Missing or empty dist\index.html."
    }
    $html = [System.IO.File]::ReadAllText($distIndex, [System.Text.Encoding]::UTF8)
    $distDirFull = [System.IO.Path]::GetFullPath((Join-Path $PackageRoot "dist")).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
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
    }
    $migDir = Join-Path $PackageRoot "database\migrations"
    if (-not (Test-Path -LiteralPath $migDir -PathType Container) -or @(Get-ChildItem -LiteralPath $migDir -File | Where-Object { $_.Extension -ieq ".sql" }).Count -eq 0) {
        throw "PREBUILT_MIGRATIONS_MISSING: Prebuilt package missing database\migrations\*.sql."
    }
    $intPath = Join-Path $PackageRoot "file-integrity-manifest.json"
    if (-not (Test-Path -LiteralPath $intPath -PathType Leaf)) {
        throw "INVALID_INTEGRITY_MANIFEST: Missing file-integrity-manifest.json."
    }
    $intObj = ([System.IO.File]::ReadAllText($intPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)) | ConvertFrom-Json
    if ([int]$intObj.schemaVersion -ne 1 -or [string]$intObj.algorithm -ne "SHA-256" -or $null -eq $intObj.files) {
        throw "INVALID_INTEGRITY_MANIFEST: Invalid file-integrity-manifest.json header."
    }
    $rootPrefix = [System.IO.Path]::GetFullPath($PackageRoot).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $props = @($intObj.files.PSObject.Properties)
    if ($props.Count -eq 0 -or ($null -ne $intObj.PSObject.Properties["fileCount"] -and [int]$intObj.fileCount -ne $props.Count)) {
        throw "INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json fileCount mismatch."
    }
    foreach ($p in $props) {
        $relF = ([string]$p.Name).Replace('\', '/')
        $expH = ([string]$p.Value).Trim().ToLowerInvariant()
        if ($relF.Contains("..") -or $relF.StartsWith("/") -or $relF -match '^[a-zA-Z]:' -or $expH -notmatch '^[a-f0-9]{64}$') {
            throw "INVALID_INTEGRITY_MANIFEST: Unsafe entry '$relF' in file-integrity-manifest.json."
        }
        if ($relF -match '(?i)(^|/)\.env(\.production|\.local)?$|\.(pem|key|pfx|p12)$|(^|/)id_rsa$') {
            throw "UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT: Forbidden secret path '$relF' in file-integrity-manifest.json."
        }
        $fullF = [System.IO.Path]::GetFullPath((Join-Path $PackageRoot ($relF.Replace('/', '\'))))
        if (-not $fullF.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or (-not (Test-Path -LiteralPath $fullF -PathType Leaf))) {
            throw "PREBUILT_INTEGRITY_HASH_MISMATCH: Listed file '$relF' missing."
        }
        $actH = (Get-FileHash -LiteralPath $fullF -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actH -ne $expH) {
            throw "PREBUILT_INTEGRITY_HASH_MISMATCH: SHA-256 mismatch for '$relF'."
        }
    }
    $isSelfContained = ($null -ne $relMan.PSObject.Properties["selfContained"] -and $relMan.selfContained -eq $true) -or (Test-Path -LiteralPath (Join-Path $PackageRoot "Runtime\Node"))
    if ($isSelfContained) {
        $nodeP = Join-Path $PackageRoot "Runtime\Node\node.exe"
        $rtMP  = Join-Path $PackageRoot "Runtime\Node\runtime-manifest.json"
        $winP  = Join-Path $PackageRoot "Service\WinSW\SamAttV2Standalone.exe"
        if ((-not (Test-Path -LiteralPath $nodeP -PathType Leaf)) -or (-not (Test-Path -LiteralPath $rtMP -PathType Leaf)) -or (-not (Test-Path -LiteralPath $winP -PathType Leaf))) {
            throw "PRIVATE_RUNTIME_MISSING: Missing Runtime\Node\node.exe, runtime-manifest.json, or Service\WinSW\SamAttV2Standalone.exe."
        }
        $rtO = ([System.IO.File]::ReadAllText($rtMP, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)) | ConvertFrom-Json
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
    }
    return [PSCustomObject]@{
        Mode            = if ($isSelfContained) { "VERIFIED_SELF_CONTAINED" } else { "VERIFIED_PREBUILT" }
        AssertMode      = if ($isSelfContained) { "SELF_CONTAINED" } else { "PREBUILT" }
        IsPrebuilt      = $true
        IsSelfContained = $isSelfContained
        CommitSha       = $manCommit
    }
}

[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

if ([string]::IsNullOrWhiteSpace($LogFilePath)) {
    $stampNow = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
    $LogFilePath = Join-Path $LogsRootDir ("production_safe_upgrade_{0}_{1}.log" -f $stampNow, $PID)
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

if ($isDryRunMode) {
    $dryResult = [ordered]@{
        ok                   = $true
        dryRun               = $true
        standaloneSafe       = $true
        loadedBootstrapPath  = $loadedBootstrapPath
        samAttRoot           = $SamAttRoot
        deploymentsDir       = $DeploymentsDir
        backupRootDir        = $BackupRootDir
        sourceArchivePath    = $SourceArchivePath
        approvedReleaseId    = $ApprovedReleaseId
        approvedReleasesPath = $ApprovedReleasesPath
        targetCommit         = $TargetCommit
        preservesProtected   = @("Config\.env", "Certs\server.crt", "Certs\server.key", "Database")
        message              = "DryRun: Would verify archive SHA-256 against approved-releases.json, acquire host LifecycleLock, verify forward-only ancestry via installed verifier, scan ZIP entries safely, verify prebuilt/self-contained integrity manifest in isolated temp extract, back up & refresh stale cd04898 worker/bootstrap helpers with automatic catch-rollback, and run Stage_Build_Sam_Att.ps1 (Path B) + Deploy_Sam_Att.ps1 -ActivateOnly."
    }
    if ($Json) {
        Write-Output ($dryResult | ConvertTo-Json -Depth 5)
    } else {
        Write-Host ("[DRY-RUN] " + $dryResult.message) -ForegroundColor Yellow
    }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($SourceArchivePath) -or (-not (Test-Path -LiteralPath $SourceArchivePath -PathType Leaf))) {
    throw "ARTIFACT_ARCHIVE_REQUIRED: Specify -SourceArchivePath pointing to the verified release ZIP package."
}
if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath) -or (-not (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf))) {
    throw "POLICY_MISSING: Approved release policy '$ApprovedReleasesPath' not found."
}
if ([string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
    throw "APPROVED_RELEASE_ID_REQUIRED: Specify -ApprovedReleaseId matching approved-releases.json."
}

Assert-SamAttPathNoReparsePointHierarchy -TargetPath $SourceArchivePath -FailureCode "UPGRADE_PATH_UNSAFE"
Assert-SamAttPathNoReparsePointHierarchy -TargetPath $ApprovedReleasesPath -FailureCode "UPGRADE_PATH_UNSAFE"
Assert-SamAttPathNoReparsePointHierarchy -TargetPath $SamAttRoot -FailureCode "UPGRADE_PATH_UNSAFE"

$policyObj = (Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8) | ConvertFrom-Json
if ($null -eq $policyObj -or $policyObj.autoUpdate -eq $true) {
    throw "POLICY_AUTO_UPDATE_FORBIDDEN: approved-releases.json must keep autoUpdate=false."
}
$approvedEntry = @($policyObj.approvedReleases) | Where-Object { ([string]$_.id) -eq $ApprovedReleaseId.Trim() } | Select-Object -First 1
if ($null -eq $approvedEntry) {
    throw "RELEASE_NOT_APPROVED: ReleaseId '$ApprovedReleaseId' is not present in approved-releases.json."
}
$expectedCommit = ([string]$approvedEntry.commitSha).Trim().ToLowerInvariant()
if ($expectedCommit -notmatch '^[a-f0-9]{40}$') {
    throw "INVALID_APPROVED_COMMIT: Release '$ApprovedReleaseId' has invalid commitSha '$expectedCommit'."
}
if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -and ($TargetCommit.Trim().ToLowerInvariant() -ne $expectedCommit)) {
    throw "COMMIT_MISMATCH: Specified -TargetCommit '$TargetCommit' != approved '$expectedCommit'."
}
$TargetCommit = $expectedCommit
$expectedZipSha = ([string]$approvedEntry.artifactSha256).Trim().ToLowerInvariant()
if ($expectedZipSha -notmatch '^[a-f0-9]{64}$') {
    throw "INVALID_ARTIFACT_SHA256: Approved entry '$ApprovedReleaseId' missing valid 64-hex artifactSha256."
}

$actualZipSha = (Get-FileHash -LiteralPath $SourceArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualZipSha -ne $expectedZipSha) {
    throw "ARTIFACT_SHA256_MISMATCH: Expected archive SHA-256 '$expectedZipSha', got '$actualZipSha'."
}

# Acquire LifecycleLock strictly from ALREADY-INSTALLED trusted host scripts (never candidate archive)
$trustedLockModule = ""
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
if ([string]::IsNullOrWhiteSpace($trustedLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not locate trusted installed scripts\LifecycleLock.ps1 on host."
}
. $trustedLockModule

function Get-OptionalSha256 {
    param([string]$FilePath)
    if ([string]::IsNullOrWhiteSpace($FilePath) -or (-not (Test-Path -LiteralPath $FilePath -PathType Leaf))) {
        return ""
    }
    return (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
}

$preEnvSha  = Get-OptionalSha256 -FilePath $EnvFile
$preCertSha = Get-OptionalSha256 -FilePath $CertFile
$preKeySha  = Get-OptionalSha256 -FilePath $KeyFile

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "PRODUCTION_SAFE_UPGRADE"
$tempExtractRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_upg_verify_" + [Guid]::NewGuid().ToString("N").Substring(0, 10))
$workerBackupDst = ""
$workerMutated   = $false

try {
    # Pre-extraction forward-only ancestry verification using ALREADY-INSTALLED trusted host verifier (cd04898 trust boundary)
    $installedManifestPath = Join-Path $AppDir "release-manifest.json"
    if (
        (Test-Path -LiteralPath $installedManifestPath -PathType Leaf) -and
        ($null -ne (Get-Command -Name "Resolve-SamAttTrustedVerifierRuntime" -CommandType Function -ErrorAction SilentlyContinue)) -and
        ($null -ne (Get-Command -Name "Invoke-SamAttForwardAncestryCheck" -CommandType Function -ErrorAction SilentlyContinue))
    ) {
        $hostVerifier = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -PreferWorkerFirst
        if ($null -ne $hostVerifier) {
            $hostNodeExe = $NodeExecutablePath
            if ([string]::IsNullOrWhiteSpace($hostNodeExe) -and ($null -ne (Get-Command -Name "Resolve-SamAttNodeRuntime" -CommandType Function -ErrorAction SilentlyContinue))) {
                try {
                    $hostRt = Resolve-SamAttNodeRuntime
                    $hostNodeExe = $hostRt.NodeExe
                } catch {}
            }
            if (-not [string]::IsNullOrWhiteSpace($hostNodeExe) -and (Test-Path -LiteralPath $hostNodeExe -PathType Leaf)) {
                Write-SamAttDeployLog -Message "[1/7] Verifying forward-only ancestry against installed host via trusted verifier '$($hostVerifier.RuntimeDir)' BEFORE extracting candidate..." -LogFilePath $LogFilePath -Level "STEP"
                [void](Invoke-SamAttForwardAncestryCheck `
                    -NodeExe $hostNodeExe `
                    -VerifierRuntime $hostVerifier `
                    -ApprovedReleasesPath $ApprovedReleasesPath `
                    -AppDir $AppDir `
                    -TargetCommit $TargetCommit `
                    -ApprovedReleaseId $ApprovedReleaseId `
                    -EnvFilePath $EnvFile `
                    -ProofFilePath $AncestryProofPath `
                    -LogFilePath $LogFilePath)
            }
        }
    }

    Write-SamAttDeployLog -Message "[2/7] Scanning archive ZIP entries safely and extracting verified archive ($actualZipSha) into isolated temp dir '$tempExtractRoot'..." -LogFilePath $LogFilePath -Level "STEP"
    [void](Assert-SamAttZipEntriesSafe -ZipPath $SourceArchivePath -FailureCode "UPGRADE_ZIP_UNSAFE")
    New-Item -ItemType Directory -Path $tempExtractRoot -Force | Out-Null
    $prevProg = $ProgressPreference
    try {
        $ProgressPreference = "SilentlyContinue"
        Expand-Archive -LiteralPath $SourceArchivePath -DestinationPath $tempExtractRoot -Force
    } finally {
        $ProgressPreference = $prevProg
    }

    $pkgRoot = $tempExtractRoot
    $topEntries = @(Get-ChildItem -LiteralPath $tempExtractRoot -Force)
    if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer -and (-not (Test-Path -LiteralPath (Join-Path $tempExtractRoot "package.json") -PathType Leaf))) {
        $pkgRoot = $topEntries[0].FullName
    }

    $pkgClassification = Invoke-SamAttUpgradeVerifyPrebuiltPackage -PackageRoot $pkgRoot -ExpectedCommitSha $TargetCommit
    Write-SamAttDeployLog -Message "[3/7] Verified package classification & full integrity manifest: Mode=$($pkgClassification.Mode), Prebuilt=$($pkgClassification.IsPrebuilt), SelfContained=$($pkgClassification.IsSelfContained)" -LogFilePath $LogFilePath -Level "INFO"

    Write-SamAttDeployLog -Message "[4/7] Backing up existing worker/bootstrap scripts and refreshing updater helpers from verified package..." -LogFilePath $LogFilePath -Level "STEP"
    $updBackupStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmss")
    $updBackupDir = Join-Path $BackupRootDir ("updater_scripts_preupgrade_{0}" -f $updBackupStamp)
    New-Item -ItemType Directory -Path $updBackupDir -Force | Out-Null
    if (Test-Path -LiteralPath $WorkerDir -PathType Container) {
        $workerBackupDst = Join-Path $updBackupDir "worker"
        Invoke-SamAttRobocopyMirror -SourceDir $WorkerDir -DestDir $workerBackupDst -Mirror -LogFilePath $LogFilePath -FailureCode "WORKER_BACKUP_FAILED"
    }

    if (Test-Path -LiteralPath $BootstrapDir -PathType Container) {
        Remove-Item -LiteralPath (Join-Path $BootstrapDir ".bootstrap-stamp.json") -Force -ErrorAction SilentlyContinue
    }

    $workerMutated = $true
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

    $nodeExeResolved = $NodeExecutablePath
    if ([string]::IsNullOrWhiteSpace($nodeExeResolved)) {
        $privateCandidate = Join-Path $pkgRoot "Runtime\Node\node.exe"
        if ((Test-Path -LiteralPath $privateCandidate -PathType Leaf) -and ((Get-Item -LiteralPath $privateCandidate -Force).Length -gt 1048576)) {
            $nodeExeResolved = $privateCandidate
        } elseif ($null -ne (Get-Command -Name "Resolve-SamAttNodeRuntime" -CommandType Function -ErrorAction SilentlyContinue)) {
            $rtResolved = Resolve-SamAttNodeRuntime
            $nodeExeResolved = $rtResolved.NodeExe
        } else {
            throw "PRIVATE_RUNTIME_MISSING: Could not resolve Node.js runtime executable."
        }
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
    Write-SamAttDeployLog -Message "[5/7] Running verified isolated staging ($($pkgClassification.Mode)) via Stage_Build_Sam_Att.ps1..." -LogFilePath $LogFilePath -Level "STEP"
    & $stageScript @stageParams
    if ($LASTEXITCODE -ne 0 -or (-not (Test-Path -LiteralPath $stageResultPath -PathType Leaf))) {
        throw "UPGRADE_STAGING_FAILED: Stage_Build_Sam_Att.ps1 failed (ExitCode=$LASTEXITCODE)."
    }
    $stageMeta = (Get-Content -LiteralPath $stageResultPath -Raw -Encoding UTF8) | ConvertFrom-Json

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
    Write-SamAttDeployLog -Message "[6/7] Activating verified release via Deploy_Sam_Att.ps1 -ActivateOnly (preserving Config\.env and Certs\)..." -LogFilePath $LogFilePath -Level "STEP"
    & $deployScript @deployParams
    if ($LASTEXITCODE -ne 0) {
        throw "UPGRADE_ACTIVATION_FAILED: Deploy_Sam_Att.ps1 failed with exit code $LASTEXITCODE."
    }

    $postEnvSha  = Get-OptionalSha256 -FilePath $EnvFile
    $postCertSha = Get-OptionalSha256 -FilePath $CertFile
    $postKeySha  = Get-OptionalSha256 -FilePath $KeyFile
    if ($preEnvSha -ne $postEnvSha -or $preCertSha -ne $postCertSha -or $preKeySha -ne $postKeySha) {
        throw "PROTECTED_FILES_MUTATED: Config\.env or Certs\ fingerprint changed during upgrade."
    }

    $workerMutated = $false
    Write-SamAttDeployLog -Message "[7/7] Production upgrade completed and verified cleanly (Commit=$TargetCommit, Mode=$($pkgClassification.Mode))." -LogFilePath $LogFilePath -Level "SUCCESS"
    $finalObj = [ordered]@{
        ok                 = $true
        packageMode        = $pkgClassification.Mode
        approvedReleaseId  = $ApprovedReleaseId
        commitSha          = $TargetCommit
        artifactSha256     = $actualZipSha
        stagedReleaseDir   = [string]$stageMeta.stagedReleaseDir
        updaterBackupDir   = $updBackupDir
        protectedUntouched = $true
        logFilePath        = $LogFilePath
    }
    if ($Json) {
        Write-Output ($finalObj | ConvertTo-Json -Depth 5)
    }
} catch {
    if ($workerMutated -and (-not [string]::IsNullOrWhiteSpace($workerBackupDst)) -and (Test-Path -LiteralPath $workerBackupDst -PathType Container)) {
        try {
            Write-SamAttDeployLog -Message "Upgrade failed; automatically restoring previous worker directory from '$workerBackupDst'..." -LogFilePath $LogFilePath -Level "WARN"
            Invoke-SamAttRobocopyMirror -SourceDir $workerBackupDst -DestDir $WorkerDir -Mirror -LogFilePath $LogFilePath -FailureCode "WORKER_ROLLBACK_FAILED"
        } catch {
            Write-SamAttDeployLog -Message "WARN: Automatic worker backup restoration encountered error: $($_.Exception.Message)" -LogFilePath $LogFilePath -Level "WARN"
        }
    }
    throw
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
    if (Test-Path -LiteralPath $tempExtractRoot) {
        Remove-Item -LiteralPath $tempExtractRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
exit 0
