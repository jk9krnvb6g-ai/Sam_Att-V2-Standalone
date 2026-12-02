<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Update_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Delegates directly to the canonical root Update_Sam_Att.ps1 (which enforces exact approved
    Git Commit SHA, rejects floating main/latest refs, checks working tree, displays Current
    vs Target Commit, and invokes Update.ps1 / Deploy_Sam_Att.ps1) without duplicating logic.
#>
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Update_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @args
exit $LASTEXITCODE
