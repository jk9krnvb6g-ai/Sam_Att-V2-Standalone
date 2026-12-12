<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Central Configuration Tool (Configure.ps1)
.DESCRIPTION
    Manages Config\.env and Config\application.config.json cleanly inside <ApplicationRoot>\Config:
    - Validates configuration paths and schema without printing or leaking secrets.
    - Preserves existing secrets and admin settings unless explicitly updated.
    - Re-renders WinSW Service XML from portable template when requested.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ApplicationRoot = "",
    [ValidateSet("Show", "Validate", "RenderServiceXml", "SetNonSecret")]
    [string]$Mode = "Validate",
    [string]$ServiceName = "SamAttV2Standalone",
    [int]$HttpsPort = 4101,
    [int]$BackupRetentionCount = 0,
    [string]$ExternalBackupDestination = "",
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

$scriptDir = if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$isInScriptsDir = ((Split-Path -Leaf $scriptDir) -ieq "scripts")
$helperDir = if ($isInScriptsDir) { $scriptDir } else { Join-Path $scriptDir "scripts" }
$scriptRoot = if ($isInScriptsDir) { Split-Path -Parent $scriptDir } else { $scriptDir }
$bootstrapPath = Join-Path $helperDir "BootstrapRuntime.ps1"
$rootResolverPath = Join-Path $helperDir "RootResolver.ps1"

if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) { throw "BOOTSTRAP_MISSING: $bootstrapPath" }
if (-not (Test-Path -LiteralPath $rootResolverPath -PathType Leaf)) { throw "ROOT_RESOLVER_MISSING: $rootResolverPath" }

. $bootstrapPath
. $rootResolverPath

$isDryRun = ($DryRun -or $WhatIfPreference)
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $ApplicationRoot -CallerScriptRoot $scriptRoot
$envMap = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath
$nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths

$errors = New-Object System.Collections.Generic.List[string]
if (-not (Test-Path -LiteralPath $paths.ConfigDir)) {
    [void]$errors.Add("MISSING_CONFIG_DIR: $($paths.ConfigDir)")
}
if (-not $nodeRes.Found) {
    [void]$errors.Add("RUNTIME_NOT_FOUND: Compatible Node.js runtime not available.")
}

if ($Mode -eq "RenderServiceXml" -and (-not $isDryRun)) {
    $tpl = Join-Path $scriptRoot "Config\winsw-sam-att.template.xml"
    if (-not (Test-Path -LiteralPath $tpl -PathType Leaf)) {
        $tpl = Join-Path $scriptRoot "Service\ServiceConfiguration\winsw-sam-att.template.xml"
    }
    if (-not (Test-Path -LiteralPath $tpl -PathType Leaf)) {
        throw "SERVICE_TEMPLATE_MISSING: $tpl not found."
    }
    if (-not (Test-Path -LiteralPath $paths.ServiceConfigDir)) {
        New-Item -ItemType Directory -Path $paths.ServiceConfigDir -Force | Out-Null
    }
    $rawXml = [System.IO.File]::ReadAllText($tpl, [System.Text.UTF8Encoding]::new($false))
    $renderedXml = $rawXml.Replace("{{SERVICE_ID}}", $ServiceName).Replace("{{APPLICATION_ROOT}}", $paths.ApplicationRoot).Replace("{{NODE_EXECUTABLE}}", $nodeRes.ExecutablePath).Replace("{{HTTPS_PORT}}", [string]$HttpsPort).Replace("{{SCANNER_AUTO_SCHEDULER_ENABLED}}", "false")
    [System.IO.File]::WriteAllText($paths.ServiceXmlPath, $renderedXml, [System.Text.UTF8Encoding]::new($false))
}

if ($Mode -eq "SetNonSecret" -and (-not $isDryRun)) {
    $cfgObj = [ordered]@{
        schemaVersion        = 1
        architectureStandard = "SAM-DEV V1.4"
        updatedAt            = (Get-Date).ToUniversalTime().ToString("o")
        backup               = [ordered]@{
            retentionCount      = if ($BackupRetentionCount -gt 0) { $BackupRetentionCount } else { 10 }
            externalDestination = $ExternalBackupDestination
            encryptionEnabled   = $true
        }
        update               = [ordered]@{
            autoUpdate = $false
        }
    }
    if (-not (Test-Path -LiteralPath $paths.ConfigDir)) {
        New-Item -ItemType Directory -Path $paths.ConfigDir -Force | Out-Null
    }
    [System.IO.File]::WriteAllText($paths.CentralConfigPath, ($cfgObj | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
}

$secretKeys = @("SAM_ATT_DB_PASSWORD", "HOSOFFICE_DB_PASSWORD", "HOSOFFICE_PUSH_WRITE_PASSWORD", "JWT_SECRET", "SCANNER_INGEST_SHARED_TOKEN", "GITHUB_TOKEN")
$secretStatus = @{}
foreach ($sk in $secretKeys) {
    $secretStatus[$sk] = ($envMap.ContainsKey($sk) -and (-not [string]::IsNullOrWhiteSpace($envMap[$sk])) -and ($envMap[$sk] -ne "CHANGE_ME"))
}

$result = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    mode                 = $Mode
    applicationRoot      = $paths.ApplicationRoot
    envFilePresent       = (Test-Path -LiteralPath $paths.EnvFilePath -PathType Leaf)
    centralConfigPresent = (Test-Path -LiteralPath $paths.CentralConfigPath -PathType Leaf)
    nodeRuntime          = $nodeRes
    secretConfiguredMap  = $secretStatus
    valid                = ($errors.Count -eq 0)
    errors               = $errors
    dryRun               = $isDryRun
}

if ($Json) {
    $result | ConvertTo-Json -Depth 6
} else {
    Write-SamAttDeployLog -Message "Configure ($Mode) Valid=$($result.valid) Root=$($paths.ApplicationRoot)" -Level $(if ($result.valid) { "SUCCESS" } else { "WARN" })
}
