<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: HealthCheck_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Delegates directly to the canonical root HealthCheck_Sam_Att.ps1 (Strict TLS 1.2/1.3 HTTPS
    verification on 10.2.0.23:4101, Windows Service PID tree ownership check, DB readiness,
    and installed Version/Commit SHA verification).
#>
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "HealthCheck_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @args
exit $LASTEXITCODE
