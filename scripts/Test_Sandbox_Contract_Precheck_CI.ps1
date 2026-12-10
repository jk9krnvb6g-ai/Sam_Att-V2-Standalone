<#
.SYNOPSIS
    Early Windows PowerShell 5.1 Sandbox Ephemeral JWT & Nested Environment Contract Precheck (CI #108 / WIN108).
.DESCRIPTION
    Executes focused fail-fast verification of scripts/BootstrapRuntime.ps1 test sandbox helpers
    (New-SamAttIsolatedTestSandbox, Close-SamAttIsolatedTestSandbox, Resolve-SamAttDistinctEnvVarNames,
    Save-SamAttProcessEnvSnapshot, Restore-SamAttProcessEnvSnapshot) in Windows PowerShell 5.1
    immediately after Node.js v26.13.1 runtime verification and BEFORE npm ci / build / full upgrade harness.
    Does NOT replace or skip the full Windows Production Upgrade Pipeline Regression Harness.
    Strictly 7-bit ASCII, zero UTF-8 BOM, zero secret value printing.
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$WorkspaceRoot,

    [Parameter(Mandatory = $true)]
    [string]$NodeExecutablePath
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Assert-Precheck {
    param(
        [Parameter(Mandatory = $true)][bool]$Condition,
        [Parameter(Mandatory = $true)][string]$Message
    )
    if (-not $Condition) {
        throw "WIN108_SANDBOX_PRECHECK_FAILED: $Message"
    }
}

function Read-PrecheckDotEnvValue {
    param(
        [Parameter(Mandatory = $true)][string]$EnvFilePath,
        [Parameter(Mandatory = $true)][string]$KeyName
    )
    if (-not (Test-Path -LiteralPath $EnvFilePath -PathType Leaf)) {
        return $null
    }
    $lines = [System.IO.File]::ReadAllLines($EnvFilePath, [System.Text.Encoding]::UTF8)
    $prefix = "$KeyName="
    foreach ($line in $lines) {
        if ($null -eq $line) { continue }
        $trimmed = $line.Trim()
        if ($trimmed.Length -eq 0 -or $trimmed.StartsWith("#")) { continue }
        if ($trimmed.StartsWith($prefix, [System.StringComparison]::Ordinal)) {
            $rawVal = $trimmed.Substring($prefix.Length).Trim()
            if ($rawVal.Length -ge 2 -and (
                ($rawVal.StartsWith('"') -and $rawVal.EndsWith('"')) -or
                ($rawVal.StartsWith("'") -and $rawVal.EndsWith("'"))
            )) {
                return $rawVal.Substring(1, $rawVal.Length - 2)
            }
            return $rawVal
        }
    }
    return $null
}

function Format-PrecheckSafeEnvDiagnostic {
    param(
        [Parameter(Mandatory = $true)][string]$CaseId,
        [Parameter(Mandatory = $true)][string]$VarName,
        [Parameter(Mandatory = $true)][string]$ExpectedState,
        [Parameter(Mandatory = $true)][string]$ActualState,
        [Parameter(Mandatory = $true)][bool]$Matched
    )
    return ("Case={0} Var={1} Expected={2} Actual={3} Match={4}" -f $CaseId, $VarName, $ExpectedState, $ActualState, $Matched)
}

function Assert-PrecheckVarAbsent {
    param(
        [Parameter(Mandatory = $true)][string]$CaseId,
        [Parameter(Mandatory = $true)][string]$VarName
    )
    $val = [System.Environment]::GetEnvironmentVariable($VarName, "Process")
    $ok = ($null -eq $val)
    $actualState = if ($ok) { "ABSENT" } else { "PRESENT" }
    $diag = Format-PrecheckSafeEnvDiagnostic -CaseId $CaseId -VarName $VarName -ExpectedState "ABSENT" -ActualState $actualState -Matched $ok
    Assert-Precheck $ok "Sandbox var scrubbing check failed ($diag)"
}

function Assert-PrecheckVarExact {
    param(
        [Parameter(Mandatory = $true)][string]$CaseId,
        [Parameter(Mandatory = $true)][string]$VarName,
        [Parameter(Mandatory = $true)][string]$ExpectedValue,
        [Parameter(Mandatory = $true)][string]$ExpectedState,
        [Parameter(Mandatory = $true)][string]$MatchedState
    )
    $val = [System.Environment]::GetEnvironmentVariable($VarName, "Process")
    $ok = ($null -ne $val -and ($val -ceq $ExpectedValue))
    $actualState = if ($null -eq $val) { "ABSENT" } elseif ($ok) { $MatchedState } else { "PRESENT" }
    $diag = Format-PrecheckSafeEnvDiagnostic -CaseId $CaseId -VarName $VarName -ExpectedState $ExpectedState -ActualState $actualState -Matched $ok
    Assert-Precheck $ok "Sandbox var exact state check failed ($diag)"
}

function Assert-PrecheckEphemeralJwt {
    param(
        [Parameter(Mandatory = $true)][string]$CaseId,
        [Parameter(Mandatory = $true)][string]$SandboxEnvPath,
        [Parameter(Mandatory = $true)][string[]]$ForbiddenValues
    )
    $procJwt = [System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")
    $isPresent = (-not [string]::IsNullOrEmpty($procJwt))
    $presentState = if ($isPresent) { "PRESENT" } else { "ABSENT" }
    $diagPresent = Format-PrecheckSafeEnvDiagnostic -CaseId $CaseId -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $presentState -Matched $isPresent
    Assert-Precheck $isPresent "Ephemeral JWT must be present ($diagPresent)"

    $isHex64 = ($procJwt -cmatch '^[a-f0-9]{64}$')
    $fmtState = if ($isHex64) { "ISOLATED" } else { "PRESENT" }
    $diagFmt = Format-PrecheckSafeEnvDiagnostic -CaseId "${CaseId}-format" -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $fmtState -Matched $isHex64
    Assert-Precheck $isHex64 "Ephemeral JWT must match 32-byte lowercase hex format ($diagFmt)"

    $idx = 0
    foreach ($forbidden in $ForbiddenValues) {
        $idx++
        if ([string]::IsNullOrEmpty($forbidden)) { continue }
        $differs = ($procJwt -cne $forbidden)
        $diffState = if ($differs) { "ISOLATED" } else { "PRESENT" }
        $diagDiff = Format-PrecheckSafeEnvDiagnostic -CaseId ("{0}-diff-{1}" -f $CaseId, $idx) -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $diffState -Matched $differs
        Assert-Precheck $differs "Ephemeral JWT must differ from forbidden/parent JWT ($diagDiff)"
    }

    $envJwt = Read-PrecheckDotEnvValue -EnvFilePath $SandboxEnvPath -KeyName "JWT_SECRET"
    $matchesEnv = ($null -ne $envJwt -and ($procJwt -ceq $envJwt))
    $envState = if ($matchesEnv) { "ISOLATED" } else { "PRESENT" }
    $diagEnv = Format-PrecheckSafeEnvDiagnostic -CaseId "${CaseId}-envfile" -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $envState -Matched $matchesEnv
    Assert-Precheck $matchesEnv "Process JWT_SECRET must match sandbox .env JWT_SECRET ($diagEnv)"

    return $procJwt
}

$precheckAllPassed = $false
$bootstrapPath = Join-Path $WorkspaceRoot "scripts\BootstrapRuntime.ps1"
Assert-Precheck (Test-Path -LiteralPath $bootstrapPath -PathType Leaf) "Missing scripts\BootstrapRuntime.ps1"
Assert-Precheck (Test-Path -LiteralPath $NodeExecutablePath -PathType Leaf) "Missing NodeExecutablePath: $NodeExecutablePath"

. $bootstrapPath

$nodeTmpRoot = Get-SamAttNodeTempRoot -NodeExe $NodeExecutablePath
$tmpPrefix = $nodeTmpRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
$sentinelFile = Join-Path $nodeTmpRoot ("sam_att_win108_precheck_sentinel_{0}.txt" -f ([Guid]::NewGuid().ToString("N").Substring(0, 8)))
[System.IO.File]::WriteAllText($sentinelFile, "WIN108_PRECHECK_SENTINEL", [System.Text.UTF8Encoding]::new($false))

$managedEnvNames = @(Get-SamAttTestSandboxEnvVarNames)
$allSnapshotNames = @($managedEnvNames + @("SAM_ATT_UNRELATED_PRECHECK_MARKER", "SAM_ATT_CASE_PRECHECK", "SAM_ATT_ABSENT_PRECHECK_VAR"))
$outerRunnerSnap = Save-SamAttProcessEnvSnapshot -Names $allSnapshotNames

try {
    Write-Host "=== [WIN108-PRECHECK] START: Windows PowerShell 5.1 Sandbox Ephemeral JWT & Nested Env Contract ===" -ForegroundColor Cyan

    # WIN108-10: Case-insensitive env var deduplication & casing preservation
    Write-Host "[WIN108-PRECHECK] START WIN108-10: Windows case-insensitive env deduplication and casing preservation" -ForegroundColor Cyan
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_ABSENT_PRECHECK_VAR", $null, "Process")
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_PRECHECK", $null, "Process")
    $caseVal = '  Precheck#Special$Val & Tab' + "`t" + 'End  '
    [System.Environment]::SetEnvironmentVariable("Sam_Att_Case_Precheck", $caseVal, "Process")
    $deduped = Resolve-SamAttDistinctEnvVarNames -Names @("npm_config_omit", "NPM_CONFIG_OMIT", "Sam_Att_Case_Precheck", "SAM_ATT_CASE_PRECHECK")
    Assert-Precheck ($deduped.Count -eq 2) "Resolve-SamAttDistinctEnvVarNames expected 2 distinct entries, got $($deduped.Count)"
    $caseSnap = Save-SamAttProcessEnvSnapshot -Names @("Sam_Att_Case_Precheck", "SAM_ATT_CASE_PRECHECK", "SAM_ATT_ABSENT_PRECHECK_VAR")
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_PRECHECK", $null, "Process")
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_ABSENT_PRECHECK_VAR", "TEMP_MUTATED", "Process")
    Restore-SamAttProcessEnvSnapshot -Snapshot $caseSnap
    Assert-PrecheckVarExact -CaseId "WIN108-10" -VarName "Sam_Att_Case_Precheck" -ExpectedValue $caseVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-PrecheckVarAbsent -CaseId "WIN108-10" -VarName "SAM_ATT_ABSENT_PRECHECK_VAR"
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_PRECHECK", $null, "Process")
    Write-Host "[WIN108-PRECHECK] PASS WIN108-10" -ForegroundColor Green

    # Prepare polluted production shell state
    [System.Environment]::SetEnvironmentVariable("GITHUB_TOKEN", $null, "Process")
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_APPROVED_RELEASES_FILE", $null, "Process")
    [System.Environment]::SetEnvironmentVariable("npm_config_omit", $null, "Process")
    $unrelatedVal = '  Keep#Precheck$Unrelated"Value"\End  '
    [System.Environment]::SetEnvironmentVariable("SAM_ATT_UNRELATED_PRECHECK_MARKER", $unrelatedVal, "Process")

    $prodJwt = "win108_precheck_prod_jwt_must_never_leak_or_print_32b"
    $prodAncestry = "win108_precheck_prod_ancestry_must_never_print_32b"
    $prodDbPass = '  Win108#Prod$DbPass!NeverPrint  '
    $prodHosPass = '  Win108#Hos$Pass!NeverPrint  '

    $polluted = [ordered]@{
        NODE_ENV                      = "production"
        SAM_ATT_DB_ENGINE             = "mysql"
        SAM_ATT_DATA_MODE             = "REAL"
        SAM_ATT_DB_HOST               = "10.1.0.201"
        SAM_ATT_DB_PORT               = "3306"
        SAM_ATT_DB_NAME               = "samchuk_attendance_v2"
        SAM_ATT_DB_USER               = "  prod_user_ws  "
        SAM_ATT_DB_PASSWORD           = $prodDbPass
        SAM_ATT_ENV_PATH              = "C:\Sam_Att\Config\.env"
        SAM_ATT_SQLITE_PATH           = "C:\Sam_Att\forbidden.sqlite"
        HOSOFFICE_DB_HOST             = "10.1.0.201"
        HOSOFFICE_DB_PASSWORD         = $prodHosPass
        JWT_SECRET                    = $prodJwt
        SAM_ATT_ANCESTRY_PROOF_SECRET = $prodAncestry
        SAM_ATT_ROOT                  = "C:\Sam_Att"
        npm_config_omit               = "dev"
    }
    foreach ($k in $polluted.Keys) {
        [System.Environment]::SetEnvironmentVariable($k, [string]$polluted[$k], "Process")
    }

    # WIN108-01..WIN108-06 & WIN108-09: Outer + Nested sandbox lifecycle
    Write-Host "[WIN108-PRECHECK] START WIN108-01..06: Outer & nested ephemeral JWT, scrubbing, and restoration" -ForegroundColor Cyan
    $outerSb = New-SamAttIsolatedTestSandbox -NodeExe $NodeExecutablePath -Prefix "sam_att_win108_outer"
    try {
        Assert-Precheck ($outerSb.SandboxDir.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "Outer SandboxDir must reside inside os.tmpdir()"
        Assert-PrecheckVarExact -CaseId "WIN108-01" -VarName "NODE_ENV" -ExpectedValue "test" -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
        Assert-PrecheckVarExact -CaseId "WIN108-01" -VarName "SAM_ATT_DB_ENGINE" -ExpectedValue "sqlite_sandbox" -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
        Assert-PrecheckVarExact -CaseId "WIN108-01" -VarName "SAM_ATT_DB_HOST" -ExpectedValue "127.0.0.1" -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
        Assert-PrecheckVarExact -CaseId "WIN108-01" -VarName "SAM_ATT_ENV_PATH" -ExpectedValue $outerSb.SandboxEnv -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
        Assert-PrecheckVarExact -CaseId "WIN108-01" -VarName "SAM_ATT_SQLITE_PATH" -ExpectedValue $outerSb.SandboxSqlite -ExpectedState "ISOLATED" -MatchedState "ISOLATED"

        # WIN108-01 & WIN108-02
        $outerJwt = Assert-PrecheckEphemeralJwt -CaseId "WIN108-01-02" -SandboxEnvPath $outerSb.SandboxEnv -ForbiddenValues @($prodJwt)

        # WIN108-03
        foreach ($scrubKey in @(
            "SAM_ATT_DB_PORT",
            "SAM_ATT_DB_NAME",
            "SAM_ATT_DB_USER",
            "SAM_ATT_DB_PASSWORD",
            "HOSOFFICE_DB_HOST",
            "HOSOFFICE_DB_PASSWORD",
            "SAM_ATT_ROOT",
            "SAM_ATT_ANCESTRY_PROOF_SECRET",
            "npm_config_omit",
            "NPM_CONFIG_OMIT"
        )) {
            Assert-PrecheckVarAbsent -CaseId "WIN108-03" -VarName $scrubKey
        }
        Assert-PrecheckVarExact -CaseId "WIN108-09" -VarName "SAM_ATT_UNRELATED_PRECHECK_MARKER" -ExpectedValue $unrelatedVal -ExpectedState "PRESENT" -MatchedState "PRESENT"

        # Mutate absent var inside outer sandbox
        [System.Environment]::SetEnvironmentVariable("GITHUB_TOKEN", "TEMP_PRECHECK_TOKEN", "Process")

        # WIN108-04 & WIN108-05: Nested sandbox
        $nestedSb = New-SamAttIsolatedTestSandbox -NodeExe $NodeExecutablePath -Prefix "sam_att_win108_nested"
        $nestedJwt = $null
        try {
            Assert-PrecheckVarExact -CaseId "WIN108-04" -VarName "SAM_ATT_ENV_PATH" -ExpectedValue $nestedSb.SandboxEnv -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
            Assert-PrecheckVarExact -CaseId "WIN108-04" -VarName "SAM_ATT_SQLITE_PATH" -ExpectedValue $nestedSb.SandboxSqlite -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
            Assert-PrecheckVarAbsent -CaseId "WIN108-04" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
            $nestedJwt = Assert-PrecheckEphemeralJwt -CaseId "WIN108-04" -SandboxEnvPath $nestedSb.SandboxEnv -ForbiddenValues @($outerJwt, $prodJwt)
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", "NESTED_PRECHECK_SECRET_1234", "Process")
            [System.Environment]::SetEnvironmentVariable("JWT_SECRET", "NESTED_PRECHECK_JWT_1234", "Process")
        } finally {
            Close-SamAttIsolatedTestSandbox -Sandbox $nestedSb
        }
        Assert-Precheck (-not (Test-Path -LiteralPath $nestedSb.SandboxDir)) "WIN108-05: Nested sandbox directory must be removed"
        Assert-PrecheckVarExact -CaseId "WIN108-05" -VarName "SAM_ATT_ENV_PATH" -ExpectedValue $outerSb.SandboxEnv -ExpectedState "RESTORED" -MatchedState "RESTORED"
        Assert-PrecheckVarExact -CaseId "WIN108-05" -VarName "SAM_ATT_SQLITE_PATH" -ExpectedValue $outerSb.SandboxSqlite -ExpectedState "RESTORED" -MatchedState "RESTORED"
        Assert-PrecheckVarAbsent -CaseId "WIN108-05" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
        Assert-PrecheckVarExact -CaseId "WIN108-05" -VarName "JWT_SECRET" -ExpectedValue $outerJwt -ExpectedState "RESTORED" -MatchedState "RESTORED"
        Assert-Precheck (([System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")) -cne $nestedJwt) "WIN108-05: Inner JWT must not remain active"
        Assert-Precheck (([System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")) -cne $prodJwt) "WIN108-05: Original prod JWT must not leak into outer sandbox"
    } finally {
        Close-SamAttIsolatedTestSandbox -Sandbox $outerSb
        Close-SamAttIsolatedTestSandbox -Sandbox $outerSb
    }
    Assert-Precheck (-not (Test-Path -LiteralPath $outerSb.SandboxDir)) "WIN108-06: Outer sandbox directory must be removed"
    Assert-Precheck (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "WIN108-09: Unrelated sentinel file must be preserved"
    Assert-PrecheckVarAbsent -CaseId "WIN108-07" -VarName "GITHUB_TOKEN"
    Assert-PrecheckVarAbsent -CaseId "WIN108-07" -VarName "SAM_ATT_APPROVED_RELEASES_FILE"
    Assert-PrecheckVarExact -CaseId "WIN108-09" -VarName "SAM_ATT_UNRELATED_PRECHECK_MARKER" -ExpectedValue $unrelatedVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
    foreach ($k in $polluted.Keys) {
        Assert-PrecheckVarExact -CaseId "WIN108-06" -VarName $k -ExpectedValue ([string]$polluted[$k]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
    }
    Write-Host "[WIN108-PRECHECK] PASS WIN108-01..06" -ForegroundColor Green

    # WIN108-07: Originally absent signing variables remain ABSENT after outer sandbox close
    Write-Host "[WIN108-PRECHECK] START WIN108-07: Originally absent signing vars remain ABSENT on close" -ForegroundColor Cyan
    $absentSnap = Save-SamAttProcessEnvSnapshot -Names @("JWT_SECRET", "SAM_ATT_ANCESTRY_PROOF_SECRET")
    try {
        [System.Environment]::SetEnvironmentVariable("JWT_SECRET", $null, "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", $null, "Process")
        $absSb = New-SamAttIsolatedTestSandbox -NodeExe $NodeExecutablePath -Prefix "sam_att_win108_absent"
        try {
            [void](Assert-PrecheckEphemeralJwt -CaseId "WIN108-07" -SandboxEnvPath $absSb.SandboxEnv -ForbiddenValues @($prodJwt))
            Assert-PrecheckVarAbsent -CaseId "WIN108-07" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
        } finally {
            Close-SamAttIsolatedTestSandbox -Sandbox $absSb
        }
        Assert-Precheck (-not (Test-Path -LiteralPath $absSb.SandboxDir)) "WIN108-07: Absent-signing sandbox directory must be removed"
        Assert-PrecheckVarAbsent -CaseId "WIN108-07" -VarName "JWT_SECRET"
        Assert-PrecheckVarAbsent -CaseId "WIN108-07" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $absentSnap
    }
    Assert-PrecheckVarExact -CaseId "WIN108-07" -VarName "JWT_SECRET" -ExpectedValue $prodJwt -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-PrecheckVarExact -CaseId "WIN108-07" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET" -ExpectedValue $prodAncestry -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Write-Host "[WIN108-PRECHECK] PASS WIN108-07" -ForegroundColor Green

    # WIN108-08 & WIN108-10: Exception path + partial init failure + uppercase NPM_CONFIG_OMIT casing
    Write-Host "[WIN108-PRECHECK] START WIN108-08: Exception path and partial init failure rollback" -ForegroundColor Cyan
    [System.Environment]::SetEnvironmentVariable("npm_config_omit", $null, "Process")
    [System.Environment]::SetEnvironmentVariable("NPM_CONFIG_OMIT", "dev", "Process")
    $errSb = $null
    $errCaught = $false
    try {
        $errSb = New-SamAttIsolatedTestSandbox -NodeExe $NodeExecutablePath -Prefix "sam_att_win108_err"
        try {
            Assert-PrecheckVarAbsent -CaseId "WIN108-08" -VarName "NPM_CONFIG_OMIT"
            Assert-PrecheckVarAbsent -CaseId "WIN108-08" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
            [void](Assert-PrecheckEphemeralJwt -CaseId "WIN108-08" -SandboxEnvPath $errSb.SandboxEnv -ForbiddenValues @($prodJwt))
            throw "WIN108_SIMULATED_EXEC_FAILURE"
        } finally {
            Close-SamAttIsolatedTestSandbox -Sandbox $errSb
        }
    } catch {
        if ($_.Exception.Message -match "WIN108_SIMULATED_EXEC_FAILURE") { $errCaught = $true }
    }
    Assert-Precheck $errCaught "WIN108-08: Simulated exception must propagate"
    Assert-Precheck (-not (Test-Path -LiteralPath $errSb.SandboxDir)) "WIN108-08: Exception path must remove sandbox directory"
    Assert-PrecheckVarExact -CaseId "WIN108-08" -VarName "NPM_CONFIG_OMIT" -ExpectedValue "dev" -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-PrecheckVarExact -CaseId "WIN108-08" -VarName "JWT_SECRET" -ExpectedValue $prodJwt -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-PrecheckVarExact -CaseId "WIN108-08" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET" -ExpectedValue $prodAncestry -ExpectedState "RESTORED" -MatchedState "RESTORED"
    $keysAfterErr = @(([System.Environment]::GetEnvironmentVariables("Process")).Keys | ForEach-Object { [string]$_ })
    Assert-Precheck ($keysAfterErr -ccontains "NPM_CONFIG_OMIT") "WIN108-10: Uppercase NPM_CONFIG_OMIT casing must be preserved"

    $partialCaught = $false
    $prePartial = @(Get-ChildItem -LiteralPath $nodeTmpRoot -Filter "sam_att_win108_partial_*" -Directory -ErrorAction SilentlyContinue).Count
    try {
        [void](New-SamAttIsolatedTestSandbox -NodeExe $NodeExecutablePath -Prefix "sam_att_win108_partial" -PreReturnValidationHook {
            throw "WIN108_SIMULATED_PARTIAL_INIT"
        })
    } catch {
        if ($_.Exception.Message -match "WIN108_SIMULATED_PARTIAL_INIT") { $partialCaught = $true }
    }
    Assert-Precheck $partialCaught "WIN108-08: Partial init failure hook must trigger"
    $postPartial = @(Get-ChildItem -LiteralPath $nodeTmpRoot -Filter "sam_att_win108_partial_*" -Directory -ErrorAction SilentlyContinue).Count
    Assert-Precheck ($postPartial -eq $prePartial) "WIN108-08: Partial init rollback must remove sandbox dir"
    Assert-PrecheckVarExact -CaseId "WIN108-08" -VarName "JWT_SECRET" -ExpectedValue $prodJwt -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-PrecheckVarExact -CaseId "WIN108-08" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET" -ExpectedValue $prodAncestry -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-PrecheckVarExact -CaseId "WIN108-09" -VarName "SAM_ATT_UNRELATED_PRECHECK_MARKER" -ExpectedValue $unrelatedVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
    Assert-Precheck (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "WIN108-09: Sentinel file must survive partial init rollback"
    Write-Host "[WIN108-PRECHECK] PASS WIN108-08" -ForegroundColor Green

    # WIN108-11: Self-check that failure diagnostic output NEVER leaks any secret values
    Write-Host "[WIN108-PRECHECK] START WIN108-11: Secret-safe diagnostic self-check" -ForegroundColor Cyan
    $sampleDiag = Format-PrecheckSafeEnvDiagnostic -CaseId "WIN108-11" -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState "PRESENT" -Matched $false
    Assert-Precheck ($sampleDiag.Contains("Case=WIN108-11") -and $sampleDiag.Contains("Var=JWT_SECRET") -and $sampleDiag.Contains("Expected=ISOLATED") -and $sampleDiag.Contains("Actual=PRESENT") -and $sampleDiag.Contains("Match=False")) "WIN108-11: Safe diagnostic format mismatch"
    foreach ($forbiddenLeak in @($prodJwt, $prodAncestry, $prodDbPass, $prodHosPass)) {
        Assert-Precheck (-not $sampleDiag.Contains($forbiddenLeak)) "WIN108-11: Safe diagnostic must never contain raw secret value"
    }
    Write-Host "[WIN108-PRECHECK] PASS WIN108-11" -ForegroundColor Green

    $precheckAllPassed = $true
} finally {
    $cleanupErrors = New-Object System.Collections.Generic.List[string]
    try {
        Restore-SamAttProcessEnvSnapshot -Snapshot $outerRunnerSnap
    } catch {
        [void]$cleanupErrors.Add("ENV_RESTORE_FAILED: " + $_.Exception.Message)
    }
    try {
        if (Test-Path -LiteralPath $sentinelFile) {
            Remove-Item -LiteralPath $sentinelFile -Force -ErrorAction Stop
        }
    } catch {
        [void]$cleanupErrors.Add("SENTINEL_REMOVE_FAILED: " + $_.Exception.Message)
    }
    if ($cleanupErrors.Count -gt 0) {
        $joined = $cleanupErrors -join "; "
        if ($precheckAllPassed) {
            throw "WIN108_PRECHECK_CLEANUP_FAILED: $joined"
        } else {
            Write-Warning "WIN108_PRECHECK_CLEANUP_WARN: $joined"
        }
    }
}

if (-not $precheckAllPassed) {
    throw "WIN108_PRECHECK_INCOMPLETE: Sandbox contract precheck did not reach verified completion."
}
if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ($null -ne $global:LASTEXITCODE) -and ([int]$global:LASTEXITCODE -ne 0)) {
    throw "WIN108_PRECHECK_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE)."
}
Write-Host "[PASS] WIN108 Early Windows PowerShell 5.1 Sandbox Ephemeral JWT & Nested Env Contract Precheck (WIN108-01..WIN108-11) Succeeded." -ForegroundColor Green
exit 0
