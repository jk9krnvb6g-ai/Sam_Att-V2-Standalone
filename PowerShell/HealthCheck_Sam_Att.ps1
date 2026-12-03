<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: HealthCheck_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Declares the exact parameter contract of canonical root HealthCheck_Sam_Att.ps1 and forwards
    @PSBoundParameters by name so direct PowerShell 5.1 invocations bind named parameters
    and switches deterministically.
#>
[CmdletBinding()]
param(
    [string]$HostName = "10.2.0.23",
    [int]$Port = 4101,
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$AppDir = "D:\WebApps\Sam_Att\App",
    [string]$ExpectedVersion = "",
    [string]$ExpectedCommit = "",
    [string]$TrustInternalCaCertPath = "",
    [int]$TimeoutSec = 10,
    [switch]$DiagnosticMode,
    [switch]$SkipServiceCheck,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "HealthCheck_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
