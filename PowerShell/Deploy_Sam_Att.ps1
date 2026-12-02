<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Deploy_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Delegates directly to the canonical root Deploy_Sam_Att.ps1 (Privileged Activation Engine
    with zero npm execution, pre-deploy backup, service stop of SamAttV2Standalone only,
    strict HealthCheck, and automatic application-only rollback on failure).
#>
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Deploy_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @args
exit $LASTEXITCODE
