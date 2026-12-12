[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
  [Parameter(Mandatory = $true)][string]$RunnerTempDir,
  [Parameter(Mandatory = $false)][string]$CommitSha = ""
)

$ErrorActionPreference = "Stop"

# SAM-DEV V1.4 CI Package Builder & Dry-Run Lifecycle Verification
$resolvedWorkspace = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

$bootstrapScriptPath = [System.IO.Path]::GetFullPath((Join-Path $resolvedWorkspace "scripts\BootstrapRuntime.ps1"))
$workspacePrefix = $resolvedWorkspace + [System.IO.Path]::DirectorySeparatorChar
if (-not $bootstrapScriptPath.StartsWith($workspacePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "SAMDEV_V14_BOOTSTRAP_ESCAPE: BootstrapRuntime.ps1 path '$bootstrapScriptPath' escaped workspace '$resolvedWorkspace'."
}
if (-not (Test-Path -LiteralPath $bootstrapScriptPath -PathType Leaf)) {
  throw "SAMDEV_V14_BOOTSTRAP_MISSING: Missing trusted helper at '$bootstrapScriptPath'."
}
. $bootstrapScriptPath
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Build_SamDev_V14_Package_CI.ps1" -FunctionNames @(
  "Copy-SamAttApprovedConfigTemplates",
  "Assert-SamAttApprovedConfigTemplatesComplete",
  "Assert-SamAttScannerTimeCliIntegrity"
))

Write-Host "=== SAM-DEV V1.4 Unified Architecture Package & Dry-Run Verification ===" -ForegroundColor Cyan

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
  "scripts\RootResolver.ps1",
  "scripts\UpdateWorker.ps1"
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

# 3. Run Dry-Run Lifecycle & Path-With-Spaces Verification in Isolated Temp Root
$ciTempRoot = Join-Path $RunnerTempDir ("samdev_v14_ci_" + [Guid]::NewGuid().ToString("N"))
$spaceInstallRoot = Join-Path $ciTempRoot "Hospital Apps\Sam Att V2"
try {
  New-Item -ItemType Directory -Path $ciTempRoot -Force | Out-Null

  # Fresh Install Dry-Run on path with spaces (must not mutate filesystem)
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Install.ps1") `
    -InstallMode Fresh `
    -ApplicationRoot $spaceInstallRoot `
    -ConfirmDatabaseTarget `
    -NonInteractive `
    -DryRun
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_INSTALL_DRYRUN_FAILED: scripts\Install.ps1 -DryRun failed with exit code $LASTEXITCODE"
  }
  if (Test-Path -LiteralPath $spaceInstallRoot) {
    throw "SAMDEV_V14_DRYRUN_MUTATED_DISK: scripts\Install.ps1 -DryRun created $spaceInstallRoot"
  }
  $global:LASTEXITCODE = 0

  # Discovery & Migration Dry-Run
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Migrate.ps1") `
    -Mode DiscoverLegacy -Json | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_MIGRATE_DISCOVER_FAILED: scripts\Migrate.ps1 -Mode DiscoverLegacy exited with $LASTEXITCODE"
  }
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Migrate.ps1") `
    -Mode LegacyToUnified -TargetRoot $spaceInstallRoot -DryRun -Json | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_MIGRATE_DRYRUN_FAILED: scripts\Migrate.ps1 -DryRun exited with $LASTEXITCODE"
  }
  $global:LASTEXITCODE = 0

  # Backup Dry-Run & Configure RenderServiceXml Dry-Run
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $resolvedWorkspace "scripts\Backup.ps1") `
    -ApplicationRoot $spaceInstallRoot -BackupType Full -DryRun | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "SAMDEV_V14_BACKUP_DRYRUN_FAILED: scripts\Backup.ps1 -DryRun exited with $LASTEXITCODE"
  }
  $global:LASTEXITCODE = 0

  # 4. Assemble Pre-Built SAM-DEV V1.4 Unified Release Package
  $stageDir = Join-Path $ciTempRoot "stage_v14_pkg"
  New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

  $copyItems = @(
    "package.json",
    "package-lock.json",
    "tsconfig.json",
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

  # Stage the 9 canonical lifecycle scripts to <ApplicationRoot> and WinSW template to Service\ServiceConfiguration\
  foreach ($entryName in @("Install.ps1", "Configure.ps1", "Manage.ps1", "Update.ps1", "HealthCheck.ps1", "Uninstall.ps1", "Backup.ps1", "Restore.ps1", "Migrate.ps1")) {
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
    "scripts\RootResolver.ps1",
    "scripts\BootstrapRuntime.ps1",
    "scripts\LifecycleLock.ps1",
    "scripts\ReleaseIdentity.ps1",
    "scripts\migration\Update_Sam_Att.ps1",
    "scripts\migration\Deploy_Sam_Att.ps1",
    "scripts\migration\Rollback_Sam_Att.ps1",
    "scripts\migration\Backup_Sam_Att.ps1"
  )) {
    $reqPkgFile = Join-Path $stageDir $reqPkgRel
    if (-not (Test-Path -LiteralPath $reqPkgFile -PathType Leaf)) {
      throw "SAMDEV_V14_PACKAGE_MISSING_FILE: Required file '$reqPkgRel' missing in staged package."
    }
  }
  Push-Location $RunnerTempDir
  try {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $stageDir "Install.ps1") -InstallMode Fresh -ApplicationRoot $spaceInstallRoot -ConfirmDatabaseTarget -NonInteractive -DryRun | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "SAMDEV_V14_PKG_ROOT_INSTALL_DRYRUN_FAILED: Exit=$LASTEXITCODE" }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $stageDir "Update.ps1") -SamAttRoot $spaceInstallRoot -BackupRootDir $ciTempRoot -DeploymentsDir $ciTempRoot -DryRun | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "SAMDEV_V14_PKG_ROOT_UPDATE_DRYRUN_FAILED: Exit=$LASTEXITCODE" }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $stageDir "scripts\migration\Update_Sam_Att.ps1") -SamAttRoot $spaceInstallRoot -BackupRootDir $ciTempRoot -DeploymentsDir $ciTempRoot -ApprovedReleasesPath (Join-Path $stageDir "approved-releases.json") -DryRun | Out-Null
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

  # Generate release-manifest.json and file-integrity-manifest.json
  $resolvedCommit = if ($CommitSha -match '^[0-9a-fA-F]{40}$') { $CommitSha.ToLowerInvariant() } else { "0000000000000000000000000000000000000000" }
  $pkgObj = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "package.json"), $utf8NoBom) | ConvertFrom-Json
  $relManifest = [ordered]@{
    schemaVersion = 1
    architectureStandard = "SAM-DEV V1.4"
    applicationId = "sam-att-v2-standalone"
    applicationName = "Sam_Att V2 Standalone"
    serviceName = "SamAttV2Standalone"
    version = [string]$pkgObj.version
    commitSha = $resolvedCommit
    prebuilt = $true
    generatedAt = [DateTime]::UtcNow.ToString("o")
  }
  [System.IO.File]::WriteAllText((Join-Path $stageDir "release-manifest.json"), (($relManifest | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)

  $fileHashMap = [ordered]@{}
  $allStageFiles = @(Get-ChildItem -LiteralPath $stageDir -Recurse -File | Sort-Object FullName)
  foreach ($sf in $allStageFiles) {
    if ($sf.Name -eq "file-integrity-manifest.json") { continue }
    $relP = $sf.FullName.Substring($stageDir.Length).TrimStart('\', '/').Replace('\', '/')
    $fileHashMap[$relP] = (Get-FileHash -LiteralPath $sf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stageDir -ForbidExtraConfigFiles -FailureCode "SAMDEV_V14_CONFIG_TEMPLATE_MISSING"
  foreach ($reqManifestTpl in @("Config/application.config.example.json", "Config/winsw-sam-att.template.xml")) {
    if (-not $fileHashMap.Contains($reqManifestTpl)) {
      throw "SAMDEV_V14_INTEGRITY_MANIFEST_MISSING_TEMPLATE: '$reqManifestTpl' missing from file-integrity-manifest.json."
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
  $zipOutPath = Join-Path $bundleOutDir "sam-att-v2-standalone-samdev-v1.4-prebuilt.zip"
  if (Test-Path -LiteralPath $zipOutPath) { Remove-Item -LiteralPath $zipOutPath -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $zipOutPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  $zipSha = (Get-FileHash -LiteralPath $zipOutPath -Algorithm SHA256).Hash.ToLowerInvariant()
  [System.IO.File]::WriteAllText(($zipOutPath + ".sha256"), ("$zipSha  sam-att-v2-standalone-samdev-v1.4-prebuilt.zip`n"), $utf8NoBom)

  # Clean-extract assembled prebuilt ZIP and verify SHA-256 integrity, Config templates, Scanner artifacts, and approved policy
  $verifyExtractDir = Join-Path $ciTempRoot "verify_v14_pkg_extract"
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipOutPath, $verifyExtractDir)
  Assert-SamAttApprovedConfigTemplatesComplete -RootDir $verifyExtractDir -ForbidExtraConfigFiles -FailureCode "SAMDEV_V14_EXTRACT_CONFIG_TEMPLATE_MISSING"
  Assert-SamAttScannerTimeCliIntegrity -RootDir $verifyExtractDir -FailureCode "SAMDEV_V14_EXTRACT_SCANNER_INTEGRITY_FAILED" -ReleaseCapability "SCANNER_TIME_CAPABLE"
  $extIntegrity = [System.IO.File]::ReadAllText((Join-Path $verifyExtractDir "file-integrity-manifest.json"), $utf8NoBom) | ConvertFrom-Json
  foreach ($checkRel in @("Config/application.config.example.json", "Config/winsw-sam-att.template.xml", "release-manifest.json", "approved-releases.json")) {
    $expectedHash = [string]$extIntegrity.files.$checkRel
    $actualHash = (Get-FileHash -LiteralPath (Join-Path $verifyExtractDir ($checkRel.Replace('/', '\'))) -Algorithm SHA256).Hash.ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($expectedHash) -or $actualHash -ne $expectedHash) {
      throw "SAMDEV_V14_EXTRACT_HASH_MISMATCH: '$checkRel' hash mismatch in extracted prebuilt ZIP (expected=$expectedHash, actual=$actualHash)."
    }
  }

  Write-Host "[PASS] SAM-DEV V1.4 prebuilt release bundle created and clean-extract verified: $zipOutPath (SHA-256: $zipSha)" -ForegroundColor Green
} finally {
  if (Test-Path -LiteralPath $ciTempRoot) {
    Remove-Item -LiteralPath $ciTempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

exit 0
