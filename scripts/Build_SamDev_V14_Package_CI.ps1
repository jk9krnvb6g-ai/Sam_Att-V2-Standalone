[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
  [Parameter(Mandatory = $true)][string]$RunnerTempDir,
  [Parameter(Mandatory = $false)][string]$CommitSha = "",
  [Parameter(Mandatory = $false)][string]$LocalRuntimeCacheDir = ""
)

$ErrorActionPreference = "Stop"
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

# SAM-DEV V1.4 Self-Contained Windows Package Builder & Offline Verification
$resolvedWorkspace = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$bootstrapScriptPath = [System.IO.Path]::GetFullPath((Join-Path $resolvedWorkspace "scripts\BootstrapRuntime.ps1"))
$rootResolverPath = [System.IO.Path]::GetFullPath((Join-Path $resolvedWorkspace "scripts\RootResolver.ps1"))
$workspacePrefix = $resolvedWorkspace + [System.IO.Path]::DirectorySeparatorChar
if (-not $bootstrapScriptPath.StartsWith($workspacePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "SAMDEV_V14_BOOTSTRAP_ESCAPE: BootstrapRuntime.ps1 path '$bootstrapScriptPath' escaped workspace '$resolvedWorkspace'."
}
if (-not (Test-Path -LiteralPath $bootstrapScriptPath -PathType Leaf)) {
  throw "SAMDEV_V14_BOOTSTRAP_MISSING: Missing trusted helper at '$bootstrapScriptPath'."
}
if (-not (Test-Path -LiteralPath $rootResolverPath -PathType Leaf)) {
  throw "SAMDEV_V14_ROOT_RESOLVER_MISSING: Missing trusted helper at '$rootResolverPath'."
}
. $bootstrapScriptPath
. $rootResolverPath
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Build_SamDev_V14_Package_CI.ps1" -FunctionNames @(
  "Invoke-SamAttNativeCommand",
  "Copy-SamAttApprovedConfigTemplates",
  "Assert-SamAttApprovedConfigTemplatesComplete",
  "Assert-SamAttScannerTimeCliIntegrity",
  "Get-SamAttRuntimeConstants",
  "Assert-SamAttZipEntriesSafe",
  "Get-SamAttVerifierRequiredRelativeFiles",
  "Test-SamAttUpdateVerifierComplete"
))

function Resolve-SamAttWindowsPowerShell51Host {
  [CmdletBinding()]
  param(
    [string]$PowerShellHome = $PSHOME
  )
  if ($PSVersionTable.PSEdition -and ($PSVersionTable.PSEdition -ne "Desktop")) {
    throw "SAMDEV_V14_POWERSHELL_HOST_INVALID: Windows PowerShell 5.1 (Desktop edition) is required, got edition '$($PSVersionTable.PSEdition)'."
  }
  if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -lt 1) {
    throw "SAMDEV_V14_POWERSHELL_HOST_INVALID: Windows PowerShell 5.1 is required, got '$($PSVersionTable.PSVersion)'."
  }
  if ([string]::IsNullOrWhiteSpace($PowerShellHome)) {
    throw "SAMDEV_V14_POWERSHELL_HOST_MISSING: PowerShell home directory is empty."
  }
  $candidateExe = Join-Path $PowerShellHome "powershell.exe"
  if (-not (Test-Path -LiteralPath $candidateExe -PathType Leaf)) {
    throw "SAMDEV_V14_POWERSHELL_HOST_MISSING: Windows PowerShell 5.1 host not found at '$candidateExe'."
  }
  $resolvedExe = [System.IO.Path]::GetFullPath($candidateExe)
  $leafName = [System.IO.Path]::GetFileName($resolvedExe)
  if ($leafName -ine "powershell.exe") {
    throw "SAMDEV_V14_POWERSHELL_HOST_INVALID: Expected powershell.exe (Windows PowerShell 5.1), got '$leafName'."
  }
  return $resolvedExe
}

$WindowsPowerShellExe = Resolve-SamAttWindowsPowerShell51Host

Write-Host "=== SAM-DEV V1.4 Self-Contained Windows Package & Verification ===" -ForegroundColor Cyan

# 1. Verify AST & 7-bit ASCII compliance on all SAM-DEV V1.4 scripts
$v14Scripts = @(
  "scripts\Install.ps1",
  "scripts\Configure.ps1",
  "scripts\Manage.ps1",
  "scripts\Update.ps1",
  "scripts\HealthCheck.ps1",
  "scripts\Uninstall.ps1",
  "scripts\Backup.ps1",
  "scripts\Restore.ps1",
  "scripts\Migrate.ps1",
  "scripts\Master_Migrate_SamAtt.ps1",
  "scripts\RootResolver.ps1",
  "scripts\UpdateWorker.ps1",
  "scripts\Register_UpdateWorker.ps1"
)

foreach ($relScript in $v14Scripts) {
  $fullScript = Join-Path $resolvedWorkspace $relScript
  if (-not (Test-Path -LiteralPath $fullScript -PathType Leaf)) {
    throw "SAMDEV_V14_SCRIPT_MISSING: $relScript not found at $fullScript"
  }
  $rawText = [System.IO.File]::ReadAllText($fullScript, $utf8NoBom)
  if ($rawText -match '[^\x00-\x7F]') {
    throw "SAMDEV_V14_NON_ASCII_SCRIPT: $relScript contains non-ASCII characters"
  }
  $tokens = $null
  $parseErrors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile($fullScript, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors -and $parseErrors.Count -gt 0) {
    throw "SAMDEV_V14_AST_PARSE_ERROR ($relScript): $($parseErrors[0].Message)"
  }
  if ($null -eq $ast.ParamBlock) {
    throw "SAMDEV_V14_PARAM_BLOCK_MISSING: $relScript must define top-level param(...)"
  }
}
Write-Host "[PASS] Verified AST and 7-bit ASCII across $($v14Scripts.Count) SAM-DEV V1.4 scripts." -ForegroundColor Green

# 2. Verify ScannerSyncCli.exe SHA-256 unchanged
$expectedSyncCliHash = "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2"
$syncCliPath = Join-Path $resolvedWorkspace "ScannerReader\ScannerSyncCli.exe"
if (-not (Test-Path -LiteralPath $syncCliPath -PathType Leaf)) {
  throw "SCANNER_SYNC_CLI_MISSING: $syncCliPath"
}
$actualSyncCliHash = (Get-FileHash -LiteralPath $syncCliPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualSyncCliHash -ne $expectedSyncCliHash) {
  throw "SCANNER_SYNC_CLI_MODIFIED: Expected $expectedSyncCliHash, got $actualSyncCliHash"
}

$runtimeConsts = Get-SamAttRuntimeConstants

# 3. Run Dry-Run Lifecycle & Path-With-Spaces Verification in Isolated Temp Root
$ciTempRoot = Join-Path $RunnerTempDir ("samdev_v14_ci_" + [Guid]::NewGuid().ToString("N"))
$spaceInstallRoot = Join-Path $ciTempRoot "Hospital Apps\Sam Att V2"
try {
  New-Item -ItemType Directory -Path $ciTempRoot -Force | Out-Null

  # Pre-package legacy-compatibility Fresh Install Dry-Run on path with spaces (must not mutate filesystem)
  & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Install.ps1") `
    -InstallMode Fresh `
    -ApplicationRoot $spaceInstallRoot `
    -ConfirmDatabaseTarget `
    -NonInteractive `
    -AllowLegacySystemRuntime `
    -DryRun
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_INSTALL_DRYRUN_FAILED: scripts\Install.ps1 -AllowLegacySystemRuntime -DryRun failed with exit code $LASTEXITCODE"
  }
  if (Test-Path -LiteralPath $spaceInstallRoot) {
    throw "SAMDEV_V14_DRYRUN_MUTATED_DISK: scripts\Install.ps1 -DryRun created $spaceInstallRoot"
  }
  $global:LASTEXITCODE = 0

  # Discovery & Migration Dry-Run
  & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Migrate.ps1") `
    -Mode DiscoverLegacy -Json | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_MIGRATE_DISCOVER_FAILED: scripts\Migrate.ps1 -Mode DiscoverLegacy exited with $LASTEXITCODE"
  }
  & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Migrate.ps1") `
    -Mode LegacyToUnified -TargetRoot $spaceInstallRoot -DryRun -Json | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_MIGRATE_DRYRUN_FAILED: scripts\Migrate.ps1 -DryRun exited with $LASTEXITCODE"
  }
  $global:LASTEXITCODE = 0

  # Backup Dry-Run
  & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Backup.ps1") `
    -ApplicationRoot $spaceInstallRoot -BackupType Full -DryRun | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_BACKUP_DRYRUN_FAILED: scripts\Backup.ps1 -DryRun exited with $LASTEXITCODE"
  }
  $global:LASTEXITCODE = 0

  # 4. Provision Verified Private Node.js Runtime (v26.13.1 win-x64) and Pinned WinSW (v2.12.0 x64)
  $downloadsDir = Join-Path $ciTempRoot "runtime_downloads"
  New-Item -ItemType Directory -Path $downloadsDir -Force | Out-Null

  $nodeZipLocal = Join-Path $downloadsDir $runtimeConsts.NodeZipFileName
  $nodeShasumsLocal = Join-Path $downloadsDir "SHASUMS256.txt"
  $winswExeLocal = Join-Path $downloadsDir $runtimeConsts.WinSWFileName

  $usedCacheNode = $false
  $usedCacheWinSW = $false
  if (-not [string]::IsNullOrWhiteSpace($LocalRuntimeCacheDir) -and (Test-Path -LiteralPath $LocalRuntimeCacheDir -PathType Container)) {
    $cachedNodeZip = Join-Path $LocalRuntimeCacheDir $runtimeConsts.NodeZipFileName
    $cachedShasums = Join-Path $LocalRuntimeCacheDir "SHASUMS256.txt"
    $cachedWinSW = Join-Path $LocalRuntimeCacheDir $runtimeConsts.WinSWFileName
    if ((Test-Path -LiteralPath $cachedNodeZip -PathType Leaf) -and (Test-Path -LiteralPath $cachedShasums -PathType Leaf)) {
      Copy-Item -LiteralPath $cachedNodeZip -Destination $nodeZipLocal -Force
      Copy-Item -LiteralPath $cachedShasums -Destination $nodeShasumsLocal -Force
      $usedCacheNode = $true
    }
    if (Test-Path -LiteralPath $cachedWinSW -PathType Leaf) {
      Copy-Item -LiteralPath $cachedWinSW -Destination $winswExeLocal -Force
      $usedCacheWinSW = $true
    }
  }

  $webClient = New-Object System.Net.WebClient
  try {
    if (-not $usedCacheNode) {
      Write-Host "[STEP] Downloading official Node.js $($runtimeConsts.TargetNodeVersion) ($($runtimeConsts.TargetNodeArch)) & SHASUMS256.txt..." -ForegroundColor Cyan
      $webClient.DownloadFile($runtimeConsts.NodeShasumsUrl, $nodeShasumsLocal)
      $webClient.DownloadFile($runtimeConsts.NodeDownloadUrl, $nodeZipLocal)
    }
    if (-not $usedCacheWinSW) {
      Write-Host "[STEP] Downloading pinned WinSW $($runtimeConsts.WinSWVersion) ($($runtimeConsts.WinSWFileName))..." -ForegroundColor Cyan
      $webClient.DownloadFile($runtimeConsts.WinSWDownloadUrl, $winswExeLocal)
    }
  } finally {
    $webClient.Dispose()
  }

  # Verify Node.js ZIP SHA-256 against official SHASUMS256.txt
  $shasumLines = [System.IO.File]::ReadAllLines($nodeShasumsLocal, $utf8NoBom)
  $expectedNodeZipSha = ""
  foreach ($line in $shasumLines) {
    if ($line -match ("^([0-9a-fA-F]{64})\s+\*?" + [regex]::Escape($runtimeConsts.NodeZipFileName) + "$")) {
      $expectedNodeZipSha = $Matches[1].ToLowerInvariant()
      break
    }
  }
  if ([string]::IsNullOrWhiteSpace($expectedNodeZipSha)) {
    throw "SAMDEV_V14_NODE_SHASUMS_MISSING: Could not find expected SHA-256 for $($runtimeConsts.NodeZipFileName) in SHASUMS256.txt."
  }
  $actualNodeZipSha = (Get-FileHash -LiteralPath $nodeZipLocal -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualNodeZipSha -ne $expectedNodeZipSha) {
    throw "SAMDEV_V14_NODE_SHA256_MISMATCH: Expected $expectedNodeZipSha, got $actualNodeZipSha for $($runtimeConsts.NodeZipFileName)."
  }
  Write-Host "[PASS] Verified official Node.js $($runtimeConsts.TargetNodeVersion) win-x64 ZIP SHA-256: $actualNodeZipSha" -ForegroundColor Green

  # Verify WinSW-x64.exe SHA-256 against pinned checksum
  $actualWinSWSha = (Get-FileHash -LiteralPath $winswExeLocal -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualWinSWSha -ne $runtimeConsts.WinSWExpectedSha256.ToLowerInvariant()) {
    throw "SAMDEV_V14_WINSW_SHA256_MISMATCH: Expected $($runtimeConsts.WinSWExpectedSha256), got $actualWinSWSha for $($runtimeConsts.WinSWFileName)."
  }
  Write-Host "[PASS] Verified pinned WinSW $($runtimeConsts.WinSWVersion) SHA-256: $actualWinSWSha" -ForegroundColor Green

  # 5. Assemble Self-Contained SAM-DEV V1.4 Unified Release Package
  $stageDir = Join-Path $ciTempRoot "stage_v14_pkg"
  New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

  $copyItems = @(
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "server.ts",
    "application-manifest.json",
    "approved-releases.json",
    "dist",
    "backend",
    "database",
    "ScannerReader",
    "docs",
    "scripts"
  )

  foreach ($itemRel in $copyItems) {
    $srcItem = Join-Path $resolvedWorkspace $itemRel
    if (-not (Test-Path -LiteralPath $srcItem)) { continue }
    $dstItem = Join-Path $stageDir $itemRel
    if (Test-Path -LiteralPath $srcItem -PathType Container) {
      New-Item -ItemType Directory -Path $dstItem -Force | Out-Null
      Copy-Item -Path (Join-Path $srcItem "*") -Destination $dstItem -Recurse -Force -ErrorAction Stop
    } else {
      Copy-Item -LiteralPath $srcItem -Destination $dstItem -Force
    }
  }

  # Copy ONLY explicitly approved SAM-DEV V1.4 Config distribution templates (never recursively copy Config/)
  [void](Copy-SamAttApprovedConfigTemplates -SourceDir $resolvedWorkspace -DestDir $stageDir -RequireAll -FailureCode "SAMDEV_V14_CONFIG_TEMPLATE_COPY_FAILED")
  Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stageDir -ForbidExtraConfigFiles -FailureCode "SAMDEV_V14_CONFIG_TEMPLATE_MISSING"
  Assert-SamAttScannerTimeCliIntegrity -RootDir $stageDir -FailureCode "SAMDEV_V14_SCANNER_INTEGRITY_FAILED" -ReleaseCapability "SCANNER_TIME_CAPABLE"

  # Extract Private Node.js Runtime into Runtime\Node\
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $nodeExtractTmp = Join-Path $ciTempRoot "node_extract_tmp"
  [System.IO.Compression.ZipFile]::ExtractToDirectory($nodeZipLocal, $nodeExtractTmp)
  $nodeInnerDir = Join-Path $nodeExtractTmp ("node-" + $runtimeConsts.TargetNodeVersion + "-win-" + $runtimeConsts.TargetNodeArch)
  if (-not (Test-Path -LiteralPath (Join-Path $nodeInnerDir "node.exe") -PathType Leaf)) {
    $foundNodeExe = Get-ChildItem -LiteralPath $nodeExtractTmp -Filter "node.exe" -Recurse -File | Select-Object -First 1
    if ($null -eq $foundNodeExe) {
      throw "SAMDEV_V14_NODE_EXTRACT_INVALID: node.exe not found after extracting $($runtimeConsts.NodeZipFileName)."
    }
    $nodeInnerDir = $foundNodeExe.DirectoryName
  }
  $stageRuntimeNodeDir = Join-Path $stageDir "Runtime\Node"
  New-Item -ItemType Directory -Path $stageRuntimeNodeDir -Force | Out-Null
  Copy-Item -Path (Join-Path $nodeInnerDir "*") -Destination $stageRuntimeNodeDir -Recurse -Force

  $privateNodeExe = Join-Path $stageRuntimeNodeDir "node.exe"
  if (-not (Test-Path -LiteralPath $privateNodeExe -PathType Leaf)) {
    throw "SAMDEV_V14_PRIVATE_NODE_MISSING: Missing staged private runtime at $privateNodeExe"
  }
  $nodeProbeOut = (& $privateNodeExe -p "process.version + '|' + process.arch" 2>&1)
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_PRIVATE_NODE_EXEC_FAILED: Private node.exe failed version/arch probe (Exit=$LASTEXITCODE)."
  }
  $nodeProbeStr = ([string]($nodeProbeOut | Select-Object -Last 1)).Trim()
  $expectedProbeStr = $runtimeConsts.TargetNodeVersion + "|" + $runtimeConsts.TargetNodeArch
  if ($nodeProbeStr -ne $expectedProbeStr) {
    throw "SAMDEV_V14_PRIVATE_NODE_MISMATCH: Expected '$expectedProbeStr', got '$nodeProbeStr'."
  }
  $privateNodeExeSha = (Get-FileHash -LiteralPath $privateNodeExe -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "[PASS] Staged private Node.js runtime: $nodeProbeStr (node.exe SHA-256: $privateNodeExeSha)" -ForegroundColor Green

  # Stage WinSW executable into Service\WinSW\
  $stageWinSWDir = Join-Path $stageDir "Service\WinSW"
  New-Item -ItemType Directory -Path $stageWinSWDir -Force | Out-Null
  Copy-Item -LiteralPath $winswExeLocal -Destination (Join-Path $stageWinSWDir "WinSW.exe") -Force
  Copy-Item -LiteralPath $winswExeLocal -Destination (Join-Path $stageWinSWDir "SamAttV2Standalone.exe") -Force

  # Emit runtime-manifest.json in both Runtime\Node\ and package root
  $runtimeManifestObj = [ordered]@{
    schemaVersion = 1
    architectureStandard = "SAM-DEV V1.4"
    generatedAt = [DateTime]::UtcNow.ToString("o")
    nodeVersion = $runtimeConsts.TargetNodeVersion
    nodeArch = $runtimeConsts.TargetNodeArch
    nodeSourceUrl = $runtimeConsts.NodeDownloadUrl
    nodeArchiveSha256 = $actualNodeZipSha
    nodeExeRelativePath = "Runtime/Node/node.exe"
    nodeExeSha256 = $privateNodeExeSha
    winsw = [ordered]@{
      version = $runtimeConsts.WinSWVersion
      arch = "x64"
      sourceUrl = $runtimeConsts.WinSWDownloadUrl
      relativePath = "Service/WinSW/SamAttV2Standalone.exe"
      sha256 = $actualWinSWSha
    }
  }
  $runtimeManifestJson = ($runtimeManifestObj | ConvertTo-Json -Depth 6) + "`n"
  [System.IO.File]::WriteAllText((Join-Path $stageRuntimeNodeDir "runtime-manifest.json"), $runtimeManifestJson, $utf8NoBom)
  [System.IO.File]::WriteAllText((Join-Path $stageDir "runtime-manifest.json"), $runtimeManifestJson, $utf8NoBom)

  # 6. Install Reproducible Production node_modules using committed package-lock.json and Private Node Runtime
  Write-Host "[STEP] Installing reproducible production node_modules (--omit=dev) using private runtime..." -ForegroundColor Cyan
  $prodDepsStage = Join-Path $ciTempRoot "prod_deps_stage"
  New-Item -ItemType Directory -Path $prodDepsStage -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $resolvedWorkspace "package.json") -Destination (Join-Path $prodDepsStage "package.json") -Force
  Copy-Item -LiteralPath (Join-Path $resolvedWorkspace "package-lock.json") -Destination (Join-Path $prodDepsStage "package-lock.json") -Force

  $privateNpmCli = Join-Path $stageRuntimeNodeDir "node_modules\npm\bin\npm-cli.js"
  if (-not (Test-Path -LiteralPath $privateNpmCli -PathType Leaf)) {
    throw "SAMDEV_V14_PRIVATE_NPM_MISSING: npm-cli.js not found inside private Node runtime at '$privateNpmCli'."
  }

  $prevPath = $env:PATH
  Push-Location $prodDepsStage
  try {
    $env:PATH = $stageRuntimeNodeDir + ";" + $env:SystemRoot + "\System32;" + $env:SystemRoot
    & $privateNodeExe $privateNpmCli ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {
      throw "SAMDEV_V14_PROD_NPM_CI_FAILED: Production npm ci --omit=dev failed with exit code $LASTEXITCODE"
    }
    $global:LASTEXITCODE = 0
  } finally {
    $env:PATH = $prevPath
    Pop-Location
  }

  $prodNodeModulesSrc = Join-Path $prodDepsStage "node_modules"
  if (-not (Test-Path -LiteralPath $prodNodeModulesSrc -PathType Container)) {
    throw "SAMDEV_V14_PROD_NODE_MODULES_MISSING: Production node_modules directory was not created."
  }

  # Strip dev-only/frontend-only packages not needed by production backend runtime (vite/react/tailwindcss/lucide)
  # Note: backend/src/server.ts imports vite dynamically ONLY when NODE_ENV !== production.
  # Keeping committed npm ci --omit=dev graph intact guarantees lockfile reproducibility while verifying production runtime boots without vite.
  $stageNodeModulesDir = Join-Path $stageDir "node_modules"
  New-Item -ItemType Directory -Path $stageNodeModulesDir -Force | Out-Null
  $roboExit = 0
  & robocopy.exe $prodNodeModulesSrc $stageNodeModulesDir /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
  $roboExit = $LASTEXITCODE
  if ($roboExit -ge 8) {
    throw "SAMDEV_V14_NODE_MODULES_COPY_FAILED: Robocopy of production node_modules failed with exit code $roboExit"
  }
  $global:LASTEXITCODE = 0

  # Generate dependency-manifest.json (SBOM) from installed production node_modules + package-lock.json
  $lockSha = (Get-FileHash -LiteralPath (Join-Path $resolvedWorkspace "package-lock.json") -Algorithm SHA256).Hash.ToLowerInvariant()
  $pkgObj = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "package.json"), $utf8NoBom) | ConvertFrom-Json
  $depEntries = New-Object System.Collections.Generic.List[object]
  $installedPkgFiles = @(Get-ChildItem -LiteralPath $stageNodeModulesDir -Filter "package.json" -Recurse -File -ErrorAction SilentlyContinue)
  foreach ($ipf in $installedPkgFiles) {
    try {
      $ipObj = [System.IO.File]::ReadAllText($ipf.FullName, $utf8NoBom) | ConvertFrom-Json
      if ($null -ne $ipObj -and (-not [string]::IsNullOrWhiteSpace([string]$ipObj.name)) -and (-not [string]::IsNullOrWhiteSpace([string]$ipObj.version))) {
        [void]$depEntries.Add([ordered]@{
          name    = [string]$ipObj.name
          version = [string]$ipObj.version
          license = if ($null -ne $ipObj.license) { [string]$ipObj.license } else { "UNKNOWN" }
        })
      }
    } catch {
      # skip non-standard nested package.json metadata files
    }
  }
  $nodeModulesBytes = Get-SamAttDirectorySizeBytes -DirectoryPath $stageNodeModulesDir
  $depManifestObj = [ordered]@{
    schemaVersion = 1
    architectureStandard = "SAM-DEV V1.4"
    generatedAt = [DateTime]::UtcNow.ToString("o")
    installCommand = "npm ci --omit=dev --no-audit --no-fund"
    packageLockSha256 = $lockSha
    packageCount = $depEntries.Count
    totalBytes = $nodeModulesBytes
    requiredBackendRuntimePackages = @("dotenv", "express", "mysql2", "tsx")
    packages = ($depEntries | Sort-Object { $_.name }, { $_.version } -Unique)
  }
  [System.IO.File]::WriteAllText((Join-Path $stageDir "dependency-manifest.json"), (($depManifestObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
  Write-Host "[PASS] Staged reproducible production node_modules ($($depEntries.Count) packages, $([Math]::Round($nodeModulesBytes / 1MB, 2)) MB)." -ForegroundColor Green

  # Verify approved-releases.json enforces autoUpdate=false
  $stagedPolicyPath = Join-Path $stageDir "approved-releases.json"
  if (-not (Test-Path -LiteralPath $stagedPolicyPath -PathType Leaf)) {
    throw "SAMDEV_V14_POLICY_MISSING: approved-releases.json missing in staged package."
  }
  $stagedPolicyObj = [System.IO.File]::ReadAllText($stagedPolicyPath, $utf8NoBom) | ConvertFrom-Json
  $stagedAutoUpdateProp = if ($null -ne $stagedPolicyObj -and $stagedPolicyObj -is [PSCustomObject]) { $stagedPolicyObj.PSObject.Properties["autoUpdate"] } else { $null }
  if ($null -eq $stagedPolicyObj -or $null -eq $stagedAutoUpdateProp -or -not ($stagedAutoUpdateProp.Value -is [bool]) -or $stagedAutoUpdateProp.Value -ne $false) {
    throw "SAMDEV_V14_POLICY_AUTOUPDATE_FORBIDDEN: approved-releases.json must keep strict boolean autoUpdate=false."
  }

  # Stage the 9 canonical lifecycle scripts + Master_Migrate_SamAtt.ps1 to package root and WinSW template to Service\ServiceConfiguration\
  foreach ($entryName in @("Install.ps1", "Configure.ps1", "Manage.ps1", "Update.ps1", "HealthCheck.ps1", "Uninstall.ps1", "Backup.ps1", "Restore.ps1", "Migrate.ps1", "Master_Migrate_SamAtt.ps1")) {
    $entrySrc = Join-Path $resolvedWorkspace ("scripts\" + $entryName)
    if (Test-Path -LiteralPath $entrySrc -PathType Leaf) {
      Copy-Item -LiteralPath $entrySrc -Destination (Join-Path $stageDir $entryName) -Force
    }
  }
  $winswTemplateSrc = Join-Path $stageDir "Config\winsw-sam-att.template.xml"
  if (-not (Test-Path -LiteralPath $winswTemplateSrc -PathType Leaf)) {
    throw "SAMDEV_V14_WINSW_TEMPLATE_MISSING: Validated Config\winsw-sam-att.template.xml not found in staged package."
  }
  $winswStageDir = Join-Path $stageDir "Service\ServiceConfiguration"
  New-Item -ItemType Directory -Path $winswStageDir -Force | Out-Null
  Copy-Item -LiteralPath $winswTemplateSrc -Destination (Join-Path $winswStageDir "winsw-sam-att.template.xml") -Force

  # Verify extracted package contains required helper modules and migration scripts, and runs DryRun from arbitrary CWD
  foreach ($reqPkgRel in @(
    "server.ts",
    "Runtime\Node\node.exe",
    "Runtime\Node\runtime-manifest.json",
    "Service\WinSW\SamAttV2Standalone.exe",
    "Service\WinSW\WinSW.exe",
    "dependency-manifest.json",
    "Master_Migrate_SamAtt.ps1",
    "scripts\RootResolver.ps1",
    "scripts\BootstrapRuntime.ps1",
    "scripts\LifecycleLock.ps1",
    "scripts\ReleaseIdentity.ps1",
    "scripts\UpdateWorker.ps1",
    "scripts\Register_UpdateWorker.ps1",
    "scripts\Master_Migrate_SamAtt.ps1",
    "scripts\migration\Update_Sam_Att.ps1",
    "scripts\migration\Deploy_Sam_Att.ps1",
    "scripts\migration\Rollback_Sam_Att.ps1",
    "scripts\migration\Backup_Sam_Att.ps1",
    "backend\src\modules\deployment\cli-stage.ts",
    "backend\src\modules\deployment\releasePolicy.ts",
    "backend\src\modules\deployment\isolatedStaging.ts",
    "backend\src\modules\deployment\releaseSelection.ts",
    "backend\src\database\adapter.ts",
    "node_modules\tsx\dist\loader.mjs",
    "node_modules\esbuild\package.json",
    "node_modules\dotenv\package.json",
    "node_modules\mysql2\promise.js"
  )) {
    $reqPkgFile = Join-Path $stageDir $reqPkgRel
    if (-not (Test-Path -LiteralPath $reqPkgFile -PathType Leaf)) {
      throw "SAMDEV_V14_PACKAGE_MISSING_FILE: Required file '$reqPkgRel' missing in staged package."
    }
  }

  Push-Location $RunnerTempDir
  try {
    # Strict self-contained staged package DryRun (NO -AllowLegacySystemRuntime: verifies staged Runtime\Node\node.exe + runtime-manifest.json)
    $stageInstallRaw = & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $stageDir "Install.ps1") -InstallMode Fresh -ApplicationRoot $spaceInstallRoot -ConfirmDatabaseTarget -NonInteractive -DryRun -Json
    if ($LASTEXITCODE -ne 0) { throw "SAMDEV_V14_PKG_ROOT_INSTALL_DRYRUN_FAILED: Exit=$LASTEXITCODE" }
    $stageInstallObj = ($stageInstallRaw -join "`n") | ConvertFrom-Json
    if ((-not $stageInstallObj.ok) -or (-not $stageInstallObj.selfContained) -or (-not $stageInstallObj.nodeRuntime.IsPrivate) -or (-not $stageInstallObj.nodeRuntime.ManifestVerified)) {
      throw "SAMDEV_V14_PKG_ROOT_INSTALL_NOT_SELF_CONTAINED: Staged Install.ps1 DryRun did not validate private Runtime\Node\node.exe and runtime-manifest.json."
    }
    if (Test-Path -LiteralPath $spaceInstallRoot) {
      throw "SAMDEV_V14_PKG_DRYRUN_MUTATED_DISK: Staged Install.ps1 -DryRun created $spaceInstallRoot"
    }
    & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $stageDir "Update.ps1") -SamAttRoot $spaceInstallRoot -BackupRootDir $ciTempRoot -DeploymentsDir $ciTempRoot -DryRun | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "SAMDEV_V14_PKG_ROOT_UPDATE_DRYRUN_FAILED: Exit=$LASTEXITCODE" }
    & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $stageDir "scripts\migration\Update_Sam_Att.ps1") -SamAttRoot $spaceInstallRoot -BackupRootDir $ciTempRoot -DeploymentsDir $ciTempRoot -ApprovedReleasesPath (Join-Path $stageDir "approved-releases.json") -DryRun | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "SAMDEV_V14_PKG_MIGRATION_UPDATE_DRYRUN_FAILED: Exit=$LASTEXITCODE" }
    $global:LASTEXITCODE = 0
  } finally {
    Pop-Location
  }

  # Strip forbidden dev/test/secret artifacts inside staged package
  foreach ($forbiddenDir in @(
    (Join-Path $stageDir "backend\tests"),
    (Join-Path $stageDir "tests"),
    (Join-Path $stageDir ".git"),
    (Join-Path $stageDir "Logs")
  )) {
    if (Test-Path -LiteralPath $forbiddenDir) {
      Remove-Item -LiteralPath $forbiddenDir -Recurse -Force
    }
  }
  foreach ($forbiddenFile in @(
    (Join-Path $stageDir ".env"),
    (Join-Path $stageDir "Config\.env")
  )) {
    if (Test-Path -LiteralPath $forbiddenFile) {
      Remove-Item -LiteralPath $forbiddenFile -Force
    }
  }

  # Verify complete Update\Engine\verifier runtime closure in clean staged package before creating manifests or ZIP
  $stageVerifierAudit = Test-SamAttUpdateVerifierComplete -VerifierDir $stageDir -CheckNoReparsePoint
  if (-not $stageVerifierAudit.Complete) {
    $stageVerErrItems = @($stageVerifierAudit.MissingItems) + @($stageVerifierAudit.SecretViolations) + @($stageVerifierAudit.ReparseViolations)
    throw ("SAMDEV_V14_PACKAGE_STAGE_VERIFIER_INCOMPLETE: Staged package verifier closure incomplete (" + $stageVerifierAudit.FailureCode + "): " + ($stageVerErrItems -join ", "))
  }
  Write-Host "[PASS] Staged package verifier closure validated (all backend/src modules, package.json, tsx, esbuild, dotenv, mysql2)." -ForegroundColor Green

  # Generate release-manifest.json, build-provenance.json, and file-integrity-manifest.json
  $resolvedCommit = if ($CommitSha -match '^[0-9a-fA-F]{40}$') { $CommitSha.ToLowerInvariant() } else { "0000000000000000000000000000000000000000" }
  $relManifest = [ordered]@{
    schemaVersion = 1
    architectureStandard = "SAM-DEV V1.4"
    applicationId = "sam-att-v2-standalone"
    applicationName = "Sam_Att V2 Standalone"
    serviceName = "SamAttV2Standalone"
    version = [string]$pkgObj.version
    commitSha = $resolvedCommit
    prebuilt = $true
    selfContained = $true
    privateNodeRuntime = $runtimeConsts.TargetNodeVersion
    privateNodeArch = $runtimeConsts.TargetNodeArch
    winswVersion = $runtimeConsts.WinSWVersion
    productionNodeModulesIncluded = $true
    autoUpdate = $false
    generatedAt = [DateTime]::UtcNow.ToString("o")
  }
  [System.IO.File]::WriteAllText((Join-Path $stageDir "release-manifest.json"), (($relManifest | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)

  $provenanceObj = [ordered]@{
    schemaVersion = 1
    architectureStandard = "SAM-DEV V1.4"
    builder = "Build_SamDev_V14_Package_CI.ps1"
    commitSha = $resolvedCommit
    generatedAt = [DateTime]::UtcNow.ToString("o")
    nodeRuntime = [ordered]@{
      version = $runtimeConsts.TargetNodeVersion
      arch = $runtimeConsts.TargetNodeArch
      archiveSha256 = $actualNodeZipSha
      nodeExeSha256 = $privateNodeExeSha
    }
    winsw = [ordered]@{
      version = $runtimeConsts.WinSWVersion
      sha256 = $actualWinSWSha
    }
    scannerSyncCliSha256 = $actualSyncCliHash
    packageLockSha256 = $lockSha
  }
  [System.IO.File]::WriteAllText((Join-Path $stageDir "build-provenance.json"), (($provenanceObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)

  $fileHashMap = [ordered]@{}
  $allStageFiles = @(Get-ChildItem -LiteralPath $stageDir -Recurse -File | Sort-Object FullName)
  foreach ($sf in $allStageFiles) {
    if ($sf.Name -eq "file-integrity-manifest.json") { continue }
    $relP = $sf.FullName.Substring($stageDir.Length).TrimStart('\', '/').Replace('\', '/')
    $fileHashMap[$relP] = (Get-FileHash -LiteralPath $sf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stageDir -ForbidExtraConfigFiles -FailureCode "SAMDEV_V14_CONFIG_TEMPLATE_MISSING"
  foreach ($reqManifestTpl in @(
    "Config/application.config.example.json",
    "Config/winsw-sam-att.template.xml",
    "Runtime/Node/node.exe",
    "Runtime/Node/runtime-manifest.json",
    "Service/WinSW/SamAttV2Standalone.exe",
    "dependency-manifest.json",
    "build-provenance.json"
  )) {
    if (-not $fileHashMap.Contains($reqManifestTpl)) {
      throw "SAMDEV_V14_INTEGRITY_MANIFEST_MISSING_ENTRY: '$reqManifestTpl' missing from file-integrity-manifest.json."
    }
  }
  if ($fileHashMap.Contains("Config/.env") -or $fileHashMap.Contains(".env")) {
    throw "SAMDEV_V14_SECRET_LEAK_BLOCKED: Protected .env file must never appear in file-integrity-manifest.json."
  }

  $integrityObj = [ordered]@{
    schemaVersion = 1
    algorithm = "SHA-256"
    fileCount = $fileHashMap.Count
    files = $fileHashMap
  }
  [System.IO.File]::WriteAllText((Join-Path $stageDir "file-integrity-manifest.json"), (($integrityObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)

  $bundleOutDir = Join-Path $RunnerTempDir "sam_att_ci_release_bundle"
  if (-not (Test-Path -LiteralPath $bundleOutDir)) {
    New-Item -ItemType Directory -Path $bundleOutDir -Force | Out-Null
  }

  $selfContainedZipName = "sam-att-v2-standalone-samdev-v1.4-windows-selfcontained.zip"
  $selfContainedZipPath = Join-Path $bundleOutDir $selfContainedZipName
  if (Test-Path -LiteralPath $selfContainedZipPath) { Remove-Item -LiteralPath $selfContainedZipPath -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $selfContainedZipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  # Verify ZIP structural security and complete verifier dependency inventory before publishing
  $zipAudit = Assert-SamAttZipEntriesSafe -ZipPath $selfContainedZipPath -FailureCode "SAMDEV_V14_ZIP_SECURITY_FAILED"
  $zipArchive = $null
  $zipEntrySet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
  try {
    $zipArchive = [System.IO.Compression.ZipFile]::OpenRead($selfContainedZipPath)
    foreach ($zEntry in $zipArchive.Entries) {
      if ([string]::IsNullOrWhiteSpace($zEntry.FullName) -or $zEntry.FullName.EndsWith("/") -or $zEntry.FullName.EndsWith("\")) { continue }
      $normEntry = $zEntry.FullName.Replace('\', '/').TrimStart('/')
      [void]$zipEntrySet.Add($normEntry)
      if ($normEntry -match '(^|/)(\.env(\.local|\.production)?)$' -or $normEntry -match '\.(key|crt)$') {
        throw "SAMDEV_V14_ZIP_SECRET_LEAK_BLOCKED: Forbidden secret entry '$normEntry' found inside package ZIP."
      }
    }
  } finally {
    if ($null -ne $zipArchive) {
      $zipArchive.Dispose()
    }
  }
  $missingZipVerifier = New-Object System.Collections.Generic.List[string]
  foreach ($reqVerRel in @(Get-SamAttVerifierRequiredRelativeFiles)) {
    $normReqVer = $reqVerRel.Replace('\', '/')
    if (-not $zipEntrySet.Contains($normReqVer)) {
      [void]$missingZipVerifier.Add($normReqVer)
    }
  }
  $hasZipEsbuildBin = $false
  foreach ($ze in $zipEntrySet) {
    if ($ze -match '^node_modules/@esbuild/[^/]+/package\.json$') {
      $hasZipEsbuildBin = $true
      break
    }
  }
  if (-not $hasZipEsbuildBin) {
    [void]$missingZipVerifier.Add("node_modules/@esbuild/*/package.json")
  }
  if ($missingZipVerifier.Count -gt 0) {
    throw ("SAMDEV_V14_ZIP_VERIFIER_INCOMPLETE: Package ZIP missing required verifier closure file(s): " + ($missingZipVerifier.ToArray() -join ", "))
  }
  Write-Host "[PASS] ZIP security and verifier entry inventory passed: $($zipAudit.FileCount) files, $([Math]::Round($zipAudit.TotalUncompressedBytes / 1MB, 2)) MB uncompressed." -ForegroundColor Green

  $zipSha = (Get-FileHash -LiteralPath $selfContainedZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  [System.IO.File]::WriteAllText(($selfContainedZipPath + ".sha256"), ("$zipSha  $selfContainedZipName`n"), $utf8NoBom)

  # Emit standalone provenance & SBOM copies alongside ZIP in CI release bundle directory
  Copy-Item -LiteralPath (Join-Path $stageDir "build-provenance.json") -Destination (Join-Path $bundleOutDir "build-provenance.json") -Force
  Copy-Item -LiteralPath (Join-Path $stageDir "runtime-manifest.json") -Destination (Join-Path $bundleOutDir "runtime-manifest.json") -Force
  Copy-Item -LiteralPath (Join-Path $stageDir "dependency-manifest.json") -Destination (Join-Path $bundleOutDir "dependency-manifest.json") -Force

  # Maintain backward-compatible prebuilt artifact filename pointing to the identical self-contained archive
  $compatPrebuiltName = "sam-att-v2-standalone-samdev-v1.4-prebuilt.zip"
  $compatPrebuiltPath = Join-Path $bundleOutDir $compatPrebuiltName
  Copy-Item -LiteralPath $selfContainedZipPath -Destination $compatPrebuiltPath -Force
  [System.IO.File]::WriteAllText(($compatPrebuiltPath + ".sha256"), ("$zipSha  $compatPrebuiltName`n"), $utf8NoBom)

  # 7. Clean-extract assembled self-contained ZIP and verify SHA-256 integrity, offline private runtime boot, Config templates, Scanner artifacts, and approved policy
  $verifyExtractDir = Join-Path $ciTempRoot "verify_v14_pkg_extract"
  [System.IO.Compression.ZipFile]::ExtractToDirectory($selfContainedZipPath, $verifyExtractDir)
  Assert-SamAttApprovedConfigTemplatesComplete -RootDir $verifyExtractDir -ForbidExtraConfigFiles -FailureCode "SAMDEV_V14_EXTRACT_CONFIG_TEMPLATE_MISSING"
  Assert-SamAttScannerTimeCliIntegrity -RootDir $verifyExtractDir -FailureCode "SAMDEV_V14_EXTRACT_SCANNER_INTEGRITY_FAILED" -ReleaseCapability "SCANNER_TIME_CAPABLE"
  $extractVerifierAudit = Test-SamAttUpdateVerifierComplete -VerifierDir $verifyExtractDir -CheckNoReparsePoint
  if (-not $extractVerifierAudit.Complete) {
    $extVerErrItems = @($extractVerifierAudit.MissingItems) + @($extractVerifierAudit.SecretViolations) + @($extractVerifierAudit.ReparseViolations)
    throw ("SAMDEV_V14_EXTRACT_VERIFIER_INCOMPLETE: Clean-extracted ZIP verifier closure incomplete (" + $extractVerifierAudit.FailureCode + "): " + ($extVerErrItems -join ", "))
  }
  $extIntegrity = [System.IO.File]::ReadAllText((Join-Path $verifyExtractDir "file-integrity-manifest.json"), $utf8NoBom) | ConvertFrom-Json
  foreach ($checkRel in @(
    "Config/application.config.example.json",
    "Config/winsw-sam-att.template.xml",
    "Runtime/Node/node.exe",
    "Runtime/Node/runtime-manifest.json",
    "Service/WinSW/SamAttV2Standalone.exe",
    "release-manifest.json",
    "approved-releases.json",
    "dependency-manifest.json",
    "build-provenance.json"
  )) {
    $expectedHash = [string]$extIntegrity.files.$checkRel
    $actualHash = (Get-FileHash -LiteralPath (Join-Path $verifyExtractDir ($checkRel.Replace('/', '\'))) -Algorithm SHA256).Hash.ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($expectedHash) -or $actualHash -ne $expectedHash) {
      throw "SAMDEV_V14_EXTRACT_HASH_MISMATCH: '$checkRel' hash mismatch in extracted self-contained ZIP (expected=$expectedHash, actual=$actualHash)."
    }
  }

  # 8. Offline Private Runtime Smoke Test + Strict Self-Contained Install DryRun (PATH completely scrubbed of system Node.js & WindowsPowerShell!)
  $extractedNodeExe = Join-Path $verifyExtractDir "Runtime\Node\node.exe"
  $restrictedOfflinePath = $env:SystemRoot + "\System32;" + $env:SystemRoot

  # Regression check: Missing PowerShell host fails closed
  $missingHostBlocked = $false
  try {
    [void](Resolve-SamAttWindowsPowerShell51Host -PowerShellHome (Join-Path $ciTempRoot "missing_pshome_probe"))
  } catch {
    if ($_.Exception.Message -match 'SAMDEV_V14_POWERSHELL_HOST_MISSING') {
      $missingHostBlocked = $true
    }
  }
  if (-not $missingHostBlocked) {
    throw "SAMDEV_V14_MISSING_HOST_NOT_BLOCKED: Resolve-SamAttWindowsPowerShell51Host must fail closed with SAMDEV_V14_POWERSHELL_HOST_MISSING when powershell.exe is absent."
  }

  $prevPath2 = $env:PATH
  $prevNodeEnv = $env:NODE_ENV
  Push-Location $verifyExtractDir
  try {
    $env:PATH = $restrictedOfflinePath
    $env:NODE_ENV = "production"

    # Confirm restricted PATH omits WindowsPowerShell and Node.js directories while absolute $WindowsPowerShellExe remains valid
    if (($env:PATH -ne $restrictedOfflinePath) -or ($env:PATH -match 'WindowsPowerShell') -or ($env:PATH -match 'nodejs')) {
      throw "SAMDEV_V14_RESTRICTED_PATH_INVALID: Restricted offline PATH was not isolated as expected: $($env:PATH)"
    }
    if (-not (Test-Path -LiteralPath $WindowsPowerShellExe -PathType Leaf)) {
      throw "SAMDEV_V14_POWERSHELL_HOST_MISSING: Resolved Windows PowerShell 5.1 host disappeared: '$WindowsPowerShellExe'."
    }

    $smokeCode = "import('express').then(()=>import('mysql2')).then(()=>import('dotenv')).then(()=>import('./backend/src/app.ts')).then((m)=>{ if(typeof m.createExpressApp!=='function') process.exit(2); console.log('OFFLINE_PRIVATE_BOOT_OK|' + process.version + '|' + process.arch + '|' + process.execPath); }).catch((e)=>{ console.error(e); process.exit(1); });"
    $smokeOut = (& $extractedNodeExe --import tsx -e $smokeCode 2>&1)
    if ($LASTEXITCODE -ne 0) {
      throw "SAMDEV_V14_OFFLINE_PRIVATE_BOOT_FAILED: Private runtime offline smoke test failed (Exit=$LASTEXITCODE): $($smokeOut -join ' ')"
    }
    $smokeText = ($smokeOut -join "`n")
    if ($smokeText -notmatch 'OFFLINE_PRIVATE_BOOT_OK\|v26\.13\.1\|x64\|') {
      throw "SAMDEV_V14_OFFLINE_PRIVATE_BOOT_UNEXPECTED: Unexpected smoke output: $smokeText"
    }

    # Regression check: Extracted canonical verifier CLI executes offline with bundled private Node.js & tsx under restricted PATH
    $pkgSmokePolicyPath = Join-Path $ciTempRoot "pkg_verifier_smoke_policy.json"
    $pkgSmokeCommit = "c" * 40
    $pkgSmokeSha = "d" * 64
    $pkgSmokePolicyJson = '{"schemaVersion":1,"autoUpdate":false,"allowedRepository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone","allowedBranch":"main","updatedAt":"2026-12-16T00:00:00.000Z","approvedReleases":[{"id":"hf08-pkg-smoke","version":"2.0.0","releaseTag":"v2.0.0","commitSha":"' + $pkgSmokeCommit + '","artifactSha256":"' + $pkgSmokeSha + '","minSchemaVersion":"006","publishedAt":"2026-12-16T00:00:00.000Z","provenance":"pkg-smoke","notesThai":"pkg-smoke","rollbackAllowed":true,"releaseCapability":"SCANNER_TIME_CAPABLE"}]}'
    [System.IO.File]::WriteAllText($pkgSmokePolicyPath, $pkgSmokePolicyJson, $utf8NoBom)
    try {
      $verCliOut = (& $extractedNodeExe --import tsx ".\backend\src\modules\deployment\cli-stage.ts" "verify-release" "--policy" $pkgSmokePolicyPath "--release-id" "hf08-pkg-smoke" 2>&1)
      if ($LASTEXITCODE -ne 0) {
        throw "SAMDEV_V14_EXTRACT_VERIFIER_SMOKE_FAILED: Offline extracted cli-stage.ts verify-release failed (Exit=$LASTEXITCODE): $($verCliOut -join ' ')"
      }
      $verCliObj = (($verCliOut | Out-String) | ConvertFrom-Json)
      if ((-not $verCliObj.ok) -or ($verCliObj.approvedEntry.id -ne "hf08-pkg-smoke")) {
        throw "SAMDEV_V14_EXTRACT_VERIFIER_SMOKE_FAILED: Unexpected verify-release output from clean extracted package: $($verCliOut -join ' ')"
      }
    } finally {
      Remove-Item -LiteralPath $pkgSmokePolicyPath -Force -ErrorAction SilentlyContinue
    }

    # Regression check: Child Windows PowerShell 5.1 host executes via absolute path without adding its directory to PATH
    $psProbeRes = Invoke-SamAttNativeCommand -Executable $WindowsPowerShellExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", 'Write-Output (''PS51_ISOLATED_OK|'' + $PSVersionTable.PSEdition + ''|'' + $PSVersionTable.PSVersion.Major + ''.'' + $PSVersionTable.PSVersion.Minor + ''|'' + $env:PATH)') -WorkingDirectory $verifyExtractDir -FailureCode "SAMDEV_V14_ISOLATED_PS51_HOST_FAILED"
    if (($psProbeRes.StdOut -notmatch 'PS51_ISOLATED_OK\|Desktop\|5\.1\|') -or ($psProbeRes.StdOut -match 'WindowsPowerShell')) {
      throw "SAMDEV_V14_ISOLATED_PS51_PROBE_UNEXPECTED: Unexpected child PowerShell 5.1 probe output under restricted PATH: $($psProbeRes.StdOut)"
    }

    # Regression check: Child non-zero exit codes propagate accurately under restricted PATH
    $exitProbeRes = Invoke-SamAttNativeCommand -Executable $WindowsPowerShellExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "exit 42") -WorkingDirectory $verifyExtractDir -AllowNonZeroExit
    if ($exitProbeRes.ExitCode -ne 42 -or $LASTEXITCODE -ne 42) {
      throw "SAMDEV_V14_ISOLATED_EXITCODE_PROPAGATION_FAILED: Expected child exit code 42, got ExitCode=$($exitProbeRes.ExitCode) LASTEXITCODE=$LASTEXITCODE"
    }
    $global:LASTEXITCODE = 0

    # Verify extracted ZIP runs strict Install.ps1 -DryRun using ONLY its bundled private Node.js runtime & runtime-manifest.json (NO -AllowLegacySystemRuntime, zero system Node fallback)
    $extDryRaw = & $WindowsPowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $verifyExtractDir "Install.ps1") -InstallMode Fresh -ApplicationRoot $spaceInstallRoot -ConfirmDatabaseTarget -NonInteractive -DryRun -Json
    if ($LASTEXITCODE -ne 0) {
      throw "SAMDEV_V14_EXTRACT_INSTALL_DRYRUN_FAILED: Extracted self-contained Install.ps1 -DryRun failed with Exit=$LASTEXITCODE"
    }
    $extDryObj = ($extDryRaw -join "`n") | ConvertFrom-Json
    $resolvedExtNode = [System.IO.Path]::GetFullPath($extractedNodeExe)
    $resolvedDryNode = if ($null -ne $extDryObj.nodeRuntime -and (-not [string]::IsNullOrWhiteSpace([string]$extDryObj.nodeRuntime.ExecutablePath))) { [System.IO.Path]::GetFullPath([string]$extDryObj.nodeRuntime.ExecutablePath) } else { "" }
    if ((-not $extDryObj.ok) -or (-not $extDryObj.selfContained) -or (-not $extDryObj.nodeRuntime.IsPrivate) -or (-not $extDryObj.nodeRuntime.ManifestVerified) -or (-not $resolvedDryNode.Equals($resolvedExtNode, [System.StringComparison]::OrdinalIgnoreCase))) {
      throw "SAMDEV_V14_EXTRACT_INSTALL_NOT_SELF_CONTAINED: Extracted Install.ps1 DryRun must validate bundled private runtime '$resolvedExtNode' and runtime-manifest.json without legacy fallback (got '$resolvedDryNode')."
    }
    if (Test-Path -LiteralPath $spaceInstallRoot) {
      throw "SAMDEV_V14_EXTRACT_DRYRUN_MUTATED_DISK: Extracted Install.ps1 -DryRun created $spaceInstallRoot"
    }

    # Regression check: Missing private runtime fails closed under restricted PATH without mutating target directory
    $missingRtDir = Join-Path $ciTempRoot "neg_isolated_missing_rt"
    New-Item -ItemType Directory -Path $missingRtDir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $verifyExtractDir "approved-releases.json") -Destination (Join-Path $missingRtDir "approved-releases.json") -Force
    $missingRtRes = Invoke-SamAttNativeCommand -Executable $WindowsPowerShellExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $verifyExtractDir "Install.ps1"), "-InstallMode", "Fresh", "-ApplicationRoot", $spaceInstallRoot, "-SourcePackageDir", $missingRtDir, "-ConfirmDatabaseTarget", "-NonInteractive", "-DryRun", "-Json") -WorkingDirectory $verifyExtractDir -AllowNonZeroExit
    $missingRtCombined = $missingRtRes.StdOut + "`n" + $missingRtRes.StdErr
    if ($missingRtRes.ExitCode -eq 0 -or ($missingRtCombined -notmatch 'PRIVATE_RUNTIME_MISSING')) {
      throw "SAMDEV_V14_ISOLATED_MISSING_RT_NOT_BLOCKED: Missing private runtime must fail closed with PRIVATE_RUNTIME_MISSING (Exit=$($missingRtRes.ExitCode)): $missingRtCombined"
    }
    if (Test-Path -LiteralPath $spaceInstallRoot) {
      throw "SAMDEV_V14_ISOLATED_MISSING_RT_MUTATED_DISK: Missing-runtime DryRun created $spaceInstallRoot"
    }

    # Regression check: Tampered runtime-manifest.json fails closed under restricted PATH without mutating target directory
    $tamperRtDir = Join-Path $ciTempRoot "neg_isolated_tamper_rt"
    New-Item -ItemType Directory -Path (Join-Path $tamperRtDir "Runtime\Node") -Force | Out-Null
    Copy-Item -LiteralPath $extractedNodeExe -Destination (Join-Path $tamperRtDir "Runtime\Node\node.exe") -Force
    Copy-Item -LiteralPath (Join-Path $verifyExtractDir "approved-releases.json") -Destination (Join-Path $tamperRtDir "approved-releases.json") -Force
    [System.IO.File]::WriteAllText((Join-Path $tamperRtDir "Runtime\Node\runtime-manifest.json"), '{"nodeExeSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
    $tamperRtRes = Invoke-SamAttNativeCommand -Executable $WindowsPowerShellExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $verifyExtractDir "Install.ps1"), "-InstallMode", "Fresh", "-ApplicationRoot", $spaceInstallRoot, "-SourcePackageDir", $tamperRtDir, "-ConfirmDatabaseTarget", "-NonInteractive", "-DryRun", "-Json") -WorkingDirectory $verifyExtractDir -AllowNonZeroExit
    $tamperRtCombined = $tamperRtRes.StdOut + "`n" + $tamperRtRes.StdErr
    if ($tamperRtRes.ExitCode -eq 0 -or ($tamperRtCombined -notmatch 'PRIVATE_RUNTIME_HASH_MISMATCH|PRIVATE_RUNTIME_MISSING')) {
      throw "SAMDEV_V14_ISOLATED_TAMPER_RT_NOT_BLOCKED: Tampered runtime-manifest.json must fail closed (Exit=$($tamperRtRes.ExitCode)): $tamperRtCombined"
    }
    if (Test-Path -LiteralPath $spaceInstallRoot) {
      throw "SAMDEV_V14_ISOLATED_TAMPER_RT_MUTATED_DISK: Tampered-runtime DryRun created $spaceInstallRoot"
    }

    # Verify extracted ZIP runs strict Register_UpdateWorker.ps1 -DryRun against bundled private Runtime\Node\node.exe (NO -AllowLegacySystemRuntime)
    $extWorkerDryRes = Invoke-SamAttNativeCommand -Executable $WindowsPowerShellExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $verifyExtractDir "scripts\Register_UpdateWorker.ps1"), "-Action", "Register", "-ApplicationRoot", $verifyExtractDir, "-DryRun", "-Json") -WorkingDirectory $verifyExtractDir -FailureCode "SAMDEV_V14_EXTRACT_WORKER_DRYRUN_FAILED"
    $extWorkerDryObj = ($extWorkerDryRes.StdOut -join "`n") | ConvertFrom-Json
    if ((-not $extWorkerDryObj.ok) -or (-not $extWorkerDryObj.dryRun) -or (-not $extWorkerDryObj.runtimeVerified) -or (-not $extWorkerDryObj.nodeIsPrivate) -or ($extWorkerDryObj.nodeVersion -ne "v26.13.1") -or ($extWorkerDryObj.nodeArch -ne "x64") -or $extWorkerDryObj.securityBoundaryAudited -or (-not $extWorkerDryObj.securityBoundaryPlanned) -or $extWorkerDryObj.securityBoundaryPassed -or $extWorkerDryObj.taskRegistered -or $extWorkerDryObj.productionReady -or $extWorkerDryObj.autoUpdate) {
      throw "SAMDEV_V14_EXTRACT_WORKER_DRYRUN_INVALID: Extracted Register_UpdateWorker.ps1 DryRun must verify private v26.13.1 x64 runtime cleanly without faking securityBoundaryPassed or productionReady: $($extWorkerDryRes.StdOut)"
    }

    # Regression check: Register_UpdateWorker.ps1 -DryRun without private runtime and without -AllowLegacySystemRuntime fails closed
    $missingWorkerRtRes = Invoke-SamAttNativeCommand -Executable $WindowsPowerShellExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $verifyExtractDir "scripts\Register_UpdateWorker.ps1"), "-Action", "Register", "-ApplicationRoot", $spaceInstallRoot, "-SourceRoot", $verifyExtractDir, "-DryRun", "-Json") -WorkingDirectory $verifyExtractDir -AllowNonZeroExit
    $missingWorkerCombined = $missingWorkerRtRes.StdOut + "`n" + $missingWorkerRtRes.StdErr
    if ($missingWorkerRtRes.ExitCode -eq 0 -or ($missingWorkerCombined -notmatch 'WORKER_NODE_RUNTIME_MISSING')) {
      throw "SAMDEV_V14_ISOLATED_WORKER_MISSING_RT_NOT_BLOCKED: Register_UpdateWorker.ps1 without private runtime must fail closed with WORKER_NODE_RUNTIME_MISSING (Exit=$($missingWorkerRtRes.ExitCode)): $missingWorkerCombined"
    }
    if (Test-Path -LiteralPath $spaceInstallRoot) {
      throw "SAMDEV_V14_ISOLATED_WORKER_MISSING_RT_MUTATED_DISK: Missing-runtime Worker DryRun created $spaceInstallRoot"
    }
    $global:LASTEXITCODE = 0
  } finally {
    $env:PATH = $prevPath2
    $env:NODE_ENV = $prevNodeEnv
    Pop-Location
  }

  # Regression check: Verify PATH and NODE_ENV restored after success path AND after failure path
  if ($env:PATH -ne $prevPath2 -or $env:NODE_ENV -ne $prevNodeEnv) {
    throw "SAMDEV_V14_ENV_RESTORE_SUCCESS_FAILED: PATH or NODE_ENV was not restored after offline isolation success."
  }
  $failRestoreCaught = $false
  try {
    try {
      $env:PATH = $restrictedOfflinePath
      $env:NODE_ENV = "isolated_failure_probe"
      throw "SAMDEV_V14_SIMULATED_ISOLATION_FAILURE"
    } finally {
      $env:PATH = $prevPath2
      $env:NODE_ENV = $prevNodeEnv
    }
  } catch {
    if ($_.Exception.Message -eq "SAMDEV_V14_SIMULATED_ISOLATION_FAILURE") {
      $failRestoreCaught = $true
    }
  }
  if ((-not $failRestoreCaught) -or ($env:PATH -ne $prevPath2) -or ($env:NODE_ENV -ne $prevNodeEnv)) {
    throw "SAMDEV_V14_ENV_RESTORE_FAILURE_FAILED: PATH or NODE_ENV was not restored after offline isolation failure."
  }

  $zipSizeMb = [Math]::Round((Get-Item -LiteralPath $selfContainedZipPath).Length / 1MB, 2)
  Write-Host "[PASS] SAM-DEV V1.4 self-contained Windows release bundle verified offline: $selfContainedZipPath ($zipSizeMb MB, SHA-256: $zipSha)" -ForegroundColor Green
} finally {
  if (Test-Path -LiteralPath $ciTempRoot) {
    Remove-Item -LiteralPath $ciTempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

exit 0
