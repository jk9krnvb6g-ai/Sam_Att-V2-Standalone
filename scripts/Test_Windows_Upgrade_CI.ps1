<#
.SYNOPSIS
    Sam_Att V2 Standalone - Real Windows PowerShell 5.1 Upgrade Pipeline Regression Suite (SAM-DEV V1.2)
.DESCRIPTION
    Executes inside GitHub Actions (windows-latest, PowerShell 5.1, Node.js v26.13.1) using real
    robocopy.exe, real npm ci --include=dev, real cli-stage.ts, and real isolated directories to prove:
    - P0-01: Root-scoped Robocopy preserves nested backend\src\config\env.ts & release.ts in Staging, Deploy, Backup, and Rollback.
    - P0-02: Auto-bootstrap verifier runtime works on clean checkouts without node_modules and existing App without cli-stage.ts.
    - P0-03: Working directory isolation blocks decoy cross-app node_modules\tsx bleed (e.g. Procurement\App).
    - P0-04: NODE_ENV=production + npm_config_omit=dev still installs typescript/tsx/vite/esbuild cleanly.
    - P0-05/P0-06: PS 5.1 native command stderr at exit 0 never throws; non-zero surfaces TS errors and redacts secrets in logs.
    - P0-07: Tampered/missing release archive or missing backend\src\config\env.ts fails closed BEFORE touching Active App.
#>
[CmdletBinding()]
param(
    [string]$WorkspaceRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$NodeExecutablePath = "",
    [string]$ExpectedNodeVersion = ""
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "BootstrapRuntime.ps1")
. (Join-Path $PSScriptRoot "Gate7nFixtureHelper.ps1")

if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) {
    $env:SAM_ATT_EXPECTED_NODE_VERSION = $ExpectedNodeVersion
}
$nodeInfo = Resolve-SamAttNodeRuntime -ExplicitPath $NodeExecutablePath -ExpectedVersion $ExpectedNodeVersion
$env:NODE_EXECUTABLE_PATH = $nodeInfo.NodeExe
if (-not [string]::IsNullOrWhiteSpace($nodeInfo.NodeDir) -and (Test-Path -LiteralPath $nodeInfo.NodeDir)) {
    $env:PATH = "$($nodeInfo.NodeDir);$($env:PATH)"
}
Write-Host "[WIN CI RUNTIME] NodeExe='$($nodeInfo.NodeExe)', NodeVersion='$($nodeInfo.NodeVersion)', npmVersion='$($nodeInfo.NpmVersion)'" -ForegroundColor Cyan

$ciTempRaw = Join-Path $env:TEMP ("sam_att_win_upg_ci_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $ciTempRaw -Force | Out-Null
$ciTemp = Resolve-SamAttCanonicalLongPath -Path $ciTempRaw

function Assert-Condition {
    param(
        [bool]$Condition,
        [string]$Message
    )
    if (-not $Condition) {
        throw "WIN_CI_ASSERTION_FAILED: $Message"
    }
}

function Invoke-WinCiExpectedNegativeAction {
    param(
        [Parameter(Mandatory = $true)][string]$SiteName,
        [Parameter(Mandatory = $true)][scriptblock]$Action,
        [string[]]$RequiredErrorPatterns = @(),
        [string[]]$ForbiddenOutputPatterns = @()
    )
    $preLastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    $returned = $null
    $threw = $false
    $caughtMessage = ""
    try {
        $returned = & $Action
    } catch {
        $threw = $true
        $caughtMessage = [string]$_.Exception.Message
    }
    $postInvokeLastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    $childExit = $postInvokeLastExit
    $extraText = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($caughtMessage)) {
        [void]$extraText.Add($caughtMessage)
    }
    if ($null -ne $returned) {
        $items = @($returned)
        foreach ($item in $items) {
            if ($null -eq $item) { continue }
            if ($item -is [System.Management.Automation.PSObject]) {
                if ($null -ne $item.PSObject.Properties['ExitCode']) {
                    $childExit = [int]$item.ExitCode
                }
                if ($null -ne $item.PSObject.Properties['StdOut']) {
                    [void]$extraText.Add([string]$item.StdOut)
                }
                if ($null -ne $item.PSObject.Properties['StdErr']) {
                    [void]$extraText.Add([string]$item.StdErr)
                }
            } else {
                [void]$extraText.Add([string]$item)
            }
        }
    }
    $combinedOutput = ($extraText -join "`n")

    if (-not $threw -and $childExit -eq 0) {
        throw "WIN_CI_NEGATIVE_UNEXPECTED_SUCCESS: Site '$SiteName' unexpectedly succeeded with ExitCode=0 and no exception."
    }
    foreach ($reqPat in $RequiredErrorPatterns) {
        if ([string]::IsNullOrWhiteSpace($reqPat)) { continue }
        if ($combinedOutput -notmatch $reqPat) {
            throw "WIN_CI_NEGATIVE_ERROR_MISMATCH: Site '$SiteName' did not match required error pattern '$reqPat'. Output: $combinedOutput"
        }
    }
    foreach ($forbPat in $ForbiddenOutputPatterns) {
        if ([string]::IsNullOrWhiteSpace($forbPat)) { continue }
        if ($combinedOutput -match $forbPat) {
            throw "WIN_CI_NEGATIVE_FORBIDDEN_OUTPUT: Site '$SiteName' emitted forbidden pattern '$forbPat'."
        }
    }

    $global:LASTEXITCODE = 0
    $postAssertLastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    Write-Host ("[INFO] HF24.FINAL Isolation ({0}): PreLastExit={1} ChildExit={2} PostInvokeLastExit={3} PostAssertLastExit={4}" -f $SiteName, $preLastExit, $childExit, $postInvokeLastExit, $postAssertLastExit) -ForegroundColor DarkGray
    return [PSCustomObject]@{
        Ok                 = $true
        SiteName           = $SiteName
        Threw              = $threw
        PreLastExit        = $preLastExit
        ChildExit          = $childExit
        PostInvokeLastExit = $postInvokeLastExit
        PostAssertLastExit = $postAssertLastExit
        CaughtMessage      = $caughtMessage
        CombinedOutput     = $combinedOutput
        Returned           = $returned
    }
}

$upgradeSuiteAllPassed = $false
try {
    Write-Host "=== [Win CI Upgrade Test 1/7] Root-Scoped Robocopy Parity & Backup/Rollback Nested Config Preservation ===" -ForegroundColor Cyan
    $roboSrc = Join-Path $ciTemp "robo_src"
    $roboDst = Join-Path $ciTemp "robo_dst"
    New-Item -ItemType Directory -Path `
        (Join-Path $roboSrc "backend\src\config"), `
        (Join-Path $roboSrc "backend\src\database"), `
        (Join-Path $roboSrc "backend\src\modules\deployment"), `
        (Join-Path $roboSrc "Config"), `
        (Join-Path $roboSrc "Certs"), `
        (Join-Path $roboSrc "Logs"), `
        (Join-Path $roboSrc "logs"), `
        (Join-Path $roboSrc ".git"), `
        (Join-Path $roboSrc "node_modules\fake") -Force | Out-Null

    Set-Content -Path (Join-Path $roboSrc "package.json") -Value '{"name":"test","version":"2.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "package-lock.json") -Value '{}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "tsconfig.json") -Value '{}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "vite.config.ts") -Value 'export default {};' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "index.html") -Value '<html></html>' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "server.ts") -Value 'export const ok = true;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc ".env.example") -Value 'PORT=4101' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\app.ts") -Value 'export const app = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\server.ts") -Value 'export const srv = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\config\env.ts") -Value 'export const envLoaded = true;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\config\release.ts") -Value 'export const relLoaded = true;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\database\adapter.ts") -Value 'export const db = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\database\cli-preflight.ts") -Value 'export const pre = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\modules\deployment\cli-stage.ts") -Value 'export const cli = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\modules\deployment\isolatedStaging.ts") -Value 'export const iso = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\modules\deployment\releasePolicy.ts") -Value 'export const pol = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "Config\secret.txt") -Value 'DO_NOT_COPY_ROOT_CONFIG' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "Certs\server.key") -Value 'PRIVATE_KEY' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "Logs\runtime.log") -Value 'LOG_LINE' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc ".git\HEAD") -Value 'ref: refs/heads/main' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "node_modules\fake\x.js") -Value '1;' -Encoding ASCII

    Invoke-SamAttRobocopyMirror -SourceDir $roboSrc -DestDir $roboDst -Mirror -ExcludeNodeModules
    Assert-SamAttRequiredFilesComplete -RootDir $roboDst
    Assert-Condition (Test-Path (Join-Path $roboDst "backend\src\config\env.ts")) "backend\src\config\env.ts must survive root-scoped Robocopy"
    Assert-Condition (Test-Path (Join-Path $roboDst "backend\src\config\release.ts")) "backend\src\config\release.ts must survive root-scoped Robocopy"
    Assert-Condition (Test-Path (Join-Path $roboDst ".env.example")) ".env.example must survive Robocopy exclusion"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "Config\secret.txt"))) "Root Config dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "Certs\server.key"))) "Root Certs dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "Logs\runtime.log"))) "Root Logs dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst ".git"))) "Root .git dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "node_modules"))) "Root node_modules dir must be excluded"

    # Test 1b (SAM-DEV V1.4 MASTER HOTFIX #05): Context-aware opt-in Config template allowlist, secret exclusion & fail-closed guards
    $roboTplSrc = Join-Path $ciTemp "robo_tpl_src"
    $roboTplDst = Join-Path $ciTemp "robo_tpl_dst"
    Invoke-SamAttRobocopyMirror -SourceDir $roboSrc -DestDir $roboTplSrc -Mirror -ExcludeNodeModules
    New-Item -ItemType Directory -Path (Join-Path $roboTplSrc "Config\nested_extra") -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\application.config.example.json") -Destination (Join-Path $roboTplSrc "Config\application.config.example.json") -Force
    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\winsw-sam-att.template.xml") -Destination (Join-Path $roboTplSrc "Config\winsw-sam-att.template.xml") -Force
    Set-Content -Path (Join-Path $roboTplSrc "Config\.env") -Value 'SAM_ATT_DB_PASSWORD="DoNotCopyEnvSecret"' -Encoding ASCII
    Set-Content -Path (Join-Path $roboTplSrc "Config\secret.txt") -Value 'DO_NOT_COPY_SECRET_TXT' -Encoding ASCII
    Set-Content -Path (Join-Path $roboTplSrc "Config\unknown.json") -Value '{"unexpected":true}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboTplSrc "Config\nested_extra\leak.txt") -Value 'DO_NOT_COPY_SUBDIR' -Encoding ASCII

    Invoke-SamAttRobocopyMirror -SourceDir $roboTplSrc -DestDir $roboTplDst -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates
    Assert-SamAttApprovedConfigTemplatesComplete -RootDir $roboTplDst -ForbidExtraConfigFiles -FailureCode "TEST1B_TEMPLATE_INCOMPLETE"
    Assert-Condition (Test-Path -LiteralPath (Join-Path $roboTplDst "Config\application.config.example.json") -PathType Leaf) "Approved Config\application.config.example.json must survive allowlisted staging copy"
    Assert-Condition (Test-Path -LiteralPath (Join-Path $roboTplDst "Config\winsw-sam-att.template.xml") -PathType Leaf) "Approved Config\winsw-sam-att.template.xml must survive allowlisted staging copy"
    Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $roboTplDst "Config\.env"))) "Config\.env must remain excluded even when approved templates are enabled"
    Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $roboTplDst "Config\secret.txt"))) "Config\secret.txt must remain excluded even when approved templates are enabled"
    Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $roboTplDst "Config\unknown.json"))) "Unknown Config\unknown.json must remain excluded"
    Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $roboTplDst "Config\nested_extra"))) "Unknown Config subdirectory must remain excluded"
    Assert-Condition (Test-Path -LiteralPath (Join-Path $roboTplDst "backend\src\config\env.ts") -PathType Leaf) "Nested backend\src\config\env.ts must remain intact alongside approved templates"

    # Negative 1b-1: Missing mandatory template must fail closed when -RequireApprovedConfigTemplates is set
    $roboMissingTplSrc = Join-Path $ciTemp "robo_missing_tpl_src"
    $roboMissingTplDst = Join-Path $ciTemp "robo_missing_tpl_dst"
    Invoke-SamAttRobocopyMirror -SourceDir $roboTplSrc -DestDir $roboMissingTplSrc -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates
    Remove-Item -LiteralPath (Join-Path $roboMissingTplSrc "Config\application.config.example.json") -Force
    [void](Invoke-WinCiExpectedNegativeAction -SiteName "Test1b:MissingMandatoryTemplate" -RequiredErrorPatterns @("MISSING_TPL_FAIL") -Action {
        Invoke-SamAttRobocopyMirror -SourceDir $roboMissingTplSrc -DestDir $roboMissingTplDst -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates -FailureCode "MISSING_TPL_FAIL"
    })

    # Negative 1b-2: Tampered template containing secret must fail closed
    $roboTamperTplSrc = Join-Path $ciTemp "robo_tamper_tpl_src"
    $roboTamperTplDst = Join-Path $ciTemp "robo_tamper_tpl_dst"
    Invoke-SamAttRobocopyMirror -SourceDir $roboTplSrc -DestDir $roboTamperTplSrc -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates
    Set-Content -Path (Join-Path $roboTamperTplSrc "Config\application.config.example.json") -Value '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":false},"dbPassword":"LeakedProdPassword999"}' -Encoding ASCII
    [void](Invoke-WinCiExpectedNegativeAction -SiteName "Test1b:TamperedSecretTemplate" -RequiredErrorPatterns @("TAMPER_TPL_FAIL") -Action {
        Invoke-SamAttRobocopyMirror -SourceDir $roboTamperTplSrc -DestDir $roboTamperTplDst -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates -FailureCode "TAMPER_TPL_FAIL"
    })

    # Negative 1b-3: Unauthorized file injected into staging Config\ must fail closed
    Set-Content -Path (Join-Path $roboTplDst "Config\rogue.txt") -Value 'ROGUE_FILE' -Encoding ASCII
    [void](Invoke-WinCiExpectedNegativeAction -SiteName "Test1b:UnauthorizedConfigFile" -RequiredErrorPatterns @("FORBIDDEN_CONFIG_FILE_IN_STAGING") -Action {
        Assert-SamAttApprovedConfigTemplatesComplete -RootDir $roboTplDst -ForbidExtraConfigFiles
    })
    Remove-Item -LiteralPath (Join-Path $roboTplDst "Config\rogue.txt") -Force

    # Test 1b-4 (SAM-DEV V1.4 MASTER HOTFIX #06): Live Windows PowerShell 5.1 XML & JSON template validator contract matrix
    $tplMatrixDir = Join-Path $ciTemp "tpl_validator_matrix"
    New-Item -ItemType Directory -Path $tplMatrixDir -Force | Out-Null
    $utf8NoBomEnc = New-Object System.Text.UTF8Encoding($false)

    # Positive HF06-P1: Actual repository WinSW template (contains <name>Sam_Att V2 Standalone</name> child) must pass
    Test-SamAttApprovedConfigTemplateContentSafe -FilePath (Join-Path $WorkspaceRoot "Config\winsw-sam-att.template.xml") -TemplateRelPath "Config/winsw-sam-att.template.xml" -FailureCode "HF06_POS_REPO_XML"

    # Positive HF06-P2: Minimal valid <service> containing <name> child element must pass (proves PS XML Property Adapter collision is fixed)
    $validXmlWithNamePath = Join-Path $tplMatrixDir "valid_with_name.xml"
    [System.IO.File]::WriteAllText($validXmlWithNamePath, "<service><id>{{SERVICE_ID}}</id><name>Sam_Att V2 Standalone</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>", $utf8NoBomEnc)
    Test-SamAttApprovedConfigTemplateContentSafe -FilePath $validXmlWithNamePath -TemplateRelPath "Config/winsw-sam-att.template.xml" -FailureCode "HF06_POS_MIN_XML"

    # Positive HF06-P3: Actual repository JSON Config template must pass
    Test-SamAttApprovedConfigTemplateContentSafe -FilePath (Join-Path $WorkspaceRoot "Config\application.config.example.json") -TemplateRelPath "Config/application.config.example.json" -FailureCode "HF06_POS_REPO_JSON"

    # Negative XML matrix on real Windows PowerShell 5.1
    $negXmlCases = @(
        @{ Name = "WrongRoot"; Xml = "<config><id>{{SERVICE_ID}}</id><name>X</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></config>" },
        @{ Name = "WrappedServiceRoot"; Xml = "<wrapper><service><id>{{SERVICE_ID}}</id><name>X</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service></wrapper>" },
        @{ Name = "MalformedUnclosedXml"; Xml = "<service><id>{{SERVICE_ID}}</id><broken>{{APPLICATION_ROOT}}{{NODE_EXECUTABLE}}</service>" },
        @{ Name = "UnexpectedRootNamespace"; Xml = "<service xmlns=`"http://example.invalid/ns`"><id>{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>" },
        @{ Name = "UnexpectedChildNamespace"; Xml = "<service><id xmlns=`"http://example.invalid/ns`">{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>" },
        @{ Name = "DtdExternalEntity"; Xml = "<!DOCTYPE service [<!ENTITY xxe SYSTEM `"file:///C:/Windows/win.ini`">]><service><id>{{SERVICE_ID}}</id><name>&xxe;</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>" },
        @{ Name = "MissingPlaceholder"; Xml = "<service><id>{{SERVICE_ID}}</id><name>Sam_Att</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory></service>" },
        @{ Name = "EmbeddedSecretEnvSingleQuote"; Xml = "<service><id>{{SERVICE_ID}}</id><name>Sam_Att</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable><env value=`"leaked`" name='DB_PASSWORD' /></service>" }
    )
    foreach ($xCase in $negXmlCases) {
        $xPath = Join-Path $tplMatrixDir ("neg_xml_" + $xCase.Name + ".xml")
        [System.IO.File]::WriteAllText($xPath, $xCase.Xml, $utf8NoBomEnc)
        [void](Invoke-WinCiExpectedNegativeAction -SiteName ("Test1b:HF06Xml:" + $xCase.Name) -RequiredErrorPatterns @("HF06_NEG_XML_FAIL") -Action {
            Test-SamAttApprovedConfigTemplateContentSafe -FilePath $xPath -TemplateRelPath "Config/winsw-sam-att.template.xml" -FailureCode "HF06_NEG_XML_FAIL"
        })
    }

    # Negative JSON matrix on real Windows PowerShell 5.1 (including PS type coercion traps: autoUpdate=0, "false", null)
    $negJsonCases = @(
        @{ Name = "AutoUpdateTrue"; Json = '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":true}}' },
        @{ Name = "AutoUpdateNumericZero"; Json = '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":0}}' },
        @{ Name = "AutoUpdateStringFalse"; Json = '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":"false"}}' },
        @{ Name = "AutoUpdateNull"; Json = '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":null}}' },
        @{ Name = "AutoUpdateMissing"; Json = '{"architectureStandard":"SAM-DEV V1.4","update":{}}' },
        @{ Name = "EmbeddedUnicodeEscapedPassword"; Json = '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":false},"nested":{"\u0070assword":"LeakedSecret"}}' }
    )
    foreach ($jCase in $negJsonCases) {
        $jPath = Join-Path $tplMatrixDir ("neg_json_" + $jCase.Name + ".json")
        [System.IO.File]::WriteAllText($jPath, $jCase.Json, $utf8NoBomEnc)
        [void](Invoke-WinCiExpectedNegativeAction -SiteName ("Test1b:HF06Json:" + $jCase.Name) -RequiredErrorPatterns @("HF06_NEG_JSON_FAIL") -Action {
            Test-SamAttApprovedConfigTemplateContentSafe -FilePath $jPath -TemplateRelPath "Config/application.config.example.json" -FailureCode "HF06_NEG_JSON_FAIL"
        })
    }

    Write-Host "[PASS] Test 1/7: Root-scoped Robocopy, allowlisted Config templates, and HF06 PS 5.1 XML/JSON validation matrix verified." -ForegroundColor Green

    Write-Host "=== [Win CI Upgrade Test 2/7] PS 5.1 Native Command Stderr-at-Exit-0 & Secret Redaction ===" -ForegroundColor Cyan
    $cmdLog = Join-Path $ciTemp "logs\native_cmd.log"
    $okRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("-e", "console.error('npm warn deprecated foo'); process.stdout.write('CLEAN_OK');") -WorkingDirectory $WorkspaceRoot -LogFilePath $cmdLog
    Assert-Condition ($okRes.ExitCode -eq 0 -and $okRes.StdOut -eq "CLEAN_OK") "Stderr warning at ExitCode=0 must succeed in PS 5.1"

    $neg2Res = Invoke-WinCiExpectedNegativeAction -SiteName "Test2/7:SIM_TS_FAIL" -RequiredErrorPatterns @("SIM_TS_FAIL", "TS2304") -ForbiddenOutputPatterns @("MyTopSecretValue999") -Action {
        [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("-e", "console.log('src/app.ts(10,5): error TS2304: Cannot find name Foo'); console.error('JWT_SECRET=MyTopSecretValue999'); process.exit(2);") -WorkingDirectory $WorkspaceRoot -LogFilePath $cmdLog -FailureCode "SIM_TS_FAIL")
    }
    $errCaught = ($neg2Res.Threw -and ($neg2Res.CaughtMessage -match "SIM_TS_FAIL") -and ($neg2Res.CaughtMessage -match "TS2304") -and ($neg2Res.CaughtMessage -notmatch "MyTopSecretValue999"))
    Assert-Condition $errCaught "Non-zero native exit must expose TS error while redacting JWT_SECRET"
    $logBody = Get-Content -LiteralPath $cmdLog -Raw -Encoding UTF8
    Assert-Condition (($logBody -notmatch "MyTopSecretValue999") -and ($logBody -match "\*\*\*REDACTED\*\*\*")) "Log file must redact secrets"
    Write-Host "[PASS] Test 2/7: PS 5.1 native command handling & log secret redaction verified." -ForegroundColor Green

    Write-Host "=== [Win CI Upgrade Test 3/7] Working Directory & Node Module Resolution Isolation (Decoy Cross-App) ===" -ForegroundColor Cyan
    $decoyRoot = Join-Path $ciTemp "Procurement\App"
    $decoyTsx  = Join-Path $decoyRoot "node_modules\tsx\dist"
    New-Item -ItemType Directory -Path $decoyTsx -Force | Out-Null
    Set-Content -Path (Join-Path $decoyRoot "package.json") -Value '{"name":"decoy-procurement","version":"1.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $decoyRoot "node_modules\tsx\package.json") -Value '{"name":"tsx","version":"0.0.0-decoy","exports":{"./package.json":"./package.json"}}' -Encoding ASCII

    $isolatedEmptyApp = Join-Path $ciTemp "MissingModulesApp"
    New-Item -ItemType Directory -Path $isolatedEmptyApp -Force | Out-Null
    Set-Content -Path (Join-Path $isolatedEmptyApp "package.json") -Value '{"name":"missing","version":"1.0.0"}' -Encoding ASCII
    $missingBlocked = $false
    try {
        Test-SamAttNodeModuleIsolation -NodeExe $nodeInfo.NodeExe -ExpectedAppDir $isolatedEmptyApp -PackagesToCheck @("tsx")
    } catch {
        $missingBlocked = $true
    }
    Assert-Condition $missingBlocked "Test-SamAttNodeModuleIsolation must fail if package is not inside ExpectedAppDir\node_modules"
    Test-SamAttNodeModuleIsolation -NodeExe $nodeInfo.NodeExe -ExpectedAppDir $WorkspaceRoot -PackagesToCheck @("tsx", "dotenv", "typescript", "vite", "esbuild")
    Write-Host "[PASS] Test 3/7: Cross-app module resolution confinement verified." -ForegroundColor Green

    Write-Host "=== [Win CI Upgrade Test 4/7] Prepare Clean Toolkit, Existing Legacy App (No .git / No cli-stage.ts), & Signed Release Archive ===" -ForegroundColor Cyan
    $cleanToolkitDir = Join-Path $ciTemp "CleanToolkit"
    Invoke-SamAttRobocopyMirror -SourceDir $WorkspaceRoot -DestDir $cleanToolkitDir -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates
    Assert-Condition (-not (Test-Path (Join-Path $cleanToolkitDir "node_modules"))) "Clean toolkit must start WITHOUT node_modules"
    Assert-Condition (Test-Path (Join-Path $cleanToolkitDir "backend\src\config\env.ts")) "Clean toolkit must preserve backend\src\config\env.ts"
    Assert-SamAttApprovedConfigTemplatesComplete -RootDir $cleanToolkitDir -ForbidExtraConfigFiles -FailureCode "CLEAN_TOOLKIT_CONFIG_TEMPLATE_MISSING"
    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $cleanToolkitDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_CLEAN_TOOLKIT"

    # Create isolated local 3-commit Git history fixture (older -> installed -> target, plus diverged branch)
    $ciHistoryRepo = Join-Path $ciTemp "ci_history_repo"
    New-Item -ItemType Directory -Path $ciHistoryRepo -Force | Out-Null
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("init") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_INIT_FAILED")
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("config", "user.email", "ci-fixture@samatt.local") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_CFG_FAILED")
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("config", "user.name", "SamAtt CI Fixture") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_CFG_FAILED")
    Set-Content -Path (Join-Path $ciHistoryRepo "history.txt") -Value "v1-older" -Encoding ASCII
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("add", ".") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_ADD_FAILED")
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("commit", "-m", "fixture older baseline") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_COMMIT_FAILED")
    $olderCommit = (Invoke-SamAttNativeCommand -Executable "git" -Arguments @("rev-parse", "HEAD") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_REV_FAILED").StdOut.Trim().ToLowerInvariant()

    Set-Content -Path (Join-Path $ciHistoryRepo "history.txt") -Value "v2-installed" -Encoding ASCII
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("add", ".") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_ADD_FAILED")
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("commit", "-m", "fixture installed release") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_COMMIT_FAILED")
    $installedCommit = (Invoke-SamAttNativeCommand -Executable "git" -Arguments @("rev-parse", "HEAD") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_REV_FAILED").StdOut.Trim().ToLowerInvariant()

    Set-Content -Path (Join-Path $ciHistoryRepo "history.txt") -Value "v3-target" -Encoding ASCII
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("add", ".") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_ADD_FAILED")
    [void](Invoke-SamAttNativeCommand -Executable "git" -Arguments @("commit", "-m", "fixture target upgrade release") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_COMMIT_FAILED")
    $targetCommit = (Invoke-SamAttNativeCommand -Executable "git" -Arguments @("rev-parse", "HEAD") -WorkingDirectory $ciHistoryRepo -FailureCode "CI_GIT_REV_FAILED").StdOut.Trim().ToLowerInvariant()

    # Align isolated fixture ScannerTimeCli.manifest.json sourceCommitSha (inside cleanToolkitDir copy ONLY)
    $fixtureScManPath = Join-Path $cleanToolkitDir "ScannerReader\ScannerTimeCli.manifest.json"
    if (Test-Path -LiteralPath $fixtureScManPath -PathType Leaf) {
        $fixtureScObj = [System.IO.File]::ReadAllText($fixtureScManPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($null -ne $fixtureScObj.PSObject.Properties["buildProvenance"] -and $fixtureScObj.buildProvenance -is [PSCustomObject]) {
            if ($null -ne $fixtureScObj.buildProvenance.PSObject.Properties["sourceCommitSha"]) {
                $fixtureScObj.buildProvenance.sourceCommitSha = $targetCommit
            } else {
                $fixtureScObj.buildProvenance | Add-Member -NotePropertyName "sourceCommitSha" -NotePropertyValue $targetCommit -Force
            }
        }
        $fixtureScJson = ($fixtureScObj | ConvertTo-Json -Depth 10).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
        [System.IO.File]::WriteAllText($fixtureScManPath, $fixtureScJson, (New-Object System.Text.UTF8Encoding($false)))
        $fixtureScBytes = [System.IO.File]::ReadAllBytes($fixtureScManPath)
        if ($fixtureScBytes.Length -ge 3 -and $fixtureScBytes[0] -eq 0xEF -and $fixtureScBytes[1] -eq 0xBB -and $fixtureScBytes[2] -eq 0xBF) {
            throw "SCANNER_MANIFEST_BOM_DETECTED: Fixture ScannerTimeCli.manifest.json must be UTF-8 without BOM."
        }
        if ($fixtureScBytes -contains 13) {
            throw "SCANNER_MANIFEST_CRLF_DETECTED: Fixture ScannerTimeCli.manifest.json must contain zero CR (0x0D) bytes."
        }
        $fixtureScSha256 = (Get-FileHash -LiteralPath $fixtureScManPath -Algorithm SHA256).Hash.ToLowerInvariant()
    }

    # Build real release archive zip from CleanToolkit + valid isolated fixture metadata sidecars
    $artifactsDir = Join-Path $ciTemp "Deployments\artifacts"
    New-Item -ItemType Directory -Path $artifactsDir -Force | Out-Null
    $releaseZip = Join-Path $artifactsDir "rel-ci-upgrade.zip"
    if (Test-Path -LiteralPath $releaseZip) {
        Remove-Item -LiteralPath $releaseZip -Force
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($cleanToolkitDir, $releaseZip)
    $releaseZipSha = (Get-FileHash -LiteralPath $releaseZip -Algorithm SHA256).Hash.ToLowerInvariant()

    [System.IO.File]::WriteAllText("$releaseZip.sha256", ("{0}  rel-ci-upgrade.zip`n" -f $releaseZipSha), (New-Object System.Text.UTF8Encoding($false)))
    $ciFixtureProvObj = [ordered]@{
        schemaVersion        = 1
        artifactRole         = "CI_UPGRADE_HARNESS_FIXTURE"
        commitSha            = $targetCommit
        sourceCommitSha      = $targetCommit
        releaseTag           = "v2.0.0-ci"
        releasePackageSha256 = $releaseZipSha
        archiveSha256        = $releaseZipSha
        generatedAtUtc       = (Get-Date).ToUniversalTime().ToString("o")
    }
    $ciFixtureProvJson = ($ciFixtureProvObj | ConvertTo-Json -Depth 5).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
    [System.IO.File]::WriteAllText((Join-Path $artifactsDir "rel-ci-upgrade_build-provenance.json"), $ciFixtureProvJson, (New-Object System.Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $fixtureScManPath -PathType Leaf) {
        $ciSidecarScManPath = Join-Path $artifactsDir "rel-ci-upgrade_ScannerTimeCli.manifest.json"
        Copy-Item -LiteralPath $fixtureScManPath -Destination $ciSidecarScManPath -Force
        $ciSidecarScSha256 = (Get-FileHash -LiteralPath $ciSidecarScManPath -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-Condition ($ciSidecarScSha256 -eq $fixtureScSha256) "CI fixture sidecar ScannerTimeCli.manifest.json must match packaged manifest byte-for-byte"
    }

    # Create Approved Policy File
    $policyPath = Join-Path $ciTemp "Deployments\approved-releases.json"
    $policyObj = [ordered]@{
        schemaVersion     = 1
        autoUpdate        = $false
        allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
        allowedBranch     = "main"
        updatedAt         = "2026-11-30T00:00:00.000Z"
        approvedReleases  = @(
            [ordered]@{
                id               = "rel-ci-upgrade"
                version          = "2.0.0"
                releaseTag       = "v2.0.0-ci"
                commitSha        = $targetCommit
                artifactSha256   = $releaseZipSha
                minSchemaVersion = "006"
                publishedAt      = "2026-11-30T00:00:00.000Z"
                provenance       = "github-actions:ci-upgrade-test"
                notesThai        = "Windows CI Upgrade Regression"
                rollbackAllowed  = $true
            }
        )
    }
    [System.IO.File]::WriteAllText($policyPath, (($policyObj | ConvertTo-Json -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))

    # Mock Legacy Production Environment (NO .git, NO cli-stage.ts, NO backend/src/config, custom Config\.env & Certs)
    $prodRoot       = Join-Path $ciTemp "WebApps\Sam_Att"
    $prodApp        = Join-Path $prodRoot "App"
    $prodCfg        = Join-Path $prodRoot "Config"
    $prodCerts      = Join-Path $prodRoot "Certs"
    $prodDeploy     = Join-Path $ciTemp "Deployments"
    $prodBackup     = Join-Path $ciTemp "Backups"
    New-Item -ItemType Directory -Path $prodApp, $prodCfg, $prodCerts, $prodBackup -Force | Out-Null

    $ciPreMigratedSqlite = (Join-Path $ciTemp "prod_preflight_mock.sqlite").Replace('\', '/')
    $prodEnvFilePath = Join-Path $prodCfg ".env"
    @(
        "NODE_ENV=development",
        "SAM_ATT_DB_ENGINE=sqlite_sandbox",
        "SAM_ATT_DATA_MODE=DEMO",
        "SAM_ATT_SQLITE_PATH=$ciPreMigratedSqlite",
        'JWT_SECRET="ci_upgrade_test_signing_secret_minimum_32_bytes_ok"',
        'SAM_ATT_DB_PASSWORD="Keep#Protected$Password123"'
    ) -join "`r`n" | Set-Content -Path $prodEnvFilePath -Encoding ASCII

    # Pre-initialize the mock SQLite database so Stage 5/6 candidate read-only cli-preflight.ts succeeds with 0 pending migrations
    $wsTsxLoader    = Join-Path $WorkspaceRoot "node_modules\tsx\dist\loader.mjs"
    $wsTsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path $wsTsxLoader
    $ciMockDbEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
    try {
        $env:SAM_ATT_ENV_PATH = $prodEnvFilePath
        Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_DB_ENGINE -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_SQLITE_PATH -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue
        [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $wsTsxLoaderUri, "backend/src/database/cli-migrate.ts") -WorkingDirectory $WorkspaceRoot -FailureCode "CI_MOCK_DB_INIT_FAILED")
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $ciMockDbEnvSnap
    }

    # Generate real cryptographically bound forward ancestry proof from isolated Git fixture history
    $ciAncestryProofPath = Join-Path $ciTemp "ci_upgrade_ancestry_proof.json"
    $ciProofCreateEnvSnap = Save-SamAttProcessEnvSnapshot -Names @(
        "SAM_ATT_ANCESTRY_PROOF_SECRET", "JWT_SECRET", "SAM_ATT_ENV_PATH", "NODE_ENV",
        "SAM_ATT_TEST_ISOLATION", "SAM_ATT_ROOT", "SAM_ATT_APPROVED_RELEASES_FILE", "GITHUB_TOKEN"
    )
    $ciProofCreateRes = $null
    try {
        foreach ($scrubVar in @("SAM_ATT_ANCESTRY_PROOF_SECRET", "JWT_SECRET", "SAM_ATT_ENV_PATH", "NODE_ENV", "SAM_ATT_TEST_ISOLATION", "SAM_ATT_ROOT", "SAM_ATT_APPROVED_RELEASES_FILE", "GITHUB_TOKEN")) {
            [System.Environment]::SetEnvironmentVariable($scrubVar, $null, "Process")
        }
        $ciProofCreateRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @(
            "--import", $wsTsxLoaderUri,
            "backend/src/modules/deployment/cli-stage.ts",
            "create-ancestry-proof",
            "--policy", $policyPath,
            "--installed-commit", $installedCommit,
            "--target-commit", $targetCommit,
            "--git-repo-dir", $ciHistoryRepo,
            "--env-file", $prodEnvFilePath,
            "--no-github-compare",
            "--out", $ciAncestryProofPath
        ) -WorkingDirectory $WorkspaceRoot -FailureCode "CI_ANCESTRY_PROOF_CREATE_FAILED"
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $ciProofCreateEnvSnap
    }
    $ciAncestryProofSha256 = (Get-FileHash -LiteralPath $ciAncestryProofPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $ciProofCreateJson = ($ciProofCreateRes.StdOut | Out-String).Trim() | ConvertFrom-Json
    Assert-Condition ($null -ne $ciProofCreateJson -and $ciProofCreateJson.ok -eq $true -and $ciProofCreateJson.diagnostics.signingContextSource -eq "EXPLICIT_ENV_FILE:JWT_SECRET") "Proof creation must resolve signing context authoritatively from explicit prodEnvFilePath (got $($ciProofCreateJson.diagnostics.signingContextSource))"
    Assert-Condition ($ciProofCreateJson.diagnostics.proofFileSha256 -eq $ciAncestryProofSha256) "Proof creation SHA-256 must match written proof file byte-for-byte"
    function Assert-CiAncestryProofUnchanged {
        param([Parameter(Mandatory = $true)][string]$StageLabel)
        Assert-Condition (Test-Path -LiteralPath $ciAncestryProofPath -PathType Leaf) "Ancestry proof file missing at stage '$StageLabel': $ciAncestryProofPath"
        $actualProofSha = (Get-FileHash -LiteralPath $ciAncestryProofPath -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-Condition ($actualProofSha -eq $ciAncestryProofSha256) "ANCESTRY_PROOF_MUTATED at '$StageLabel': expected SHA-256 '$ciAncestryProofSha256', got '$actualProofSha'"
    }
    Assert-CiAncestryProofUnchanged -StageLabel "AfterProofCreation"

    Set-Content -Path (Join-Path $prodApp "package.json") -Value '{"name":"sam-att-v2-standalone","version":"2.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $prodApp "server.ts") -Value '// legacy app without cli-stage.ts' -Encoding ASCII
    [System.IO.File]::WriteAllText((Join-Path $prodApp "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.0.0","releaseId":"v2.0.0-' + $installedCommit.Substring(0, 8) + '","commitSha":"' + $installedCommit + '"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    Set-Content -Path (Join-Path $prodCerts "server.crt") -Value '---CERT-SENTINEL---' -Encoding ASCII
    Set-Content -Path (Join-Path $prodCerts "server.key") -Value '---KEY-SENTINEL---' -Encoding ASCII

    $preEnvHash  = (Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash
    $preCertHash = (Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash
    $preKeyHash  = (Get-FileHash -LiteralPath (Join-Path $prodCerts "server.key") -Algorithm SHA256).Hash

    Write-Host "=== [Win CI Upgrade Test 5/7] Tampered Archive & Missing Archive Fail-Closed Verification (P0-07) ===" -ForegroundColor Cyan
    $tamperedZip = Join-Path $ciTemp "tampered.zip"
    [System.IO.File]::WriteAllText($tamperedZip, "MALICIOUS_TAMPERED_BYTES", [System.Text.UTF8Encoding]::new($false))

    $stageScriptClean = Join-Path $cleanToolkitDir "scripts\Stage_Build_Sam_Att.ps1"
    $stageOuterEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "npm_config_omit", "NPM_CONFIG_OMIT")
    $env:NODE_ENV        = "production"
    $env:npm_config_omit = "dev"
    Push-Location $decoyRoot
    $stageOuterBodyPassed = $false
    try {
        # 5a. Tampered archive must fail closed with ARTIFACT_SHA256_MISMATCH
        $neg5aRes = Invoke-WinCiExpectedNegativeAction -SiteName "Test5a:TamperedArchive" -RequiredErrorPatterns @("ARTIFACT_SHA256_MISMATCH|RELEASE_POLICY_VERIFICATION_FAILED") -Action {
            & $stageScriptClean -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $policyPath -ApprovedReleaseId "rel-ci-upgrade" -SourceArchivePath $tamperedZip -NodeExecutablePath $nodeInfo.NodeExe -SkipTests
        }
        $tamperRejected = ($neg5aRes.Threw -and ($neg5aRes.CaughtMessage -match "ARTIFACT_SHA256_MISMATCH|RELEASE_POLICY_VERIFICATION_FAILED"))
        Assert-Condition $tamperRejected "Tampered archive must be rejected fail-closed even when running from clean checkout + legacy App"

        # 5b. Missing archive (moving cached zip temporarily away) must fail closed with ARTIFACT_ARCHIVE_REQUIRED
        $renamedZip = "$releaseZip.hidden"
        Move-Item -LiteralPath $releaseZip -Destination $renamedZip -Force
        $neg5bRes = $null
        try {
            $neg5bRes = Invoke-WinCiExpectedNegativeAction -SiteName "Test5b:MissingArchive" -RequiredErrorPatterns @("ARTIFACT_ARCHIVE_REQUIRED") -Action {
                & $stageScriptClean -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $policyPath -ApprovedReleaseId "rel-ci-upgrade" -SourceDirectory $cleanToolkitDir -AncestryProofPath $ciAncestryProofPath -NodeExecutablePath $nodeInfo.NodeExe -SkipTests
            }
        } finally {
            Move-Item -LiteralPath $renamedZip -Destination $releaseZip -Force
        }
        $missingZipRejected = ($null -ne $neg5bRes -and $neg5bRes.Threw -and ($neg5bRes.CaughtMessage -match "ARTIFACT_ARCHIVE_REQUIRED"))
        Assert-Condition $missingZipRejected "Missing archive must fail closed with ARTIFACT_ARCHIVE_REQUIRED (never synthesize expected SHA)"

        Write-Host "=== [Win CI Upgrade Test 6/7] End-to-End Clean Bootstrap + npm ci --include=dev (under NODE_ENV=production & npm_config_omit=dev) + Typecheck/Lint/Build ===" -ForegroundColor Cyan
        Assert-CiAncestryProofUnchanged -StageLabel "BeforeStageBuildTest6"
        $stageResPath = Join-Path $ciTemp "stage_ok_result.json"
        $stageLogPath = Join-Path $prodDeploy "logs\ci_stage_e2e.log"
        & $stageScriptClean -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $policyPath -ApprovedReleaseId "rel-ci-upgrade" -SourceArchivePath $releaseZip -AncestryProofPath $ciAncestryProofPath -NodeExecutablePath $nodeInfo.NodeExe -LogFilePath $stageLogPath -ResultJsonPath $stageResPath -SkipTests
        Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $stageResPath)) "Stage_Build_Sam_Att.ps1 must succeed on clean checkout from decoy CWD under NODE_ENV=production + npm_config_omit=dev"
        Assert-CiAncestryProofUnchanged -StageLabel "AfterStageBuildTest6"

        $stageMeta = (Get-Content -LiteralPath $stageResPath -Raw -Encoding UTF8) | ConvertFrom-Json
        Assert-Condition ($stageMeta.commitSha -eq $targetCommit) "Staged commitSha mismatch"
        Assert-Condition ($stageMeta.artifactSha256 -eq $releaseZipSha) "Staged artifactSha256 mismatch"
        Assert-Condition ($stageMeta.metadataVerificationMode -eq "MODERN_AUTHORITATIVE" -and $stageMeta.provenanceVerified -eq $true) "Stage 6/7 must verify modern provenance metadata"
        Assert-Condition (Test-Path (Join-Path $stageMeta.stagedAppDir "backend\src\config\env.ts")) "Staged app missing backend\src\config\env.ts"
        Assert-Condition (Test-Path (Join-Path $stageMeta.stagedAppDir "dist\index.html")) "Staged app missing dist\index.html"
        Assert-SamAttNoForbiddenRepoArtifacts -RootDir $stageMeta.stagedAppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
        Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stageMeta.stagedAppDir -ForbidExtraConfigFiles -FailureCode "STAGED_CONFIG_TEMPLATE_MISSING"
        Assert-Condition (Test-Path (Join-Path $stageMeta.stagedAppDir "node_modules\typescript\bin\tsc")) "Staged app missing devDependency typescript under NODE_ENV=production"
        Assert-Condition (Test-Path (Join-Path $prodDeploy "bootstrap\runtime\backend\src\modules\deployment\cli-stage.ts")) "Bootstrap runtime must be populated automatically"
        Write-Host "[PASS] Test 6/7: Clean bootstrap, devDependencies install, typecheck/lint/build & staged verification succeeded." -ForegroundColor Green

        Write-Host "=== [Win CI Upgrade Test 7/7] Pre-Activation Verification Gate, Missing Env.ts Rejection, & Backup/Rollback Integrity ===" -ForegroundColor Cyan
        $stagedDir = [string]$stageMeta.stagedReleaseDir
        $verifierRt = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ToolkitRoot $cleanToolkitDir
        Assert-Condition ($null -ne $verifierRt -and (-not $verifierRt.RuntimeDir.StartsWith($stagedDir, [System.StringComparison]::OrdinalIgnoreCase))) "Trusted verifier runtime must NEVER execute candidate staging dir"

        # 7a. Verify staged release passes via trusted verifier runtime
        $verifyOut = Invoke-SamAttCliStage -NodeExe $nodeInfo.NodeExe -VerifierRuntime $verifierRt -CliArgs @("verify-staged", "--policy", $policyPath, "--staged-dir", $stagedDir, "--release-id", "rel-ci-upgrade")
        $verifyObj = $verifyOut | ConvertFrom-Json
        Assert-Condition ($verifyObj.ok -eq $true -and $verifyObj.commitSha -eq $targetCommit) "verify-staged must return ok=true"

        # 7b. Activate verified files into mock Prod App (mirroring Deploy_Sam_Att.ps1 Step 2 + Step 4) & backup/rollback
        $preBackupJson = Join-Path $ciTemp "pre_backup.json"
        & (Join-Path $cleanToolkitDir "scripts\migration\Backup_Sam_Att.ps1") -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -ResultJsonPath $preBackupJson
        Assert-Condition ($LASTEXITCODE -eq 0) "Pre-activation Backup_Sam_Att.ps1 must succeed"

        Invoke-SamAttRobocopyMirror -SourceDir $stageMeta.stagedAppDir -DestDir $prodApp -Mirror
        Assert-SamAttRequiredFilesComplete -RootDir $prodApp -RequireDist
        Assert-SamAttNoForbiddenRepoArtifacts -RootDir $prodApp -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_PRODUCTION"
        Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $prodApp "Config"))) "Production activation mirror must NOT create or overwrite App\Config"

        # Verify Config\.env & Certs preserved byte-for-byte + installed manifest commit matches
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash) -eq $preEnvHash) "Config\.env SHA-256 mutated!"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash) -eq $preCertHash) "Certs\server.crt SHA-256 mutated!"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCerts "server.key") -Algorithm SHA256).Hash) -eq $preKeyHash) "Certs\server.key SHA-256 mutated!"

        $installedMan = (Get-Content -LiteralPath (Join-Path $prodApp "release-manifest.json") -Raw -Encoding UTF8) | ConvertFrom-Json
        Assert-Condition ($installedMan.commitSha -eq $targetCommit) "Installed release-manifest commitSha mismatch!"

        # 7c. Now take snapshot of upgraded App (containing backend\src\config\env.ts), delete App\backend\src\config\env.ts, and Rollback -> verify nested config restored!
        $upgradedSnapJson = Join-Path $ciTemp "upgraded_snap.json"
        & (Join-Path $cleanToolkitDir "scripts\migration\Backup_Sam_Att.ps1") -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -ResultJsonPath $upgradedSnapJson
        Assert-Condition ($LASTEXITCODE -eq 0) "Upgraded Backup_Sam_Att.ps1 failed"
        $upgradedMeta = (Get-Content -LiteralPath $upgradedSnapJson -Raw -Encoding UTF8) | ConvertFrom-Json
        $upgradedSnapDir = Join-Path $prodBackup ([string]$upgradedMeta.snapshotName)

        Remove-Item -LiteralPath (Join-Path $prodApp "backend\src\config\env.ts") -Force
        & (Join-Path $cleanToolkitDir "scripts\migration\Rollback_Sam_Att.ps1") -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0) "Rollback_Sam_Att.ps1 must restore nested backend\src\config\env.ts"
        Assert-Condition (Test-Path (Join-Path $prodApp "backend\src\config\env.ts")) "Restored App must contain backend\src\config\env.ts"

        # 7d-0. Verify tampering an approved Config template in staging is rejected by verify-staged BEFORE touching Active App
        $stagedCfgTpl = Join-Path $stageMeta.stagedAppDir "Config\application.config.example.json"
        $origStagedCfgTplBytes = [System.IO.File]::ReadAllBytes($stagedCfgTpl)
        try {
            [System.IO.File]::WriteAllText($stagedCfgTpl, '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":true}}', [System.Text.UTF8Encoding]::new($false))
            $neg7dTplRes = Invoke-WinCiExpectedNegativeAction -SiteName "Test7d0:TamperedStagedConfigTemplate" -RequiredErrorPatterns @("STAGED_FILE_TAMPERED|CONFIG_TEMPLATE_UNSAFE|STAGED_VERIFICATION_FAILED") -Action {
                & (Join-Path $cleanToolkitDir "scripts\migration\Deploy_Sam_Att.ps1") -ActivateOnly -StagedReleaseDir $stagedDir -ApprovedReleaseId "rel-ci-upgrade" -ApprovedReleasesPath $policyPath -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -NodeExecutablePath $nodeInfo.NodeExe
            }
            Assert-Condition ($neg7dTplRes.Threw -and ($neg7dTplRes.CaughtMessage -match "STAGED_FILE_TAMPERED|CONFIG_TEMPLATE_UNSAFE|STAGED_VERIFICATION_FAILED")) "Deploy_Sam_Att.ps1 must reject tampered Config template BEFORE stopping service or touching Active App"
        } finally {
            [System.IO.File]::WriteAllBytes($stagedCfgTpl, $origStagedCfgTplBytes)
        }

        # 7d. Verify tampering backend\src\config\env.ts in staging causes Deploy_Sam_Att.ps1 pre-stop verify-staged to fail closed WITHOUT touching Active App!
        $stagedEnvTs = Join-Path $stageMeta.stagedAppDir "backend\src\config\env.ts"
        Remove-Item -LiteralPath $stagedEnvTs -Force
        $neg7dRes = Invoke-WinCiExpectedNegativeAction -SiteName "Test7d:MissingStagedEnvTs" -RequiredErrorPatterns @("REQUIRED_SOURCE_FILE_MISSING|STAGED_FILE_MISSING|STAGED_VERIFICATION_FAILED") -Action {
            & (Join-Path $cleanToolkitDir "scripts\migration\Deploy_Sam_Att.ps1") -ActivateOnly -StagedReleaseDir $stagedDir -ApprovedReleaseId "rel-ci-upgrade" -ApprovedReleasesPath $policyPath -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -NodeExecutablePath $nodeInfo.NodeExe
        }
        $preStopRejected = ($neg7dRes.Threw -and ($neg7dRes.CaughtMessage -match "REQUIRED_SOURCE_FILE_MISSING|STAGED_FILE_MISSING|STAGED_VERIFICATION_FAILED"))
        Assert-Condition $preStopRejected "Deploy_Sam_Att.ps1 must reject missing staged file BEFORE stopping service or modifying Active App"
        Assert-Condition (Test-Path (Join-Path $prodApp "backend\src\config\env.ts")) "Active App must remain untouched when verify-staged fails closed"

        # 7e. Verify Deploy_Sam_Att.ps1 rejects empty approved-releases.json with NO_APPROVED_RELEASES_CONFIGURED
        $emptyPolicyPath = Join-Path $ciTemp "empty_policy.json"
        Set-Content -Path $emptyPolicyPath -Value '{"schemaVersion":1,"autoUpdate":false,"allowedRepository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone","allowedBranch":"main","approvedReleases":[]}' -Encoding ASCII
        $neg7eRes = Invoke-WinCiExpectedNegativeAction -SiteName "Test7e:EmptyApprovedPolicy" -RequiredErrorPatterns @("NO_APPROVED_RELEASES_CONFIGURED") -Action {
            & (Join-Path $cleanToolkitDir "scripts\migration\Deploy_Sam_Att.ps1") -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $emptyPolicyPath -NodeExecutablePath $nodeInfo.NodeExe
        }
        $emptyPolRejected = ($neg7eRes.Threw -and ($neg7eRes.CaughtMessage -match "NO_APPROVED_RELEASES_CONFIGURED"))
        Assert-Condition $emptyPolRejected "Zero-arg Update/Deploy must fail closed when approvedReleases is empty"

        # 7f. Fresh PowerShell 5.1 process CleanToolkit Rollback & standalone Assert-SamAttCoHostedIsolation verification (HOTFIX #24.3.3 FINAL)
        $ps51Exe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
        if (-not (Test-Path -LiteralPath $ps51Exe -PathType Leaf)) {
            $ps51Exe = "powershell.exe"
        }
        $cleanRbPs1 = Join-Path $cleanToolkitDir "scripts\migration\Rollback_Sam_Att.ps1"
        $prodEnvTs = Join-Path $prodApp "backend\src\config\env.ts"
        Remove-Item -LiteralPath $prodEnvTs -Force
        $freshRbRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $cleanRbPs1,
            "-SamAttRoot", $prodRoot,
            "-BackupRootDir", $prodBackup,
            "-DeploymentsDir", $prodDeploy,
            "-SnapshotDir", $upgradedSnapDir,
            "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -FailureCode "FRESH_PS51_CLEAN_TOOLKIT_ROLLBACK_FAILED"
        Assert-Condition ($freshRbRes.ExitCode -eq 0) "Fresh PowerShell 5.1 process CleanToolkit Rollback_Sam_Att.ps1 must exit 0"
        Assert-Condition (Test-Path -LiteralPath $prodEnvTs -PathType Leaf) "Fresh PS 5.1 CleanToolkit Rollback must restore nested backend\src\config\env.ts"
        Assert-Condition (Test-Path -LiteralPath (Join-Path $prodRoot "State\scanner_locks") -PathType Container) "Fresh PS 5.1 CleanToolkit Rollback must initialize State\scanner_locks"

        $cleanBootstrapPs1 = Join-Path $cleanToolkitDir "scripts\BootstrapRuntime.ps1"
        $probeScriptPath = Join-Path $ciTemp "probe_hf2433_isolation.ps1"
        $probeScriptBody = @(
            'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'
            '$ErrorActionPreference = "Stop"'
            '. $BootstrapPath'
            '$okInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $AllowedRoot -ServiceName "SamAttV2Standalone"'
            'if (-not $okInit.Ok) { throw "EXPECTED_INIT_OK" }'
            '$cases = @('
            '  { Assert-SamAttCoHostedIsolation -CandidatePath $ForbiddenRoot },'
            '  { Assert-SamAttCoHostedIsolation -ServiceName "ProcurementStandalone" },'
            '  { Assert-SamAttCoHostedIsolation -HttpsPort 4102 },'
            '  { Assert-SamAttCoHostedIsolation },'
            '  { Initialize-SamAttScannerStateDirectory -SamAttRoot $ForbiddenRoot -ServiceName "SamAttV2Standalone" }'
            ')'
            '$idx = 0'
            'foreach ($c in $cases) {'
            '  $idx++'
            '  $threw = $false'
            '  try { & $c } catch {'
            '    if ($_.Exception.Message -match "CO_HOSTED_ISOLATION_VIOLATION") { $threw = $true }'
            '  }'
            '  if (-not $threw) { throw "ISOLATION_CASE_FAILED_$idx" }'
            '}'
            'Write-Output "FRESH_PS51_ISOLATION_OK"'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($probeScriptPath, ($probeScriptBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))

        # HOTFIX #24.3.6: Validate generated probe script via System.Management.Automation.Language.Parser
        # (verify BOTH zero parser errors AND valid script-level ParamBlock with expected parameters)
        $probeAstCheck = Test-SamAttScriptParamBlockAst -ScriptPath $probeScriptPath -ExpectedParameters @("BootstrapPath", "AllowedRoot", "ForbiddenRoot") -RequireParamBlock -RequireAscii -FailureCode "GENERATED_PROBE_AST_INVALID"
        Assert-Condition ($probeAstCheck.Ok -and $probeAstCheck.HasParamBlock -and $probeAstCheck.ParseErrorCount -eq 0) "Generated probe script must have valid script-level ParamBlock with zero parse errors"
        $probeRawBytes = [System.IO.File]::ReadAllBytes($probeScriptPath)
        $probeRawText = [System.Text.Encoding]::UTF8.GetString($probeRawBytes)
        Assert-Condition ($probeRawText.Contains("`r`n") -and ($probeRawText.IndexOf("param(") -lt $probeRawText.IndexOf('$ErrorActionPreference'))) "Generated probe script must use CRLF and place param() before executable statements"

        # Negative AST self-check: parser errors alone fail to catch misplaced param() after an executable statement; Test-SamAttScriptParamBlockAst MUST reject it
        $badOrderProbeText = @(
            '$ErrorActionPreference = "Stop"'
            'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'
            '. $BootstrapPath'
        ) -join "`r`n"
        $badTokens = $null
        $badParseErrors = $null
        $badAst = [System.Management.Automation.Language.Parser]::ParseInput($badOrderProbeText, [ref]$badTokens, [ref]$badParseErrors)
        Assert-Condition ($badParseErrors.Count -eq 0 -and $null -eq $badAst.ParamBlock) "Misplaced param() parses with 0 syntax errors but has null script-level ParamBlock"
        $badOrderRejected = $false
        try {
            [void](Test-SamAttScriptParamBlockAst -ScriptText $badOrderProbeText -ExpectedParameters @("BootstrapPath", "AllowedRoot", "ForbiddenRoot") -RequireParamBlock -FailureCode "GENERATED_PROBE_AST_INVALID")
        } catch {
            if ($_.Exception.Message -match "GENERATED_PROBE_AST_INVALID") {
                $badOrderRejected = $true
            }
        }
        Assert-Condition $badOrderRejected "AST validator must fail closed when script-level param() is misplaced after an executable statement"

        $isoProbeRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $probeScriptPath,
            "-BootstrapPath", $cleanBootstrapPs1,
            "-AllowedRoot", $prodRoot,
            "-ForbiddenRoot", (Join-Path $ciTemp "Procurement\App")
        ) -WorkingDirectory $ciTemp -FailureCode "FRESH_PS51_ISOLATION_PROBE_FAILED"
        Assert-Condition ($isoProbeRes.ExitCode -eq 0 -and ($isoProbeRes.StdOut -match "FRESH_PS51_ISOLATION_OK")) "Fresh PS 5.1 standalone BootstrapRuntime probe must enforce Assert-SamAttCoHostedIsolation policy"

        # 7g. Missing Dependency Fail-Closed Tests before service stop or Active App mutation
        $activePkgPreHash = (Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash
        $activeSrvPreHash = (Get-FileHash -LiteralPath (Join-Path $prodApp "server.ts") -Algorithm SHA256).Hash

        # 7g-1: Missing scripts\BootstrapRuntime.ps1 -> BOOTSTRAP_HELPER_MISSING
        $tkMissingBoot = Join-Path $ciTemp "CleanToolkit_MissingBootstrap"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkMissingBoot -Mirror -IncludeApprovedConfigTemplates
        Remove-Item -LiteralPath (Join-Path $tkMissingBoot "scripts\BootstrapRuntime.ps1") -Force
        $pre7g1LastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        $resMissingBoot = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $tkMissingBoot "scripts\migration\Rollback_Sam_Att.ps1"),
            "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "MISSING_BOOTSTRAP_EXEC_ERROR"
        $postInvoke7g1LastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        Assert-Condition ($resMissingBoot.ExitCode -ne 0 -and (($resMissingBoot.StdOut + "`n" + $resMissingBoot.StdErr) -match "BOOTSTRAP_HELPER_MISSING")) "CleanToolkit missing BootstrapRuntime.ps1 must fail closed with BOOTSTRAP_HELPER_MISSING"
        $global:LASTEXITCODE = 0
        Write-Host ("[INFO] HF24.FINAL Isolation (7g-1:MissingBootstrap): PreLastExit={0} ChildExit={1} PostInvokeLastExit={2} PostAssertLastExit={3}" -f $pre7g1LastExit, $resMissingBoot.ExitCode, $postInvoke7g1LastExit, $LASTEXITCODE) -ForegroundColor DarkGray

        # 7g-2: Stripped Assert-SamAttCoHostedIsolation -> MANDATORY_DEPENDENCY_MISSING
        $tkStrippedFn = Join-Path $ciTemp "CleanToolkit_StrippedFn"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkStrippedFn -Mirror -IncludeApprovedConfigTemplates
        $strippedBootPath = Join-Path $tkStrippedFn "scripts\BootstrapRuntime.ps1"
        $strippedBootSrc = [System.IO.File]::ReadAllText($strippedBootPath, [System.Text.UTF8Encoding]::new($false))
        $strippedBootSrc = $strippedBootSrc -replace '(?m)^function\s+Assert-SamAttCoHostedIsolation\b', 'function Removed_SamAtt_CoHostedIsolation_ForTest'
        [System.IO.File]::WriteAllText($strippedBootPath, $strippedBootSrc, [System.Text.UTF8Encoding]::new($false))
        $pre7g2LastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        $resStrippedFn = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $tkStrippedFn "scripts\migration\Rollback_Sam_Att.ps1"),
            "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "STRIPPED_GUARD_EXEC_ERROR"
        $postInvoke7g2LastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        $strippedCombined = $resStrippedFn.StdOut + "`n" + $resStrippedFn.StdErr
        Assert-Condition ($resStrippedFn.ExitCode -ne 0 -and ($strippedCombined -match "MANDATORY_DEPENDENCY_MISSING") -and ($strippedCombined -match "Assert-SamAttCoHostedIsolation")) "CleanToolkit stripped Assert-SamAttCoHostedIsolation must fail closed with MANDATORY_DEPENDENCY_MISSING"
        $global:LASTEXITCODE = 0
        Write-Host ("[INFO] HF24.FINAL Isolation (7g-2:StrippedFn): PreLastExit={0} ChildExit={1} PostInvokeLastExit={2} PostAssertLastExit={3}" -f $pre7g2LastExit, $resStrippedFn.ExitCode, $postInvoke7g2LastExit, $LASTEXITCODE) -ForegroundColor DarkGray

        # 7g-3: Missing scripts\LifecycleLock.ps1 -> LIFECYCLE_LOCK_ENGINE_MISSING
        $tkMissingLock = Join-Path $ciTemp "CleanToolkit_MissingLock"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkMissingLock -Mirror -IncludeApprovedConfigTemplates
        Remove-Item -LiteralPath (Join-Path $tkMissingLock "scripts\LifecycleLock.ps1") -Force
        $pre7g3LastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        $resMissingLock = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $tkMissingLock "scripts\migration\Rollback_Sam_Att.ps1"),
            "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "MISSING_LOCK_EXEC_ERROR"
        $postInvoke7g3LastExit = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        Assert-Condition ($resMissingLock.ExitCode -ne 0 -and (($resMissingLock.StdOut + "`n" + $resMissingLock.StdErr) -match "LIFECYCLE_LOCK_ENGINE_MISSING")) "CleanToolkit missing LifecycleLock.ps1 must fail closed with LIFECYCLE_LOCK_ENGINE_MISSING"
        $global:LASTEXITCODE = 0
        Write-Host ("[INFO] HF24.FINAL Isolation (7g-3:MissingLock): PreLastExit={0} ChildExit={1} PostInvokeLastExit={2} PostAssertLastExit={3}" -f $pre7g3LastExit, $resMissingLock.ExitCode, $postInvoke7g3LastExit, $LASTEXITCODE) -ForegroundColor DarkGray

        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash) -eq $activePkgPreHash) "Active App package.json must remain untouched across missing dependency fail-closed tests"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodApp "server.ts") -Algorithm SHA256).Hash) -eq $activeSrvPreHash) "Active App server.ts must remain untouched across missing dependency fail-closed tests"

        # 7h. HOTFIX #24.3.4 FINAL: Scanner Lock SID-Based ACL & Rollback Compatibility (10/10 Regression Suite)
        $aclRoot1 = Join-Path $ciTemp "Hf2434_AclRoot1"
        $aclState1 = Join-Path $aclRoot1 "State"
        $aclLock1 = Join-Path $aclState1 "scanner_locks"
        New-Item -ItemType Directory -Path $aclLock1 -Force | Out-Null

        # 7h-1: Missing NetworkService ACE detected & repaired
        $inheritBoth = [System.Security.AccessControl.InheritanceFlags]([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit)
        $propNone = [System.Security.AccessControl.PropagationFlags]::None
        $allowCtrl = [System.Security.AccessControl.AccessControlType]::Allow
        $denyCtrl = [System.Security.AccessControl.AccessControlType]::Deny
        $sidSys = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")
        $sidAdm = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544")
        $sidNetSvc = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-20")
        $sidLocSvc = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-19")
        $sidEveryone = New-Object System.Security.Principal.SecurityIdentifier("S-1-1-0")

        $incompleteSec = [System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)
        $incompleteSec.SetAccessRuleProtection($true, $false)
        $incompleteSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $incompleteSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($aclLock1, $incompleteSec)

        $missingNetSvcRejected = $false
        try {
            [void](Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $aclLock1 -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify")
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED" -and $_.Exception.Message -match "Service=False") {
                $missingNetSvcRejected = $true
            }
        }
        Assert-Condition $missingNetSvcRejected "7h-1: Missing NetworkService ACE must fail with STATE_DIR_ACL_VERIFICATION_FAILED (Service=False)"

        $repairedInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRoot1 -ServiceName "SamAttV2Standalone"
        Assert-Condition ($repairedInit.Ok -and $repairedInit.AclVerified -and $repairedInit.ServiceSid -eq "S-1-5-20") "7h-1: Initialize-SamAttScannerStateDirectory must repair missing S-1-5-20 ACE"

        # 7h-2: SID-based resolution (including space/no-space NetworkService & well-known SIDs)
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\NetworkService").SidValue -eq "S-1-5-20") "7h-2: NetworkService must resolve to S-1-5-20"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\NETWORK SERVICE").SidValue -eq "S-1-5-20") "7h-2: NETWORK SERVICE (with space) must resolve to S-1-5-20"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "LocalSystem").SidValue -eq "S-1-5-18") "7h-2: LocalSystem must resolve to S-1-5-18"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "BUILTIN\Administrators").SidValue -eq "S-1-5-32-544") "7h-2: Administrators must resolve to S-1-5-32-544"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\LocalService").SidValue -eq "S-1-5-19") "7h-2: LocalService must resolve to S-1-5-19"
        Assert-Condition (Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $aclLock1 -ServiceSid "NT AUTHORITY\NetworkService" -RequiredServiceAccess "Modify").Ok "7h-2: Direct SID verification must succeed on State\scanner_locks"

        # 7h-3: Localized account name resolution & SID matching
        $locCustomMap = @{
            "AUTORITE NT\SYSTEME"          = "S-1-5-18"
            "VORDEFINIERT\Administratoren" = "S-1-5-32-544"
            "AUTORITE NT\SERVICE RESEAU"   = "S-1-5-20"
        }
        $locCompliance = Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $aclLock1 -ServiceSid "AUTORITE NT\SERVICE RESEAU" -RequiredServiceAccess "Modify" -CustomSidMap $locCustomMap
        Assert-Condition ($locCompliance.Ok -and $locCompliance.ServiceSid -eq "S-1-5-20") "7h-3: Localized account name must map to S-1-5-20 and verify cleanly"

        # 7h-4 & 7h-5: Existing authorized ACL entry preserved + Idempotent repeated execution
        $extraAuthSec = [System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)
        $extraAuthSec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidLocSvc, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($aclLock1, $extraAuthSec)
        $preRepeatRulesCount = @(([System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])).Count
        $r1 = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRoot1 -ServiceName "SamAttV2Standalone"
        $r2 = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRoot1 -ServiceName "SamAttV2Standalone"
        $postRepeatRules = @(([System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))
        $preservedLocSvc = @($postRepeatRules | Where-Object { $_.IdentityReference.Value -eq "S-1-5-19" -and $_.AccessControlType -eq $allowCtrl }).Count -gt 0
        Assert-Condition ($r1.DirectoryStatus -eq "ALREADY_EXISTS" -and $r2.AclVerified -and $preservedLocSvc -and ($postRepeatRules.Count -eq $preRepeatRulesCount)) "7h-4/5: Repeated ACL initialization must be idempotent and preserve existing authorized ACL entries"

        # 7h-6: Custom service account resolution (WinSW XML + non-NetworkService principal + synthetic custom SID)
        $aclRootCustom = Join-Path $ciTemp "Hf2434_CustomSvcRoot"
        New-Item -ItemType Directory -Path (Join-Path $aclRootCustom "Service") -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $aclRootCustom "Service\SamAttCustomSvc.xml"), "<service><id>SamAttCustomSvc</id><serviceaccount><domain>NT AUTHORITY</domain><user>LocalService</user></serviceaccount></service>`r`n", [System.Text.UTF8Encoding]::new($false))
        $resolvedFromWinsw = Resolve-SamAttWindowsServiceAccount -ServiceName "SamAttCustomSvc" -SamAttRoot $aclRootCustom
        Assert-Condition ($resolvedFromWinsw -eq "NT AUTHORITY\LocalService") "7h-6: Resolve-SamAttWindowsServiceAccount must dynamically read WinSW XML serviceaccount ($resolvedFromWinsw)"
        $customInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRootCustom -ServiceName "SamAttCustomSvc"
        Assert-Condition ($customInit.AclVerified -and $customInit.ServiceSid -eq "S-1-5-19") "7h-6: Custom service account must grant ACL to S-1-5-19 dynamically"

        $customSidStr = "S-1-5-21-314159265-271828182-1001"
        $customSidObj = New-Object System.Security.Principal.SecurityIdentifier($customSidStr)
        $customDirSec = New-Object System.Security.AccessControl.DirectorySecurity
        $customDirSec.SetAccessRuleProtection($true, $false)
        $customDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $customDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $customDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($customSidObj, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritBoth, $propNone, $allowCtrl)))
        $customSidMap = @{ "CORP\SvcSamAttCustom" = $customSidStr }
        Assert-Condition (Test-SamAttDirectoryAccessRulesCompliant -DirectorySecurity $customDirSec -ServiceSid "CORP\SvcSamAttCustom" -RequiredServiceAccess "Modify" -CustomSidMap $customSidMap).Ok "7h-6: Custom S-1-5-21 SID account must verify cleanly"

        # 7h-7: Inherited permissions, broad Everyone rejection & conflicting Deny rule rejection
        $inhParent = Join-Path $ciTemp "Hf2434_InhParent"
        $inhChild = Join-Path $inhParent "Child"
        New-Item -ItemType Directory -Path $inhChild -Force | Out-Null
        $inhParentSec = [System.IO.Directory]::GetAccessControl($inhParent, [System.Security.AccessControl.AccessControlSections]::Access)
        $inhParentSec.SetAccessRuleProtection($true, $false)
        $inhParentSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $inhParentSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $inhParentSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($inhParent, $inhParentSec)
        Assert-Condition (Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $inhChild -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify").Ok "7h-7: Inherited Allow ACLs from parent must verify on child directory"

        $inhParentSec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::WriteData, $inheritBoth, $propNone, $denyCtrl)))
        [System.IO.Directory]::SetAccessControl($inhParent, $inhParentSec)
        $inheritedDenyCaught = $false
        try {
            [void](Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $inhChild -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify")
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED" -and $_.Exception.Message -match "Conflicting Deny") {
                $inheritedDenyCaught = $true
            }
        }
        Assert-Condition $inheritedDenyCaught "7h-7: Conflicting inherited Deny rule must fail verification with STATE_DIR_ACL_VERIFICATION_FAILED"

        $broadDirSec = New-Object System.Security.AccessControl.DirectorySecurity
        $broadDirSec.SetAccessRuleProtection($true, $false)
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritBoth, $propNone, $allowCtrl)))
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidEveryone, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $everyoneCaught = $false
        try {
            [void](Test-SamAttDirectoryAccessRulesCompliant -DirectorySecurity $broadDirSec -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify")
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED" -and $_.Exception.Message -match "S-1-1-0") {
                $everyoneCaught = $true
            }
        }
        Assert-Condition $everyoneCaught "7h-7: Everyone FullControl must be rejected fail-closed"

        # 7h-8: Application-only rollback preserves persistent State, scanner_locks sentinel, authorized ACE, Config\.env & Certs
        $prodLockDir = Join-Path $prodRoot "State\scanner_locks"
        $persistMarker = Join-Path $prodLockDir "persistent-state-marker.txt"
        [System.IO.File]::WriteAllText($persistMarker, "KEEP_STATE_ACROSS_ROLLBACK`r`n", [System.Text.UTF8Encoding]::new($false))
        $prodLockSecPersist = [System.IO.Directory]::GetAccessControl($prodLockDir, [System.Security.AccessControl.AccessControlSections]::Access)
        $prodLockSecPersist.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidLocSvc, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($prodLockDir, $prodLockSecPersist)

        & $cleanRbPs1 -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0) "7h-8: Rollback with pre-existing State & authorized ACE must succeed"
        Assert-Condition ((Test-Path -LiteralPath $persistMarker -PathType Leaf) -and (Get-Content -LiteralPath $persistMarker -Raw).Trim() -eq "KEEP_STATE_ACROSS_ROLLBACK") "7h-8: Persistent State marker must survive Rollback"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash) -eq $preEnvHash) "7h-8: Config\.env must survive Rollback"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash) -eq $preCertHash) "7h-8: Certs\server.crt must survive Rollback"

        # 7h-9: Fail-closed Rollback when ACL provisioning/verification fails BEFORE modifying Active App
        $preDenyPkgHash = (Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash
        Remove-Item -LiteralPath $prodEnvTs -Force
        $denySecProd = [System.IO.Directory]::GetAccessControl($prodLockDir, [System.Security.AccessControl.AccessControlSections]::Access)
        $denyRuleProd = New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::WriteData, $inheritBoth, $propNone, $denyCtrl)
        $denySecProd.AddAccessRule($denyRuleProd)
        [System.IO.Directory]::SetAccessControl($prodLockDir, $denySecProd)
        try {
            $failAclRbRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $cleanRbPs1,
                "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
            ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "HF2434_ACL_FAIL_EXEC"
            $failAclCombined = $failAclRbRes.StdOut + "`n" + $failAclRbRes.StdErr
            Assert-Condition ($failAclRbRes.ExitCode -ne 0 -and ($failAclCombined -match "STATE_DIR_ACL_VERIFICATION_FAILED")) "7h-9: Rollback must fail closed with STATE_DIR_ACL_VERIFICATION_FAILED when conflicting Deny rule exists"
            Assert-Condition (-not (Test-Path -LiteralPath $prodEnvTs)) "7h-9: Active App must NOT be modified when State ACL verification fails pre-stop"
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash) -eq $preDenyPkgHash) "7h-9: Active App package.json must remain untouched when ACL check fails"
            $global:LASTEXITCODE = 0
        } finally {
            $cleanDenySec = [System.IO.Directory]::GetAccessControl($prodLockDir, [System.Security.AccessControl.AccessControlSections]::Access)
            [void]$cleanDenySec.RemoveAccessRule($denyRuleProd)
            [System.IO.Directory]::SetAccessControl($prodLockDir, $cleanDenySec)
        }
        & $cleanRbPs1 -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $prodEnvTs -PathType Leaf)) "7h-9: Rollback recovery after removing Deny rule must succeed"

        # 7h-10: Preservation of active scanner lock behavior & quiescence gate
        $liveLockPath = Join-Path $prodLockDir "scanner-device-991.lock"
        [System.IO.File]::WriteAllText($liveLockPath, (@{ machineNo = 991; operation = "TIME_SYNC"; pid = $PID } | ConvertTo-Json -Compress) + "`r`n", [System.Text.UTF8Encoding]::new($false))
        try {
            $liveLockBlocked = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $cleanRbPs1,
                "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
            ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "HF2434_LIVE_LOCK_EXEC"
            Assert-Condition ($liveLockBlocked.ExitCode -ne 0 -and (($liveLockBlocked.StdOut + "`n" + $liveLockBlocked.StdErr) -match "ROLLBACK_BLOCKED_ACTIVE_SCANNER_OPERATION")) "7h-10: Rollback must fail closed when live scanner lock is active"
            Assert-Condition (Test-Path -LiteralPath $liveLockPath -PathType Leaf) "7h-10: Active scanner lock file must NOT be removed indiscriminately"
            $global:LASTEXITCODE = 0
        } finally {
            Remove-Item -LiteralPath $liveLockPath -Force -ErrorAction SilentlyContinue
        }

        # 7i. HOTFIX #24.3.7 FINAL: Initialize-SamAttScannerStateDirectory Single-Object DryRun Return Contract & Output Pipeline Integrity (20/20 Scenarios)
        $dryRootClean = Join-Path $ciTemp "Hf2437_CleanDryRoot"
        New-Item -ItemType Directory -Path (Join-Path $dryRootClean "App"), (Join-Path $dryRootClean "Config") -Force | Out-Null

        # 7i-01 & 7i-07: Single [PSCustomObject] (ObjectCount=1), no Assert-SamAttCoHostedIsolation pipeline leak
        $dryCleanRes = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryRootClean -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
        [object[]]$dryCleanArr = @()
        if ($null -ne $dryCleanRes) { $dryCleanArr = @($dryCleanRes) }
        Assert-Condition ($dryCleanArr.Length -eq 1 -and ($dryCleanArr[0] -is [PSCustomObject])) "7i-01: DryRun on clean root must return single [PSCustomObject] (got Length=$($dryCleanArr.Length))"
        Assert-Condition ($null -eq $dryCleanRes.PSObject.Properties["Isolated"] -and $null -eq $dryCleanRes.PSObject.Properties["CandidatePath"]) "7i-07: DryRun result must not be contaminated by Assert-SamAttCoHostedIsolation pipeline output"
        [void](Assert-SamAttStateDirectoryResultContract -Result $dryCleanRes -ExpectedDryRun $true -Context "7i-01 Clean DryRun" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2437_CONTRACT_FAILED")

        # 7i-02: Explicit Boolean types and values on all DryRun Boolean properties
        foreach ($trueBoolName in @("Ok", "DryRun")) {
            $bv = $dryCleanRes.PSObject.Properties[$trueBoolName].Value
            Assert-Condition (($bv -is [bool]) -and ($bv -eq $true)) "7i-02: DryRun property $trueBoolName must be [bool]true"
        }
        foreach ($falseBoolName in @("AclApplied", "AclVerified", "WriteVerified", "AdminWriteProbeVerified", "ServiceIdentityTokenMatched", "ServiceIdentityWriteVerified")) {
            $bv = $dryCleanRes.PSObject.Properties[$falseBoolName].Value
            Assert-Condition (($bv -is [bool]) -and ($bv -eq $false)) "7i-02: DryRun property $falseBoolName must be [bool]false"
        }

        # 7i-03: Exact DryRun status strings
        Assert-Condition (
            ($dryCleanRes.Status -ceq "PLANNED") -and
            ($dryCleanRes.DirectoryStatus -ceq "PLANNED") -and
            ($dryCleanRes.AclStatus -ceq "NOT_VERIFIED") -and
            ($dryCleanRes.AdminProbeStatus -ceq "PLANNED") -and
            ($dryCleanRes.ServiceWriteProbeStatus -ceq "NOT_VERIFIED")
        ) "7i-03: DryRun status fields must match PLANNED/NOT_VERIFIED contract"

        # 7i-04 & 7i-06: Missing State stays absent, NetworkService resolves to S-1-5-20
        Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dryRootClean "State"))) "7i-04: DryRun must NOT create missing State directory"
        Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dryRootClean "State\scanner_locks"))) "7i-04: DryRun must NOT create State\scanner_locks"
        Assert-Condition ($dryCleanRes.ServiceSid -ceq "S-1-5-20") "7i-06: NT AUTHORITY\NetworkService must resolve to ServiceSid S-1-5-20 in DryRun"

        # 7i-05: Existing State + lock + expired/active ticket + custom ACE remain completely untouched during DryRun
        $dryExistingRoot = Join-Path $ciTemp "Hf2437_ExistingStateRoot"
        $dryExistingLockDir = Join-Path $dryExistingRoot "State\scanner_locks"
        New-Item -ItemType Directory -Path $dryExistingLockDir -Force | Out-Null
        $existingSentLock = Join-Path $dryExistingLockDir "scanner-device-sentinel.lock"
        $existingTicket = Join-Path $dryExistingLockDir "synctime-ticket-expired-sentinel.json"
        [System.IO.File]::WriteAllText($existingSentLock, '{"sentinel":"keep_lock"}' + "`r`n", [System.Text.UTF8Encoding]::new($false))
        [System.IO.File]::WriteAllText($existingTicket, '{"ticketId":"expired-sentinel","expiresAtEpochMs":1}' + "`r`n", [System.Text.UTF8Encoding]::new($false))
        $existingPreLockHash = (Get-FileHash -LiteralPath $existingSentLock -Algorithm SHA256).Hash
        $existingPreTicketHash = (Get-FileHash -LiteralPath $existingTicket -Algorithm SHA256).Hash
        $existingPreAclSddl = ([System.IO.Directory]::GetAccessControl($dryExistingLockDir, [System.Security.AccessControl.AccessControlSections]::Access)).Sddl

        $dryExistingRes = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryExistingRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
        [void](Assert-SamAttStateDirectoryResultContract -Result $dryExistingRes -ExpectedDryRun $true -Context "7i-05 Existing State DryRun" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2437_CONTRACT_FAILED")
        Assert-Condition ((Test-Path -LiteralPath $existingSentLock -PathType Leaf) -and ((Get-FileHash -LiteralPath $existingSentLock -Algorithm SHA256).Hash -eq $existingPreLockHash)) "7i-05: DryRun must leave existing lock files untouched"
        Assert-Condition ((Test-Path -LiteralPath $existingTicket -PathType Leaf) -and ((Get-FileHash -LiteralPath $existingTicket -Algorithm SHA256).Hash -eq $existingPreTicketHash)) "7i-05: DryRun must NOT delete expired ticket files"
        Assert-Condition (([System.IO.Directory]::GetAccessControl($dryExistingLockDir, [System.Security.AccessControl.AccessControlSections]::Access)).Sddl -eq $existingPreAclSddl) "7i-05: DryRun must NOT alter existing directory ACLs"

        # 7i-08: Repeated DryRun (10 consecutive executions) emits exact 1 compliant object each time
        for ($dryPass = 1; $dryPass -le 10; $dryPass++) {
            $loopDry = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryRootClean -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
            [object[]]$loopDryArr = @()
            if ($null -ne $loopDry) { $loopDryArr = @($loopDry) }
            Assert-Condition ($loopDryArr.Length -eq 1) "7i-08: DryRun repetition #$dryPass must emit exactly 1 object (got $($loopDryArr.Length))"
            [void](Assert-SamAttStateDirectoryResultContract -Result $loopDry -ExpectedDryRun $true -Context "7i-08 Loop #$dryPass" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2437_CONTRACT_FAILED")
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dryRootClean "State"))) "7i-08: DryRun repetition #$dryPass must not create State"
        }

        # 7i-09, 7i-10, 7i-11, 7i-15, 7i-19: Fresh PS 5.1 process DryRun probe + AST validation across Repo & CleanToolkit + Co-Hosted failure check
        $probeDryScriptPath = Join-Path $ciTemp "probe_hf2437_dryrun_contract.ps1"
        $probeDryScriptBody = @(
            'param([string]$BootstrapPath, [string]$TargetRoot, [string]$ForbiddenRoot)'
            '$ErrorActionPreference = "Stop"'
            '. $BootstrapPath'
            'if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {'
            '    throw "MANDATORY_DEPENDENCY_MISSING: Missing mandatory function dependency(ies) in FreshPS51 Probe: Assert-SamAttMandatoryFunctionsLoaded"'
            '}'
            '[void](Assert-SamAttMandatoryFunctionsLoaded -Context "FreshPS51 Probe" -FailureCode "MANDATORY_DEPENDENCY_MISSING" -FunctionNames @('
            '    "Assert-SamAttCoHostedIsolation",'
            '    "Resolve-SamAttPrincipalSecurityIdentifier",'
            '    "Test-SamAttDirectoryAccessRulesCompliant",'
            '    "Test-SamAttServiceIdentityLockProbe",'
            '    "Initialize-SamAttScannerStateDirectory",'
            '    "Assert-SamAttStateDirectoryResultContract"'
            '))'
            '$res = Initialize-SamAttScannerStateDirectory -SamAttRoot $TargetRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun'
            '[void](Assert-SamAttStateDirectoryResultContract -Result $res -ExpectedDryRun $true -Context "FreshPS51" -BootstrapPath $BootstrapPath -FailureCode "FRESH_PS51_DRYRUN_CONTRACT_FAILED")'
            'if (Test-Path -LiteralPath (Join-Path $TargetRoot "State")) { throw "FRESH_PS51_DRYRUN_CREATED_STATE" }'
            '$coHostPathBlocked = $false'
            'try { $null = Initialize-SamAttScannerStateDirectory -SamAttRoot $ForbiddenRoot -ServiceName "SamAttV2Standalone" -DryRun } catch { if ($_.Exception.Message -match "CO_HOSTED_ISOLATION_VIOLATION") { $coHostPathBlocked = $true } }'
            'if (-not $coHostPathBlocked) { throw "FRESH_PS51_COHOST_PATH_NOT_BLOCKED" }'
            '$coHostSvcBlocked = $false'
            'try { $null = Initialize-SamAttScannerStateDirectory -SamAttRoot $TargetRoot -ServiceName "ProcurementStandalone" -DryRun } catch { if ($_.Exception.Message -match "CO_HOSTED_ISOLATION_VIOLATION") { $coHostSvcBlocked = $true } }'
            'if (-not $coHostSvcBlocked) { throw "FRESH_PS51_COHOST_SVC_NOT_BLOCKED" }'
            '[object[]]$resArr = @()'
            'if ($null -ne $res) { $resArr = @($res) }'
            'Write-Output ("HF2437_FRESH_PS51_OK_COUNT=" + $resArr.Length)'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($probeDryScriptPath, ($probeDryScriptBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        $probeDryAst = Test-SamAttScriptParamBlockAst -ScriptPath $probeDryScriptPath -ExpectedParameters @("BootstrapPath", "TargetRoot", "ForbiddenRoot") -RequireParamBlock -RequireAscii -FailureCode "HF2437_PROBE_AST_INVALID"
        Assert-Condition ($probeDryAst.Ok -and $probeDryAst.HasParamBlock -and $probeDryAst.ParseErrorCount -eq 0) "7i-19: probe_hf2437_dryrun_contract.ps1 must pass ParamBlock AST validation"

        $repoBootScript = Join-Path $PSScriptRoot "BootstrapRuntime.ps1"
        foreach ($bootCandidate in @(
            @{ Label = "7i-10 Repository BootstrapRuntime"; Path = $repoBootScript },
            @{ Label = "7i-11 CleanToolkit BootstrapRuntime"; Path = $cleanBootstrapPs1 }
        )) {
            $freshDryProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $probeDryScriptPath,
                "-BootstrapPath", $bootCandidate.Path,
                "-TargetRoot", $dryRootClean,
                "-ForbiddenRoot", (Join-Path $ciTemp "Procurement\App")
            ) -WorkingDirectory $ciTemp -FailureCode "FRESH_PS51_DRYRUN_PROBE_FAILED"
            Assert-Condition ($freshDryProc.ExitCode -eq 0 -and ($freshDryProc.StdOut -match "HF2437_FRESH_PS51_OK_COUNT=1")) "$($bootCandidate.Label) fresh PS 5.1 DryRun probe must return single object"
        }

        # 7i-12: Actual provisioning immediately after DryRun creates State\scanner_locks with S-1-5-20 ACL and returns single [PSCustomObject]
        $provAfterDry = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryRootClean -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -VerifyServiceIdentityProbe
        [object[]]$provAfterDryArr = @()
        if ($null -ne $provAfterDry) { $provAfterDryArr = @($provAfterDry) }
        Assert-Condition ($provAfterDryArr.Length -eq 1 -and ($provAfterDryArr[0] -is [PSCustomObject])) "7i-12: Provisioning after DryRun must return single [PSCustomObject]"
        [void](Assert-SamAttStateDirectoryResultContract -Result $provAfterDry -ExpectedDryRun $false -Context "7i-12 Provisioning" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2437_CONTRACT_FAILED")
        Assert-Condition ($provAfterDry.DirectoryStatus -ceq "CREATED" -and $provAfterDry.ServiceSid -ceq "S-1-5-20" -and $provAfterDry.ServiceWriteProbeStatus -ceq "NOT_VERIFIED" -and $provAfterDry.ServiceIdentityWriteVerified -eq $false) "7i-12: Provisioning must create State\scanner_locks cleanly and preserve honest ServiceWriteProbeStatus"

        # 7i-13: Repeated idempotent provisioning returns 1 [PSCustomObject] with ALREADY_EXISTS
        $provRepeat = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryRootClean -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService"
        [object[]]$provRepeatArr = @()
        if ($null -ne $provRepeat) { $provRepeatArr = @($provRepeat) }
        Assert-Condition ($provRepeatArr.Length -eq 1 -and $provRepeat.DirectoryStatus -ceq "ALREADY_EXISTS" -and $provRepeat.AclVerified -eq $true -and $provRepeat.WriteVerified -eq $true) "7i-13: Repeated provisioning must return single ALREADY_EXISTS object"

        # 7i-14: -SimulateAclVerificationFailure fails closed cleanly
        $simAclFailCaught = $false
        try {
            $null = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryRootClean -ServiceName "SamAttV2Standalone" -SimulateAclVerificationFailure
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED") { $simAclFailCaught = $true }
        }
        Assert-Condition $simAclFailCaught "7i-14: -SimulateAclVerificationFailure must fail closed with STATE_DIR_ACL_VERIFICATION_FAILED"

        # 7i-16: Application-only rollback succeeds after DryRun + provisioning while preserving State\scanner_locks & Config\.env
        $preDryRbMarkerHash = (Get-FileHash -LiteralPath $persistMarker -Algorithm SHA256).Hash
        & $cleanRbPs1 -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -DryRun -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0 -and ((Get-FileHash -LiteralPath $persistMarker -Algorithm SHA256).Hash -eq $preDryRbMarkerHash)) "7i-16: Rollback_Sam_Att.ps1 -DryRun must succeed without modifying State"
        & $cleanRbPs1 -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $prodLockDir -PathType Container) -and ((Get-FileHash -LiteralPath $persistMarker -Algorithm SHA256).Hash -eq $preDryRbMarkerHash)) "7i-16: Real Application-only Rollback after DryRun must preserve State\scanner_locks"

        # 7i-17: Missing dependency fail-closed verification on Test-SamAttServiceIdentityLockProbe (AST + SHA-256 + Probe + Direct DryRun)
        $tkMissingProbeFn = Join-Path $ciTemp "CleanToolkit_MissingProbeFn"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkMissingProbeFn -Mirror -IncludeApprovedConfigTemplates
        $probeMissingBoot = Join-Path $tkMissingProbeFn "scripts\BootstrapRuntime.ps1"
        $origCleanBootHash7i17 = (Get-FileHash -LiteralPath $cleanBootstrapPs1 -Algorithm SHA256).Hash.ToLowerInvariant()
        $origMissingBootHash7i17 = (Get-FileHash -LiteralPath $probeMissingBoot -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-Condition ($origCleanBootHash7i17 -eq $origMissingBootHash7i17) "7i-17: CleanToolkit and copied BootstrapRuntime.ps1 must start with identical SHA-256"

        $origMissingSrc = [System.IO.File]::ReadAllText($probeMissingBoot, [System.Text.UTF8Encoding]::new($false))
        $probeDefMatches = [regex]::Matches($origMissingSrc, '(?m)^function\s+Test-SamAttServiceIdentityLockProbe\b')
        Assert-Condition ($probeDefMatches.Count -eq 1) "7i-17: Original BootstrapRuntime.ps1 must define Test-SamAttServiceIdentityLockProbe exactly once (found $($probeDefMatches.Count))"

        $probeMissingSrc = $origMissingSrc -replace '(?m)^function\s+Test-SamAttServiceIdentityLockProbe\b', 'function Removed_SamAtt_Probe_ForTest'
        Assert-Condition ($probeMissingSrc -cne $origMissingSrc) "7i-17: Stripped dependency rename must alter BootstrapRuntime.ps1 source text"
        [System.IO.File]::WriteAllText($probeMissingBoot, $probeMissingSrc, [System.Text.UTF8Encoding]::new($false))

        $modMissingBootHash7i17 = (Get-FileHash -LiteralPath $probeMissingBoot -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-Condition ($modMissingBootHash7i17 -ne $origMissingBootHash7i17) "7i-17: Modified BootstrapRuntime.ps1 SHA-256 must differ from original"

        $modTokens7i17 = $null
        $modErrors7i17 = $null
        $modAst7i17 = [System.Management.Automation.Language.Parser]::ParseFile($probeMissingBoot, [ref]$modTokens7i17, [ref]$modErrors7i17)
        Assert-Condition ($modErrors7i17.Count -eq 0) "7i-17: Modified BootstrapRuntime.ps1 must parse cleanly with 0 AST errors"
        $modFnNames7i17 = @($modAst7i17.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { [string]$_.Name })
        Assert-Condition ($modFnNames7i17 -notcontains "Test-SamAttServiceIdentityLockProbe") "7i-17 AST: Test-SamAttServiceIdentityLockProbe definition must be absent from modified file"
        Assert-Condition ($modFnNames7i17 -contains "Removed_SamAtt_Probe_ForTest") "7i-17 AST: Removed_SamAtt_Probe_ForTest definition must be present in modified file"

        $unusedDryRoot7i17 = Join-Path $ciTemp "Hf2437_UnusedRoot_7i17"
        Assert-Condition (-not (Test-Path -LiteralPath $unusedDryRoot7i17)) "7i-17: Clean target root must not exist before stripped-dependency probe"
        $resMissingProbeFn = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $probeDryScriptPath,
            "-BootstrapPath", $probeMissingBoot,
            "-TargetRoot", $unusedDryRoot7i17,
            "-ForbiddenRoot", (Join-Path $ciTemp "Procurement\App")
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "MISSING_PROBE_FN_EXEC"

        $combined7i17 = (($resMissingProbeFn.StdOut + "`n" + $resMissingProbeFn.StdErr) | Out-String)
        $sanitized7i17 = Protect-SamAttLogText -Text ($combined7i17.Trim())
        Write-Host "[INFO] 7i-17 Diagnostics: Path='$probeMissingBoot', OrigSha256='$origMissingBootHash7i17', ModSha256='$modMissingBootHash7i17', AST=OK(0 errors), ExitCode=$($resMissingProbeFn.ExitCode), Output='$sanitized7i17'" -ForegroundColor Cyan

        Assert-Condition ($resMissingProbeFn.ExitCode -ne 0) "7i-17: Stripped dependency inside probe must fail closed with non-zero exit code (got $($resMissingProbeFn.ExitCode))"
        Assert-Condition ($combined7i17 -match "MANDATORY_DEPENDENCY_MISSING") "7i-17: Stripped dependency probe must report MANDATORY_DEPENDENCY_MISSING (got: $sanitized7i17)"
        Assert-Condition ($combined7i17 -match "Test-SamAttServiceIdentityLockProbe") "7i-17: Stripped dependency diagnostics must name Test-SamAttServiceIdentityLockProbe (got: $sanitized7i17)"
        Assert-Condition ($combined7i17 -notmatch "HF2437_FRESH_PS51_OK_COUNT") "7i-17: Stripped dependency probe must NEVER emit HF2437_FRESH_PS51_OK_COUNT"
        Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $unusedDryRoot7i17 "State"))) "7i-17: Stripped dependency probe must NOT create State directory"
        Assert-Condition (-not (Test-Path -LiteralPath $unusedDryRoot7i17)) "7i-17: Stripped dependency probe must leave unused target root untouched"
        $global:LASTEXITCODE = 0

        # 7i-17b: Direct Initialize-SamAttScannerStateDirectory -DryRun call (without external Assert wrapper) must also fail closed on stripped probe function
        $directNegProbePath = Join-Path $ciTemp "probe_hf2439_direct_init_neg.ps1"
        $directNegProbeBody = @(
            'param([string]$BootstrapPath, [string]$TargetRoot)'
            '$ErrorActionPreference = "Stop"'
            '. $BootstrapPath'
            '$res = Initialize-SamAttScannerStateDirectory -SamAttRoot $TargetRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun'
            'Write-Output "HF2439_DIRECT_UNEXPECTED_OK"'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($directNegProbePath, ($directNegProbeBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        [void](Test-SamAttScriptParamBlockAst -ScriptPath $directNegProbePath -ExpectedParameters @("BootstrapPath", "TargetRoot") -RequireParamBlock -RequireAscii -FailureCode "HF2439_DIRECT_PROBE_AST_INVALID")
        $resDirectMissing = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $directNegProbePath,
            "-BootstrapPath", $probeMissingBoot,
            "-TargetRoot", $unusedDryRoot7i17
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "DIRECT_MISSING_PROBE_FN_EXEC"
        $directCombined7i17 = (($resDirectMissing.StdOut + "`n" + $resDirectMissing.StdErr) | Out-String)
        Assert-Condition ($resDirectMissing.ExitCode -ne 0 -and ($directCombined7i17 -match "MANDATORY_DEPENDENCY_MISSING") -and ($directCombined7i17 -match "Test-SamAttServiceIdentityLockProbe") -and ($directCombined7i17 -notmatch "HF2439_DIRECT_UNEXPECTED_OK") -and (-not (Test-Path -LiteralPath (Join-Path $unusedDryRoot7i17 "State")))) "7i-17b: Direct Initialize-SamAttScannerStateDirectory -DryRun must fail closed with MANDATORY_DEPENDENCY_MISSING + Test-SamAttServiceIdentityLockProbe"
        $global:LASTEXITCODE = 0

        # 7i-18: Custom WinSW service account (LocalService -> S-1-5-19) in DryRun still creates zero State dir and emits 1 object
        $dryCustomWinSwRoot = Join-Path $ciTemp "Hf2437_DryCustomWinSw"
        New-Item -ItemType Directory -Path (Join-Path $dryCustomWinSwRoot "Service") -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $dryCustomWinSwRoot "Service\SamAttWinSwDry.xml"), "<service><id>SamAttWinSwDry</id><serviceaccount><domain>NT AUTHORITY</domain><user>LocalService</user></serviceaccount></service>`r`n", [System.Text.UTF8Encoding]::new($false))
        $dryCustomRes = Initialize-SamAttScannerStateDirectory -SamAttRoot $dryCustomWinSwRoot -ServiceName "SamAttWinSwDry" -DryRun
        [object[]]$dryCustomArr = @()
        if ($null -ne $dryCustomRes) { $dryCustomArr = @($dryCustomRes) }
        Assert-Condition ($dryCustomArr.Length -eq 1 -and $dryCustomRes.ServiceSid -ceq "S-1-5-19" -and $dryCustomRes.AclVerified -eq $false -and (-not (Test-Path -LiteralPath (Join-Path $dryCustomWinSwRoot "State")))) "7i-18: Custom WinSW DryRun must resolve S-1-5-19 without creating State"

        # 7i-20: Negative pipeline contamination check on Assert-SamAttStateDirectoryResultContract (synthetic 2-object array MUST fail)
        $contamRejected = $false
        try {
            $fakeLeak = [PSCustomObject]@{ Ok = $true; CandidatePath = $dryRootClean }
            [void](Assert-SamAttStateDirectoryResultContract -Result @($fakeLeak, $dryCleanRes) -ExpectedDryRun $true -Context "7i-20 Negative Contamination" -BootstrapPath $cleanBootstrapPs1 -FailureCode "DRYRUN_CONTRACT_VIOLATION")
        } catch {
            if ($_.Exception.Message -match "DRYRUN_CONTRACT_VIOLATION" -and $_.Exception.Message -match "ObjectCount=2") {
                $contamRejected = $true
            }
        }
        Assert-Condition $contamRejected "7i-20: Assert-SamAttStateDirectoryResultContract must fail closed on 2-object pipeline contamination"

        # 7j. HOTFIX #24.3.8 FINAL: Assert-SamAttStateDirectoryResultContract 20-Item PS 5.1 Validator Unit Test Matrix (7j-01 .. 7j-20)
        $validDryFixture = [PSCustomObject]@{
            Ok                           = $true
            DryRun                       = $true
            Status                       = "PLANNED"
            DirectoryStatus              = "PLANNED"
            AclStatus                    = "NOT_VERIFIED"
            AdminProbeStatus             = "PLANNED"
            ServiceWriteProbeStatus      = "NOT_VERIFIED"
            AclApplied                   = $false
            AclVerified                  = $false
            WriteVerified                = $false
            AdminWriteProbeVerified      = $false
            ServiceIdentityTokenMatched  = $false
            ServiceIdentityWriteVerified = $false
        }
        $validProvFixture = [PSCustomObject]@{
            Ok                      = $true
            DryRun                  = $false
            Status                  = "PROVISIONED"
            AclStatus               = $(if (Test-SamAttIsWindowsPlatform) { "VERIFIED" } else { "NOT_VERIFIED" })
            AdminProbeStatus        = "VERIFIED"
            AclApplied              = (Test-SamAttIsWindowsPlatform)
            AclVerified             = (Test-SamAttIsWindowsPlatform)
            WriteVerified           = $true
            AdminWriteProbeVerified = $true
        }
        $diagMessages = New-Object System.Collections.Generic.List[string]

        # 7j-01: $null rejected with ObjectCount=0
        $c01 = $false
        try { [void](Assert-SamAttStateDirectoryResultContract -Result $null -ExpectedDryRun $true -Context "7j-01" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=0\b") { $c01 = $true }
        }
        Assert-Condition $c01 "7j-01: $null input must fail with numeric ObjectCount=0"

        # 7j-02: @() empty array rejected with ObjectCount=0
        $c02 = $false
        try { [void](Assert-SamAttStateDirectoryResultContract -Result @() -ExpectedDryRun $true -Context "7j-02" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=0\b") { $c02 = $true }
        }
        Assert-Condition $c02 "7j-02: Empty array @() must fail with numeric ObjectCount=0"

        # 7j-03: Scalar [PSCustomObject] accepted
        $r7j03 = Assert-SamAttStateDirectoryResultContract -Result $validDryFixture -ExpectedDryRun $true -Context "7j-03" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX"
        Assert-Condition ($r7j03.Ok -and $r7j03.ObjectCount -eq 1 -and $r7j03.Mode -ceq "DRY_RUN") "7j-03: Scalar [PSCustomObject] must be accepted with ObjectCount=1"

        # 7j-04: 1-element [object[]] array accepted
        [object[]]$arr1DryFixture = @($validDryFixture)
        $r7j04 = Assert-SamAttStateDirectoryResultContract -Result $arr1DryFixture -ExpectedDryRun $true -Context "7j-04" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX"
        Assert-Condition ($r7j04.Ok -and $r7j04.ObjectCount -eq 1) "7j-04: 1-element array @([PSCustomObject]) must be accepted with ObjectCount=1"

        # 7j-05: 2-element array rejected with ObjectCount=2
        $c05 = $false
        try { [void](Assert-SamAttStateDirectoryResultContract -Result @($validDryFixture, $validDryFixture) -ExpectedDryRun $true -Context "7j-05" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=2\b") { $c05 = $true }
        }
        Assert-Condition $c05 "7j-05: 2-element array must fail with numeric ObjectCount=2"

        # 7j-06..7j-09: Non-PSCustomObject scalar types (string, bool, int, hashtable) rejected with ObjectCount=1
        foreach ($scalarNeg in @(
            @{ Id = "7j-06"; Val = "not_a_pscustomobject"; Desc = "[string]" },
            @{ Id = "7j-07"; Val = $true; Desc = "[bool]" },
            @{ Id = "7j-08"; Val = 12345; Desc = "[int]" },
            @{ Id = "7j-09"; Val = @{ Ok = $true; DryRun = $true; Status = "PLANNED" }; Desc = "[hashtable]" }
        )) {
            $caughtScalar = $false
            try { [void](Assert-SamAttStateDirectoryResultContract -Result $scalarNeg.Val -ExpectedDryRun $true -Context $scalarNeg.Id -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
                $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
                if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=1\b" -and $m -match "Expected single \[PSCustomObject\]") { $caughtScalar = $true }
            }
            Assert-Condition $caughtScalar "$($scalarNeg.Id): Non-PSCustomObject $($scalarNeg.Desc) must fail with numeric ObjectCount=1"
        }

        # 7j-10: Missing property rejected
        $c10 = $false
        $missingPropObj = [PSCustomObject]@{ Ok = $true; DryRun = $true }
        try { [void](Assert-SamAttStateDirectoryResultContract -Result $missingPropObj -ExpectedDryRun $true -Context "7j-10" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=1\b" -and $m -match "missing") { $c10 = $true }
        }
        Assert-Condition $c10 "7j-10: Object missing required DryRun properties must fail with diagnostic mismatch"

        # 7j-11: Wrong Boolean type ('false' string) rejected
        $c11 = $false
        $wrongBoolObj = $validDryFixture.PSObject.Copy(); $wrongBoolObj.AclVerified = "false"
        try { [void](Assert-SamAttStateDirectoryResultContract -Result $wrongBoolObj -ExpectedDryRun $true -Context "7j-11" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=1\b" -and $m -match "AclVerified") { $c11 = $true }
        }
        Assert-Condition $c11 "7j-11: Wrong bool type ('false' string) must fail strictly"

        # 7j-12: Invalid status string rejected
        $c12 = $false
        $wrongStatusObj = $validDryFixture.PSObject.Copy(); $wrongStatusObj.Status = "CREATED"
        try { [void](Assert-SamAttStateDirectoryResultContract -Result $wrongStatusObj -ExpectedDryRun $true -Context "7j-12" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=1\b" -and $m -match "Status") { $c12 = $true }
        }
        Assert-Condition $c12 "7j-12: Wrong status string ('CREATED' during DryRun) must fail strictly"

        # 7j-13 & 7j-14: Valid DryRun & Valid Provisioned contracts accepted
        $r7j13 = Assert-SamAttStateDirectoryResultContract -Result $validDryFixture -ExpectedDryRun $true -Context "7j-13" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX"
        $r7j14 = Assert-SamAttStateDirectoryResultContract -Result $validProvFixture -ExpectedDryRun $false -Context "7j-14" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX"
        Assert-Condition ($r7j13.Mode -ceq "DRY_RUN" -and $r7j13.ObjectCount -eq 1) "7j-13: Valid DryRun contract must return DRY_RUN ObjectCount=1"
        Assert-Condition ($r7j14.Mode -ceq "PROVISIONED" -and $r7j14.ObjectCount -eq 1) "7j-14: Valid Provisioned contract must return PROVISIONED ObjectCount=1"

        # 7j-15: Simulated uncaptured helper pipeline contamination rejected
        $c15 = $false
        $helperLeakObj = Assert-SamAttCoHostedIsolation -CandidatePath $dryRootClean
        try { [void](Assert-SamAttStateDirectoryResultContract -Result @($helperLeakObj, $validDryFixture) -ExpectedDryRun $true -Context "7j-15" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX") } catch {
            $m = [string]$_.Exception.Message; [void]$diagMessages.Add($m)
            if ($m -match "HF2438_MATRIX" -and $m -match "ObjectCount=2\b" -and $m -match "CandidatePath") { $c15 = $true }
        }
        Assert-Condition $c15 "7j-15: Simulated uncaptured helper pipeline leak must fail with ObjectCount=2"

        # 7j-16, 7j-17, 7j-18: Fresh PS 5.1 process execution across BOTH Repo and CleanToolkit BootstrapRuntime.ps1
        $matrixFreshRoot = Join-Path $ciTemp "Hf2438_MatrixDryRoot"
        New-Item -ItemType Directory -Path (Join-Path $matrixFreshRoot "App"), (Join-Path $matrixFreshRoot "Config") -Force | Out-Null
        foreach ($bootCandidate in @(
            @{ Id = "7j-16/17 Repo"; Path = $repoBootScript },
            @{ Id = "7j-18 CleanToolkit"; Path = $cleanBootstrapPs1 }
        )) {
            $mProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $probeDryScriptPath,
                "-BootstrapPath", $bootCandidate.Path,
                "-TargetRoot", $matrixFreshRoot,
                "-ForbiddenRoot", (Join-Path $ciTemp "Procurement\App")
            ) -WorkingDirectory $ciTemp -FailureCode "HF2438_FRESH_PS51_FAILED"
            Assert-Condition ($mProc.ExitCode -eq 0 -and ($mProc.StdOut -match "HF2437_FRESH_PS51_OK_COUNT=1")) "$($bootCandidate.Id): Fresh PS 5.1 validator gate failed"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $matrixFreshRoot "State"))) "$($bootCandidate.Id): Fresh PS 5.1 DryRun must not create State"
        }

        # 7j-19: 10x repeated DryRun validation
        for ($mIter = 1; $mIter -le 10; $mIter++) {
            $mDry = Initialize-SamAttScannerStateDirectory -SamAttRoot $matrixFreshRoot -ServiceName "SamAttV2Standalone" -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
            $mVal = Assert-SamAttStateDirectoryResultContract -Result $mDry -ExpectedDryRun $true -Context "7j-19 #$mIter" -BootstrapPath $cleanBootstrapPs1 -FailureCode "HF2438_MATRIX"
            Assert-Condition ($mVal.ObjectCount -eq 1 -and (-not (Test-Path -LiteralPath (Join-Path $matrixFreshRoot "State")))) "7j-19: Loop #$mIter must pass validator with ObjectCount=1 and no State dir"
        }

        # 7j-20: Every failure diagnostic matches numeric ObjectCount=(\d+) and never empty 'ObjectCount='
        Assert-Condition ($diagMessages.Count -ge 10) "7j-20: Expected >= 10 negative diagnostic messages recorded"
        foreach ($dMsg in $diagMessages) {
            Assert-Condition ($dMsg -match 'ObjectCount=(\d+)' -and ($dMsg -notmatch 'ObjectCount=(?:\s|\[|$)')) "7j-20: Diagnostic message must always contain numeric ObjectCount=(\d+): $dMsg"
        }

        # 7k. HOTFIX #24.3.10 FINAL: PowerShell 5.1 Expected Negative Test Exit Code Isolation & CI Completion Contract (7k-01 .. 7k-12)
        $hf24310ChildPath = Join-Path $ciTemp "probe_hf24310_child.ps1"
        $hf24310ChildBody = @(
            'param([string]$CaseMode = "ExpectedFail")'
            '$ErrorActionPreference = "Stop"'
            'switch ($CaseMode) {'
            '    "PositiveOk" { Write-Output "HF24310_CHILD_OK"; exit 0 }'
            '    "ExpectedFail" { Write-Output "MANDATORY_DEPENDENCY_MISSING: Test-SamAttServiceIdentityLockProbe"; exit 4 }'
            '    "WrongErrorCode" { Write-Output "OTHER_ERROR_CODE: Test-SamAttServiceIdentityLockProbe"; exit 4 }'
            '    "MissingMessage" { Write-Output "MANDATORY_DEPENDENCY_MISSING: WrongFn"; exit 4 }'
            '    "UnexpectedSuccess" { Write-Output "HF2437_FRESH_PS51_OK_COUNT=1"; exit 0 }'
            '    default { throw "UNKNOWN_CASE_MODE" }'
            '}'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($hf24310ChildPath, ($hf24310ChildBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        [void](Test-SamAttScriptParamBlockAst -ScriptPath $hf24310ChildPath -ExpectedParameters @("CaseMode") -RequireParamBlock -RequireAscii -FailureCode "HF24310_CHILD_AST_INVALID")

        $hf24310ParentPath = Join-Path $ciTemp "probe_hf24310_parent.ps1"
        $hf24310ParentBody = @(
            'param([string]$BootstrapPath, [string]$ChildPath, [string]$WorkDir, [string]$Scenario)'
            '$ErrorActionPreference = "Stop"'
            '. $BootstrapPath'
            '$psExe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"'
            '$ghaTail = { if ((Test-Path -LiteralPath variable:\LASTEXITCODE)) { exit $LASTEXITCODE } }'
            '$allPassed = $false'
            '$caseTmp = Join-Path $WorkDir ("hf24310_case_" + $Scenario + "_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))'
            'New-Item -ItemType Directory -Path $caseTmp -Force | Out-Null'
            'try {'
            '    switch ($Scenario) {'
            '        "7k-01-Positive" {'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "PositiveOk") -WorkingDirectory $WorkDir -FailureCode "K01_EXEC"'
            '            if ($r.ExitCode -ne 0 -or $LASTEXITCODE -ne 0 -or ($r.StdOut -notmatch "HF24310_CHILD_OK")) { throw "K01_FAIL" }'
            '            $allPassed = $true'
            '        }'
            '        "7k-02-UnexpectedFailFatal" {'
            '            [void](Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "ExpectedFail") -WorkingDirectory $WorkDir -FailureCode "K02_UNEXPECTED_FATAL")'
            '            $allPassed = $true'
            '        }'
            '        "7k-03-12-UnisolatedGhaBug" {'
            '            $pre = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "ExpectedFail") -WorkingDirectory $WorkDir -AllowNonZeroExit -FailureCode "K03_EXEC"'
            '            $post = [int]$LASTEXITCODE'
            '            if ($r.ExitCode -eq 0 -or ($r.StdOut -notmatch "MANDATORY_DEPENDENCY_MISSING")) { throw "K03_ASSERT_FAIL" }'
            '            Write-Output ("TRACE_UNISOLATED=" + $pre + ":" + $r.ExitCode + ":" + $post)'
            '            & $ghaTail'
            '        }'
            '        "7k-04-12-IsolatedGhaOk" {'
            '            $pre = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "ExpectedFail") -WorkingDirectory $WorkDir -AllowNonZeroExit -FailureCode "K04_EXEC"'
            '            $postInvoke = [int]$LASTEXITCODE'
            '            $childExit = [int]$r.ExitCode'
            '            if ($childExit -eq 0 -or $postInvoke -ne $childExit -or ($r.StdOut -notmatch "MANDATORY_DEPENDENCY_MISSING") -or ($r.StdOut -notmatch "Test-SamAttServiceIdentityLockProbe") -or ($r.StdOut -match "HF2437_FRESH_PS51_OK_COUNT")) { throw "K04_ASSERT_FAIL" }'
            '            $global:LASTEXITCODE = 0'
            '            $postAssert = [int]$LASTEXITCODE'
            '            Write-Output ("TRACE_ISOLATED=" + $pre + ":" + $childExit + ":" + $postInvoke + ":" + $postAssert)'
            '            $allPassed = $true'
            '        }'
            '        "7k-05-WrongErrorCode" {'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "WrongErrorCode") -WorkingDirectory $WorkDir -AllowNonZeroExit -FailureCode "K05_EXEC"'
            '            if ($r.ExitCode -eq 0 -or ($r.StdOut -notmatch "MANDATORY_DEPENDENCY_MISSING")) { throw "K05_WRONG_ERROR_CODE" }'
            '            $global:LASTEXITCODE = 0; $allPassed = $true'
            '        }'
            '        "7k-06-MissingMessage" {'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "MissingMessage") -WorkingDirectory $WorkDir -AllowNonZeroExit -FailureCode "K06_EXEC"'
            '            if ($r.ExitCode -eq 0 -or ($r.StdOut -notmatch "MANDATORY_DEPENDENCY_MISSING") -or ($r.StdOut -notmatch "Test-SamAttServiceIdentityLockProbe")) { throw "K06_MISSING_MSG" }'
            '            $global:LASTEXITCODE = 0; $allPassed = $true'
            '        }'
            '        "7k-07-UnexpectedSuccess" {'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "UnexpectedSuccess") -WorkingDirectory $WorkDir -AllowNonZeroExit -FailureCode "K07_EXEC"'
            '            if ($r.ExitCode -eq 0 -or ($r.StdOut -match "HF2437_FRESH_PS51_OK_COUNT")) { throw "K07_UNEXPECTED_SUCCESS" }'
            '            $global:LASTEXITCODE = 0; $allPassed = $true'
            '        }'
            '        "7k-08-FailedPositive" {'
            '            $r = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "PositiveOk") -WorkingDirectory $WorkDir -FailureCode "K08_EXEC"'
            '            if ($true) { throw "K08_POSITIVE_ASSERT_FAILED" }'
            '            $allPassed = $true'
            '        }'
            '        "7k-09a-CleanupFailAfterPass" {'
            '            $allPassed = $true'
            '        }'
            '        "7k-09b-CleanupFailAfterTestFail" {'
            '            throw "K09_PRIMARY_FAILURE"'
            '        }'
            '    }'
            '} finally {'
            '    try {'
            '        if ($Scenario -eq "7k-09a-CleanupFailAfterPass" -or $Scenario -eq "7k-09b-CleanupFailAfterTestFail") {'
            '            throw "SIMULATED_CLEANUP_IO_ERROR"'
            '        }'
            '        if (Test-Path -LiteralPath $caseTmp) { Remove-Item -LiteralPath $caseTmp -Recurse -Force -ErrorAction Stop }'
            '    } catch {'
            '        if ($allPassed) { throw ("K09_CLEANUP_FAILED: " + $_.Exception.Message) } else { Write-Warning ("K09_CLEANUP_WARN: " + $_.Exception.Message) }'
            '    }'
            '}'
            'if (-not $allPassed -or ($LASTEXITCODE -ne 0)) { throw "K_COMPLETION_VIOLATED" }'
            'Write-Output "K_PARENT_OK=1"'
            'exit 0'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($hf24310ParentPath, ($hf24310ParentBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        [void](Test-SamAttScriptParamBlockAst -ScriptPath $hf24310ParentPath -ExpectedParameters @("BootstrapPath", "ChildPath", "WorkDir", "Scenario") -RequireParamBlock -RequireAscii -FailureCode "HF24310_PARENT_AST_INVALID")

        foreach ($kCase in @(
            @{ Scenario = "7k-01-Positive"; ExactExit = 0; Match = "K_PARENT_OK=1"; NotMatch = "" },
            @{ Scenario = "7k-02-UnexpectedFailFatal"; ExactExit = -1; Match = "K02_UNEXPECTED_FATAL"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-03-12-UnisolatedGhaBug"; ExactExit = 4; Match = "TRACE_UNISOLATED=0:4:4"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-04-12-IsolatedGhaOk"; ExactExit = 0; Match = "TRACE_ISOLATED=0:4:4:0"; NotMatch = "" },
            @{ Scenario = "7k-05-WrongErrorCode"; ExactExit = -1; Match = "K05_WRONG_ERROR_CODE"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-06-MissingMessage"; ExactExit = -1; Match = "K06_MISSING_MSG"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-07-UnexpectedSuccess"; ExactExit = -1; Match = "K07_UNEXPECTED_SUCCESS"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-08-FailedPositive"; ExactExit = -1; Match = "K08_POSITIVE_ASSERT_FAILED"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-09a-CleanupFailAfterPass"; ExactExit = -1; Match = "K09_CLEANUP_FAILED"; NotMatch = "K_PARENT_OK=1" },
            @{ Scenario = "7k-09b-CleanupFailAfterTestFail"; ExactExit = -1; Match = "K09_PRIMARY_FAILURE"; NotMatch = "K09_CLEANUP_FAILED" }
        )) {
            $kRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $hf24310ParentPath,
                "-BootstrapPath", $cleanBootstrapPs1,
                "-ChildPath", $hf24310ChildPath,
                "-WorkDir", $ciTemp,
                "-Scenario", $kCase.Scenario
            ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "HF24310_MATRIX_EXEC"
            $kCombined = ($kRes.StdOut + "`n" + $kRes.StdErr)
            if ($kCase.ExactExit -ge 0) {
                Assert-Condition ($kRes.ExitCode -eq $kCase.ExactExit) "$($kCase.Scenario): Expected exact exit code $($kCase.ExactExit), got $($kRes.ExitCode): $kCombined"
            } else {
                Assert-Condition ($kRes.ExitCode -ne 0) "$($kCase.Scenario): Expected non-zero exit code, got 0: $kCombined"
            }
            if (-not [string]::IsNullOrWhiteSpace($kCase.Match)) {
                Assert-Condition ($kCombined -match [regex]::Escape($kCase.Match)) "$($kCase.Scenario): Missing expected output '$($kCase.Match)': $kCombined"
            }
            if (-not [string]::IsNullOrWhiteSpace($kCase.NotMatch)) {
                Assert-Condition ($kCombined -notmatch [regex]::Escape($kCase.NotMatch)) "$($kCase.Scenario): Unexpected output '$($kCase.NotMatch)': $kCombined"
            }
            $global:LASTEXITCODE = 0
        }

        # 7k-10, 7k-11, 7k-12: Execute ACTUAL Early Gate script extracted from .github/workflows/ci.yml in fresh PS 5.1 under GHA LASTEXITCODE tail
        $ciYmlPath = Join-Path $WorkspaceRoot ".github\workflows\ci.yml"
        Assert-Condition (Test-Path -LiteralPath $ciYmlPath -PathType Leaf) "7k-10: Missing .github\workflows\ci.yml in WorkspaceRoot"
        $ciLines = [System.IO.File]::ReadAllLines($ciYmlPath, [System.Text.UTF8Encoding]::new($false))
        $egStart = -1
        $egEnd = -1
        for ($li = 0; $li -lt $ciLines.Length; $li++) {
            if ($egStart -lt 0 -and $ciLines[$li] -match '^\s*-\s*name:\s*Early Gate') {
                for ($lj = $li + 1; $lj -lt $ciLines.Length; $lj++) {
                    if ($ciLines[$lj] -match '^\s*run:\s*\|\s*$') { $egStart = $lj + 1; break }
                }
            } elseif ($egStart -ge 0 -and $ciLines[$li] -match '^\s*-\s*name:\s*Set up Production Node\.js') {
                $egEnd = $li - 1
                break
            }
        }
        Assert-Condition ($egStart -gt 0 -and $egEnd -gt $egStart) "7k-10: Must extract Early Gate script body from ci.yml"
        $egBodyLines = New-Object System.Collections.Generic.List[string]
        for ($li = $egStart; $li -le $egEnd; $li++) {
            $rawL = $ciLines[$li]
            if ($rawL.Length -ge 10 -and $rawL.StartsWith("          ")) {
                [void]$egBodyLines.Add($rawL.Substring(10))
            } elseif ([string]::IsNullOrWhiteSpace($rawL)) {
                [void]$egBodyLines.Add("")
            }
        }
        $egExtractedBody = ($egBodyLines -join "`r`n")
        $egExtractedBodyGhaTail = ($egExtractedBody -replace '(?m)^exit 0\s*$', 'if ((Test-Path -LiteralPath variable:\LASTEXITCODE)) { exit $LASTEXITCODE }')
        $egIntactPath = Join-Path $ciTemp "probe_hf24310_actual_early_gate.ps1"
        [System.IO.File]::WriteAllText($egIntactPath, ($egExtractedBodyGhaTail + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        $egIntactRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $egIntactPath
        ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "HF24310_EARLY_GATE_INTACT_EXEC"
        $egIntactOut = ($egIntactRes.StdOut + "`n" + $egIntactRes.StdErr)
        Assert-Condition ($egIntactRes.ExitCode -eq 0 -and ($egIntactOut -match "EARLY_GATE|Early Gate") -and ($egIntactOut -match "LASTEXITCODE=0")) "7k-10: Complete extracted Early Gate must exit 0 with LASTEXITCODE=0 under GHA shell tail (exit=$($egIntactRes.ExitCode)): $egIntactOut"

        # 7k-11: Intentionally broken Early Gate (missing assertion / tampered check) MUST return non-zero
        $egBrokenBody = $egExtractedBody.Replace('$rScalar.ObjectCount -ne 1', '$rScalar.ObjectCount -ne 999')
        Assert-Condition ($egBrokenBody -cne $egExtractedBody) "7k-11: Intentional Early Gate mutation must alter script"
        $egBrokenPath = Join-Path $ciTemp "probe_hf24310_broken_early_gate.ps1"
        [System.IO.File]::WriteAllText($egBrokenPath, ($egBrokenBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        $egBrokenRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $egBrokenPath
        ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "HF24310_EARLY_GATE_BROKEN_EXEC"
        Assert-Condition ($egBrokenRes.ExitCode -ne 0) "7k-11: Intentionally broken Early Gate must exit non-zero (got $($egBrokenRes.ExitCode))"
        $global:LASTEXITCODE = 0

        Write-Host "[PASS] Test 7/7: Full Windows Upgrade Pipeline, Backup/Rollback Nested Parity, Fresh PS 5.1 CleanToolkit, Missing Dependency Fail-Closed, HOTFIX #24.3.4 SID ACL, HOTFIX #24.3.7 DryRun Contract (7i-01..7i-20), HOTFIX #24.3.8 Validator Matrix (7j-01..7j-20) & HOTFIX #24.3.10 Negative Exit Isolation (7k-01..7k-12) Verified!" -ForegroundColor Green

        Write-Host "=== [Win CI Upgrade Test 8/8] Windows ESM file:/// URI Conversion (Spaces, Unicode, #, %) & Node Runtime Consistency (P0-08/P0-09) ===" -ForegroundColor Cyan
        # 8a. Drive-letter tsx loader URI format & real Node --import execution
        $wsUriCheck = ConvertTo-SamAttNodeFileUri -Path $wsTsxLoader
        Assert-Condition ($wsUriCheck.StartsWith("file:///")) "Drive-letter loader path must convert to file:/// URI (got: $wsUriCheck)"

        # 8b. Special-character path (spaces, Unicode Thai, #, %) real Node.js --import execution
        $thaiLabel = ([string][char]0x0E17) + ([string][char]0x0E14) + ([string][char]0x0E2A) + ([string][char]0x0E2D) + ([string][char]0x0E1A)
        $specialDir = Join-Path $ciTemp "esm uri space\$thaiLabel\hash#dir\pct%20dir"
        New-Item -ItemType Directory -Path $specialDir -Force | Out-Null
        $specialLoader = Join-Path $specialDir "preload#100%.mjs"
        Set-Content -LiteralPath $specialLoader -Value "globalThis.__samAttEsmPreloadOk = 'OK_SPECIAL_URI';" -Encoding ASCII
        $specialUri = ConvertTo-SamAttNodeFileUri -Path $specialLoader
        Assert-Condition ($specialUri.StartsWith("file:///")) "Special path URI must start with file:///"
        Assert-Condition ($specialUri.Contains("%23") -and $specialUri.Contains("%2520")) "Special path URI must percent-encode # and %"
        $esmExecRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $specialUri, "-e", "process.stdout.write(String(globalThis.__samAttEsmPreloadOk || 'MISSING'));") -WorkingDirectory $WorkspaceRoot -FailureCode "WIN_ESM_SPECIAL_URI_EXEC_FAILED"
        Assert-Condition ($esmExecRes.StdOut -eq "OK_SPECIAL_URI") "Node.js --import must load module across space, Unicode, #, and % path segments"

        # 8c. Missing module file must fail closed
        $missingUriRejected = $false
        try {
            [void](ConvertTo-SamAttNodeFileUri -Path (Join-Path $ciTemp "missing_loader_dir\loader.mjs"))
        } catch {
            if ($_.Exception.Message -match "NODE_IMPORT_FILE_NOT_FOUND") {
                $missingUriRejected = $true
            }
        }
        Assert-Condition $missingUriRejected "ConvertTo-SamAttNodeFileUri must fail closed when target loader file is missing"

        # 8d. Node.js runtime precedence: PATH (actions/setup-node) over C:\Program Files\nodejs\node.exe, plus explicit override & fail-closed checks
        $nodePathEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_EXECUTABLE_PATH", "PATH")
        $decoyBinDir     = Join-Path $ciTemp "decoy_node_bin"
        New-Item -ItemType Directory -Path $decoyBinDir -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $decoyBinDir "node.exe") -Value "DECOY_NOT_EXECUTABLE" -Encoding ASCII
        try {
            $origPathVal = [System.Environment]::GetEnvironmentVariable("PATH", "Process")
            Remove-Item Env:NODE_EXECUTABLE_PATH -ErrorAction SilentlyContinue
            $pathResolved = Resolve-SamAttNodeRuntime
            Assert-Condition ([string]::Equals($pathResolved.NodeExe, $nodeInfo.NodeExe, [System.StringComparison]::OrdinalIgnoreCase)) "Default Resolve-SamAttNodeRuntime must pick active PATH Node ($($nodeInfo.NodeExe)), not stale Program Files (picked: $($pathResolved.NodeExe))"
            if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) {
                Assert-Condition ($pathResolved.NodeVersion -eq $ExpectedNodeVersion) "Default PATH NodeVersion must equal ExpectedNodeVersion '$ExpectedNodeVersion' (got '$($pathResolved.NodeVersion)')"
            }

            # ExplicitPath must take precedence even when decoy node.exe is first in PATH
            $env:PATH = "$decoyBinDir;$origPathVal"
            $explicitResolved = Resolve-SamAttNodeRuntime -ExplicitPath $nodeInfo.NodeExe
            Assert-Condition ([string]::Equals($explicitResolved.NodeExe, $nodeInfo.NodeExe, [System.StringComparison]::OrdinalIgnoreCase)) "Explicit -ExplicitPath must take precedence over decoy PATH"
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $nodePathEnvSnap
        }

        $missingNodeRejected = $false
        try {
            [void](Resolve-SamAttNodeRuntime -ExplicitPath (Join-Path $ciTemp "nonexistent\node.exe"))
        } catch {
            if ($_.Exception.Message -match "NODE_EXECUTABLE_NOT_FOUND") {
                $missingNodeRejected = $true
            }
        }
        Assert-Condition $missingNodeRejected "Resolve-SamAttNodeRuntime must fail closed when -ExplicitPath does not exist"

        $mismatchVersionRejected = $false
        try {
            [void](Resolve-SamAttNodeRuntime -ExplicitPath $nodeInfo.NodeExe -ExpectedVersion "v99.0.0")
        } catch {
            if ($_.Exception.Message -match "NODE_VERSION_MISMATCH") {
                $mismatchVersionRejected = $true
            }
        }
        Assert-Condition $mismatchVersionRejected "Resolve-SamAttNodeRuntime must fail closed when NodeVersion mismatches ExpectedVersion"

        Write-Host "[PASS] Test 8/8: Windows ESM file:/// URI Conversion & Node Runtime Consistency Verified!" -ForegroundColor Green

        Write-Host "=== [Win CI Upgrade Test 9/9] Production Test Environment Isolation Outside os.tmpdir() Under Polluted Production Shell (P0-01 to P0-04) ===" -ForegroundColor Cyan
        $nodeTmpRoot = Get-SamAttNodeTempRoot -NodeExe $nodeInfo.NodeExe
        $tmpPrefix   = $nodeTmpRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar

        $extBaseCandidates = @(
            (Split-Path -Parent $WorkspaceRoot),
            ([System.IO.Path]::GetPathRoot($WorkspaceRoot))
        )
        $extParentDir = ""
        foreach ($candBase in $extBaseCandidates) {
            if ([string]::IsNullOrWhiteSpace($candBase) -or -not (Test-Path -LiteralPath $candBase -PathType Container)) { continue }
            $fullCand = [System.IO.Path]::GetFullPath($candBase).TrimEnd('\', '/')
            if (-not $fullCand.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and -not [string]::Equals($fullCand, $nodeTmpRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                $extParentDir = $fullCand
                break
            }
        }
        Assert-Condition (-not [string]::IsNullOrWhiteSpace($extParentDir)) "Failed to resolve external test directory outside os.tmpdir() '$nodeTmpRoot'"

        $extRoot        = [System.IO.Path]::GetFullPath((Join-Path $extParentDir ("sam_att_ext_isolation_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))))
        Assert-Condition (-not $extRoot.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "External root '$extRoot' must reside strictly outside os.tmpdir() '$nodeTmpRoot'"

        Assert-CiAncestryProofUnchanged -StageLabel "BeforeTest9ExtendedIsolation"
        $sentinelFile   = Join-Path $nodeTmpRoot ("sam_att_unrelated_sentinel_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".txt")
        $envNamesToTrack = Resolve-SamAttDistinctEnvVarNames -Names @(
            "NODE_ENV", "SAM_ATT_TEST_ISOLATION", "SAM_ATT_DB_ENGINE", "SAM_ATT_DATA_MODE",
            "SAM_ATT_DB_HOST", "SAM_ATT_DB_PORT", "SAM_ATT_DB_NAME", "SAM_ATT_DB_USER", "SAM_ATT_DB_PASSWORD",
            "SAM_ATT_ENV_PATH", "SAM_ATT_SQLITE_PATH", "HOSOFFICE_DB_HOST", "HOSOFFICE_DB_PASSWORD",
            "JWT_SECRET", "SAM_ATT_ANCESTRY_PROOF_SECRET",
            "SAM_ATT_ROOT", "GITHUB_TOKEN", "SAM_ATT_APPROVED_RELEASES_FILE",
            "SAM_ATT_UNRELATED_CI_MARKER", "SAM_ATT_ABSENT_CI_VAR", "Sam_Att_Case_Test", "SAM_ATT_CASE_TEST",
            "npm_config_omit", "NPM_CONFIG_OMIT"
        )
        $origRunnerEnvSnap = Save-SamAttProcessEnvSnapshot -Names $envNamesToTrack
        $test9BodyPassed = $false

        try {
            [System.IO.File]::WriteAllText($sentinelFile, "DO_NOT_DELETE_UNRELATED_TMP_FILE`r`n", [System.Text.UTF8Encoding]::new($false))

            $extProdRoot    = Join-Path $extRoot "WebApps\Sam_Att"
            $extProdApp     = Join-Path $extProdRoot "App"
            $extProdCfg     = Join-Path $extProdRoot "Config"
            $extProdCerts   = Join-Path $extProdRoot "Certs"
            $extDeploy      = Join-Path $extRoot "Deployments"
            $extArtifacts   = Join-Path $extDeploy "artifacts"
            $extCfgEnv      = Join-Path $extProdCfg ".env"
            $extPreSqlite   = (Join-Path $extRoot "ext_prod_preflight.sqlite").Replace('\', '/')
            New-Item -ItemType Directory -Path $extProdApp, $extProdCfg, $extProdCerts, $extArtifacts -Force | Out-Null

            # Copy clean release zip + failing Stage 4b test zip into external artifacts outside os.tmpdir() with per-release metadata sidecars
            $extOkZip = Join-Path $extArtifacts "rel-ext-ok.zip"
            Copy-Item -LiteralPath $releaseZip -Destination $extOkZip -Force
            $extOkZipSha = (Get-FileHash -LiteralPath $extOkZip -Algorithm SHA256).Hash.ToLowerInvariant()
            [System.IO.File]::WriteAllText("$extOkZip.sha256", ("{0}  rel-ext-ok.zip`r`n" -f $extOkZipSha), [System.Text.UTF8Encoding]::new($false))
            $extOkProv = [ordered]@{
                schemaVersion        = 1
                artifactRole         = "CI_UPGRADE_HARNESS_FIXTURE"
                commitSha            = $targetCommit
                sourceCommitSha      = $targetCommit
                releaseTag           = "v2.0.0-ext"
                releasePackageSha256 = $extOkZipSha
                archiveSha256        = $extOkZipSha
            }
            $extOkProvJson = ($extOkProv | ConvertTo-Json -Depth 5).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
            [System.IO.File]::WriteAllText((Join-Path $extArtifacts "rel-ext-ok_build-provenance.json"), $extOkProvJson, (New-Object System.Text.UTF8Encoding($false)))
            if (Test-Path -LiteralPath $fixtureScManPath -PathType Leaf) {
                $extOkScManDst = Join-Path $extArtifacts "rel-ext-ok_ScannerTimeCli.manifest.json"
                Copy-Item -LiteralPath $fixtureScManPath -Destination $extOkScManDst -Force
                $extOkScBytes = [System.IO.File]::ReadAllBytes($extOkScManDst)
                Assert-Condition (-not ($extOkScBytes -contains 13)) "rel-ext-ok_ScannerTimeCli.manifest.json must contain zero CR (0x0D) bytes"
                Assert-Condition (((Get-FileHash -LiteralPath $extOkScManDst -Algorithm SHA256).Hash.ToLowerInvariant()) -eq $fixtureScSha256) "rel-ext-ok_ScannerTimeCli.manifest.json must match packaged manifest byte-for-byte"
            }

            $failToolkitDir = Join-Path $extRoot "FailStageToolkit"
            Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $failToolkitDir -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates
            $failPkgObj = (Get-Content -LiteralPath (Join-Path $failToolkitDir "package.json") -Raw -Encoding UTF8) | ConvertFrom-Json
            $failPkgObj.scripts.test = "node -e `"console.error('INTENTIONAL_STAGE_4B_FAILURE'); process.exit(1);`""
            $failPkgJson = ($failPkgObj | ConvertTo-Json -Depth 10).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
            [System.IO.File]::WriteAllText((Join-Path $failToolkitDir "package.json"), $failPkgJson, (New-Object System.Text.UTF8Encoding($false)))
            $extFailZip = Join-Path $extArtifacts "rel-ext-fail.zip"
            [System.IO.Compression.ZipFile]::CreateFromDirectory($failToolkitDir, $extFailZip)
            $extFailZipSha = (Get-FileHash -LiteralPath $extFailZip -Algorithm SHA256).Hash.ToLowerInvariant()
            [System.IO.File]::WriteAllText("$extFailZip.sha256", ("{0}  rel-ext-fail.zip`n" -f $extFailZipSha), (New-Object System.Text.UTF8Encoding($false)))
            $extFailProv = [ordered]@{
                schemaVersion        = 1
                artifactRole         = "CI_UPGRADE_HARNESS_FIXTURE"
                commitSha            = $targetCommit
                sourceCommitSha      = $targetCommit
                releaseTag           = "v2.0.0-ext-fail"
                releasePackageSha256 = $extFailZipSha
                archiveSha256        = $extFailZipSha
            }
            $extFailProvJson = ($extFailProv | ConvertTo-Json -Depth 5).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"
            [System.IO.File]::WriteAllText((Join-Path $extArtifacts "rel-ext-fail_build-provenance.json"), $extFailProvJson, (New-Object System.Text.UTF8Encoding($false)))
            $failScManPath = Join-Path $failToolkitDir "ScannerReader\ScannerTimeCli.manifest.json"
            if (Test-Path -LiteralPath $failScManPath -PathType Leaf) {
                Copy-Item -LiteralPath $failScManPath -Destination (Join-Path $extArtifacts "rel-ext-fail_ScannerTimeCli.manifest.json") -Force
            }

            $extPolicyPath = Join-Path $extDeploy "approved-releases.json"
            $extPolicyObj = [ordered]@{
                schemaVersion     = 1
                autoUpdate        = $false
                allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
                allowedBranch     = "main"
                updatedAt         = "2026-11-30T00:00:00.000Z"
                approvedReleases  = @(
                    [ordered]@{
                        id               = "rel-ext-ok"
                        version          = "2.0.0"
                        releaseTag       = "v2.0.0-ext"
                        commitSha        = $targetCommit
                        artifactSha256   = $extOkZipSha
                        minSchemaVersion = "006"
                        publishedAt      = "2026-11-30T00:00:00.000Z"
                        provenance       = "github-actions:ci-ext-isolation"
                        notesThai        = "External Non-Temp Isolation Test"
                        rollbackAllowed  = $true
                    },
                    [ordered]@{
                        id               = "rel-ext-fail"
                        version          = "2.0.0"
                        releaseTag       = "v2.0.0-ext-fail"
                        commitSha        = $targetCommit
                        artifactSha256   = $extFailZipSha
                        minSchemaVersion = "006"
                        publishedAt      = "2026-11-30T00:00:00.000Z"
                        provenance       = "github-actions:ci-ext-fail-test"
                        notesThai        = "Simulated Stage 4b Failure Test"
                        rollbackAllowed  = $true
                    }
                )
            }
            [System.IO.File]::WriteAllText($extPolicyPath, (($extPolicyObj | ConvertTo-Json -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))

            # Pre-seed external production Config\.env & SQLite DB outside os.tmpdir()
            @(
                "NODE_ENV=development",
                "SAM_ATT_DB_ENGINE=sqlite_sandbox",
                "SAM_ATT_DATA_MODE=DEMO",
                "SAM_ATT_SQLITE_PATH=$extPreSqlite",
                'JWT_SECRET="ext_ci_upgrade_test_signing_secret_32_bytes_ok"',
                'SAM_ATT_DB_PASSWORD="Ext#Protected$Password2026"'
            ) -join "`r`n" | Set-Content -Path $extCfgEnv -Encoding ASCII

            $extDbInitSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
            try {
                $env:SAM_ATT_ENV_PATH = $extCfgEnv
                Remove-Item Env:NODE_ENV, Env:SAM_ATT_DB_ENGINE, Env:SAM_ATT_SQLITE_PATH, Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue
                [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $wsTsxLoaderUri, "backend/src/database/cli-migrate.ts") -WorkingDirectory $WorkspaceRoot -FailureCode "CI_EXT_DB_INIT_FAILED")
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $extDbInitSnap
            }

            $extAncestryProofPath = Join-Path $extRoot "ext_ancestry_proof.json"
            [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @(
                "--import", $wsTsxLoaderUri,
                "backend/src/modules/deployment/cli-stage.ts",
                "create-ancestry-proof",
                "--policy", $extPolicyPath,
                "--installed-commit", $installedCommit,
                "--target-commit", $targetCommit,
                "--git-repo-dir", $ciHistoryRepo,
                "--env-file", $extCfgEnv,
                "--no-github-compare",
                "--out", $extAncestryProofPath
            ) -WorkingDirectory $WorkspaceRoot -FailureCode "CI_EXT_ANCESTRY_PROOF_CREATE_FAILED")

            Set-Content -Path (Join-Path $extProdApp "package.json") -Value '{"name":"sam-att-v2-standalone","version":"1.9.9"}' -Encoding ASCII
            Set-Content -Path (Join-Path $extProdApp "server.ts") -Value '// active app baseline' -Encoding ASCII
            [System.IO.File]::WriteAllText((Join-Path $extProdApp "release-manifest.json"), ('{"commitSha":"' + $installedCommit + '","version":"1.9.9"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))

            $extEnvPreHash     = (Get-FileHash -LiteralPath $extCfgEnv -Algorithm SHA256).Hash
            $extAppPkgPreHash  = (Get-FileHash -LiteralPath (Join-Path $extProdApp "package.json") -Algorithm SHA256).Hash
            $extAppSrvPreHash  = (Get-FileHash -LiteralPath (Join-Path $extProdApp "server.ts") -Algorithm SHA256).Hash
            $extAppManPreHash  = (Get-FileHash -LiteralPath (Join-Path $extProdApp "release-manifest.json") -Algorithm SHA256).Hash

            # Clear potentially pre-existing absent markers & verify Resolve-SamAttDistinctEnvVarNames / Save-SamAttProcessEnvSnapshot deduplication (FIX #9 scenario 3 & 4)
            [System.Environment]::SetEnvironmentVariable("GITHUB_TOKEN", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_APPROVED_RELEASES_FILE", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ABSENT_CI_VAR", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", $null, "Process")
            $caseTestVal = '  MixedCase#Special$Val & Tabs' + "`t" + 'End  '
            [System.Environment]::SetEnvironmentVariable("Sam_Att_Case_Test", $caseTestVal, "Process")

            $dedupedNames = Resolve-SamAttDistinctEnvVarNames -Names @("npm_config_omit", "NPM_CONFIG_OMIT", "Sam_Att_Case_Test", "SAM_ATT_CASE_TEST")
            Assert-Condition ($dedupedNames.Count -eq 2) "Resolve-SamAttDistinctEnvVarNames must deduplicate case-variant env names on Windows (got $($dedupedNames.Count))"

            $caseDupSnap = Save-SamAttProcessEnvSnapshot -Names @("Sam_Att_Case_Test", "SAM_ATT_CASE_TEST", "SAM_ATT_ABSENT_CI_VAR")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ABSENT_CI_VAR", "MUTATED_TEMP", "Process")
            Restore-SamAttProcessEnvSnapshot -Snapshot $caseDupSnap
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("Sam_Att_Case_Test", "Process")) -ceq $caseTestVal) "Case-insensitive snapshot restore must preserve whitespace/special-char values byte-for-byte"
            Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("SAM_ATT_ABSENT_CI_VAR", "Process")) "Originally absent variable must remain absent after restore"
            # Verify repeated restore is strictly idempotent even if caller subsequently mutates env
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", "CALLER_POST_RESTORE_VAL", "Process")
            Restore-SamAttProcessEnvSnapshot -Snapshot $caseDupSnap
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_CASE_TEST", "Process")) -ceq "CALLER_POST_RESTORE_VAL") "Restore-SamAttProcessEnvSnapshot must be strictly idempotent"
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", $null, "Process")

            # Unrelated caller env var (FIX #9 scenario 9)
            $unrelatedMarkerVal = '  Keep Unrelated #1 $Value & Quotes"Ok"\End  '
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", $unrelatedMarkerVal, "Process")

            # Pollute parent PowerShell session to simulate real Windows Server 2025 Production Shell (FIX #9 scenarios 1 & 5)
            [System.Environment]::SetEnvironmentVariable("npm_config_omit", $null, "Process")
            $pollutedEnv = [ordered]@{
                NODE_ENV                      = "production"
                SAM_ATT_DB_ENGINE             = "mysql"
                SAM_ATT_DATA_MODE             = "REAL"
                SAM_ATT_DB_HOST               = "10.1.0.201"
                SAM_ATT_DB_PORT               = "3306"
                SAM_ATT_DB_NAME               = "samchuk_attendance_v2"
                SAM_ATT_DB_USER               = "  prod_user_ws  "
                SAM_ATT_DB_PASSWORD           = '  Prod#Secret$2026 & Spaces!  '
                SAM_ATT_ENV_PATH              = $extCfgEnv
                SAM_ATT_SQLITE_PATH           = (Join-Path $extRoot "forbidden_prod_sqlite.sqlite")
                HOSOFFICE_DB_HOST             = "10.1.0.201"
                HOSOFFICE_DB_PASSWORD         = '  Hos#Quote"Inside\Slash  '
                JWT_SECRET                    = "polluted_test9_jwt_secret_must_not_leak_32b"
                SAM_ATT_ANCESTRY_PROOF_SECRET = "polluted_test9_ancestry_secret_no_leak_32b"
                SAM_ATT_ROOT                  = $extProdRoot
                npm_config_omit               = "dev"
            }
            foreach ($pk in $pollutedEnv.Keys) {
                [System.Environment]::SetEnvironmentVariable($pk, [string]$pollutedEnv[$pk], "Process")
            }

            # Safe diagnostic helpers for Test 9 (CI #108 P0-01/P0-02/P0-03)
            # Reports ONLY variable name, expected state, actual state, boolean comparison result, and case ID.
            # NEVER prints JWT_SECRET, SAM_ATT_ANCESTRY_PROOF_SECRET, DB passwords, tokens, or secret hashes.
            function Read-WinCiSandboxEnvFileValue {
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

            function Format-WinCiSafeEnvDiagnostic {
                param(
                    [Parameter(Mandatory = $true)][string]$CaseId,
                    [Parameter(Mandatory = $true)][string]$VarName,
                    [Parameter(Mandatory = $true)][string]$ExpectedState,
                    [Parameter(Mandatory = $true)][string]$ActualState,
                    [Parameter(Mandatory = $true)][bool]$Matched
                )
                return ("Case={0} Var={1} Expected={2} Actual={3} Match={4}" -f $CaseId, $VarName, $ExpectedState, $ActualState, $Matched)
            }

            function Assert-WinCiSandboxVarAbsent {
                param(
                    [Parameter(Mandatory = $true)][string]$CaseId,
                    [Parameter(Mandatory = $true)][string]$VarName
                )
                $currentVal = [System.Environment]::GetEnvironmentVariable($VarName, "Process")
                $isAbsent = ($null -eq $currentVal)
                $actualState = if ($isAbsent) { "ABSENT" } else { "PRESENT" }
                $diag = Format-WinCiSafeEnvDiagnostic -CaseId $CaseId -VarName $VarName -ExpectedState "ABSENT" -ActualState $actualState -Matched $isAbsent
                Assert-Condition $isAbsent "Sandbox env scrubbing check failed ($diag)"
            }

            function Assert-WinCiSandboxVarExact {
                param(
                    [Parameter(Mandatory = $true)][string]$CaseId,
                    [Parameter(Mandatory = $true)][string]$VarName,
                    [Parameter(Mandatory = $true)][string]$ExpectedValue,
                    [Parameter(Mandatory = $true)][string]$ExpectedState,
                    [Parameter(Mandatory = $true)][string]$MatchedState
                )
                $currentVal = [System.Environment]::GetEnvironmentVariable($VarName, "Process")
                $matched = ($null -ne $currentVal -and ($currentVal -ceq $ExpectedValue))
                $actualState = if ($null -eq $currentVal) { "ABSENT" } elseif ($matched) { $MatchedState } else { "PRESENT" }
                $diag = Format-WinCiSafeEnvDiagnostic -CaseId $CaseId -VarName $VarName -ExpectedState $ExpectedState -ActualState $actualState -Matched $matched
                Assert-Condition $matched "Sandbox env exact state check failed ($diag)"
            }

            function Assert-WinCiSandboxEphemeralJwt {
                param(
                    [Parameter(Mandatory = $true)][string]$CaseId,
                    [Parameter(Mandatory = $true)][string]$SandboxEnvPath,
                    [Parameter(Mandatory = $true)][string[]]$ForbiddenValues
                )
                $procJwt = [System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")
                $isPresent = (-not [string]::IsNullOrEmpty($procJwt))
                $diagPresent = Format-WinCiSafeEnvDiagnostic -CaseId $CaseId -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $(if ($isPresent) { "PRESENT" } else { "ABSENT" }) -Matched $isPresent
                Assert-Condition $isPresent "Sandbox ephemeral JWT must be present ($diagPresent)"

                $isHex64 = ($procJwt -cmatch '^[a-f0-9]{64}$')
                $diagFmt = Format-WinCiSafeEnvDiagnostic -CaseId "${CaseId}-format" -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $(if ($isHex64) { "ISOLATED" } else { "PRESENT" }) -Matched $isHex64
                Assert-Condition $isHex64 "Sandbox ephemeral JWT must match 32-byte lowercase hex format ($diagFmt)"

                $forbidIdx = 0
                foreach ($forbiddenVal in $ForbiddenValues) {
                    $forbidIdx++
                    if ([string]::IsNullOrEmpty($forbiddenVal)) { continue }
                    $differs = ($procJwt -cne $forbiddenVal)
                    $diagDiff = Format-WinCiSafeEnvDiagnostic -CaseId ("{0}-diff-{1}" -f $CaseId, $forbidIdx) -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $(if ($differs) { "ISOLATED" } else { "PRESENT" }) -Matched $differs
                    Assert-Condition $differs "Sandbox ephemeral JWT must differ from forbidden/parent JWT ($diagDiff)"
                }

                $envFileJwt = Read-WinCiSandboxEnvFileValue -EnvFilePath $SandboxEnvPath -KeyName "JWT_SECRET"
                $matchesEnvFile = ($null -ne $envFileJwt -and ($procJwt -ceq $envFileJwt))
                $diagEnv = Format-WinCiSafeEnvDiagnostic -CaseId "${CaseId}-envfile" -VarName "JWT_SECRET" -ExpectedState "ISOLATED" -ActualState $(if ($matchesEnvFile) { "ISOLATED" } else { "PRESENT" }) -Matched $matchesEnvFile
                Assert-Condition $matchesEnvFile "Sandbox process JWT_SECRET must match sandbox .env JWT_SECRET ($diagEnv)"

                return $procJwt
            }

            # 9a-1. Helper-level sandbox test (Outer Ephemeral JWT + Granular Scrubbing + Nested Sandbox + Idempotent Double-Close + lowercase npm_config_omit=dev + whitespace/special chars + absent + unrelated vars)
            Write-Host "[TEST9-SANDBOX] START 9a-1-outer: Outer sandbox creation, ephemeral JWT contract, and granular env scrubbing" -ForegroundColor Cyan
            $unitSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_ci_unit_sb"
            try {
                Assert-Condition ($unitSandbox.SandboxDir.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "SandboxDir must reside inside os.tmpdir()"
                Assert-Condition ($env:SAM_ATT_ENV_PATH -eq $unitSandbox.SandboxEnv -and $env:SAM_ATT_ENV_PATH.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "SAM_ATT_ENV_PATH inside sandbox must point into os.tmpdir()"
                Assert-Condition ($env:SAM_ATT_SQLITE_PATH -eq $unitSandbox.SandboxSqlite -and $env:SAM_ATT_SQLITE_PATH.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "SAM_ATT_SQLITE_PATH inside sandbox must point into os.tmpdir()"
                Assert-WinCiSandboxVarExact -CaseId "9a-1-outer" -VarName "NODE_ENV" -ExpectedValue "test" -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
                Assert-WinCiSandboxVarExact -CaseId "9a-1-outer" -VarName "SAM_ATT_DB_ENGINE" -ExpectedValue "sqlite_sandbox" -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
                Assert-WinCiSandboxVarExact -CaseId "9a-1-outer" -VarName "SAM_ATT_DB_HOST" -ExpectedValue "127.0.0.1" -ExpectedState "ISOLATED" -MatchedState "ISOLATED"

                # P0-01: Verify outer sandbox replaces inherited production JWT_SECRET with an isolated 32-byte hex ephemeral JWT matching sandbox .env
                $outerSandboxJwt = Assert-WinCiSandboxEphemeralJwt -CaseId "9a-1-outer-jwt" -SandboxEnvPath $unitSandbox.SandboxEnv -ForbiddenValues @([string]$pollutedEnv["JWT_SECRET"])

                # P0-01 & P0-03: Verify every inherited production MySQL/HOSOffice/Root/ancestry/omit variable is scrubbed individually
                foreach ($scrubVar in @(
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
                    Assert-WinCiSandboxVarAbsent -CaseId "9a-1-outer-scrub" -VarName $scrubVar
                }
                Assert-WinCiSandboxVarExact -CaseId "9a-1-outer-unrelated" -VarName "SAM_ATT_UNRELATED_CI_MARKER" -ExpectedValue $unrelatedMarkerVal -ExpectedState "PRESENT" -MatchedState "PRESENT"
                Write-Host "[TEST9-SANDBOX] PASS 9a-1-outer: Outer sandbox isolated with independent ephemeral JWT and scrubbed production env vars" -ForegroundColor Green

                # Mutate absent var inside sandbox to ensure cleanup restores it as absent
                [System.Environment]::SetEnvironmentVariable("GITHUB_TOKEN", "TEMP_MUTATED_TOKEN", "Process")

                # Nested sandbox restoration check (WIN107-06) - CI #108 P0-02
                Write-Host "[TEST9-SANDBOX] START 9a-1-nested: Nested sandbox independent ephemeral JWT and exact outer sandbox restoration" -ForegroundColor Cyan
                $nestedSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_ci_nested_sb"
                $nestedSandboxJwt = $null
                try {
                    Assert-WinCiSandboxVarExact -CaseId "9a-1-nested" -VarName "SAM_ATT_ENV_PATH" -ExpectedValue $nestedSandbox.SandboxEnv -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
                    Assert-WinCiSandboxVarExact -CaseId "9a-1-nested" -VarName "SAM_ATT_SQLITE_PATH" -ExpectedValue $nestedSandbox.SandboxSqlite -ExpectedState "ISOLATED" -MatchedState "ISOLATED"
                    Assert-WinCiSandboxVarAbsent -CaseId "9a-1-nested-scrub" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
                    $nestedSandboxJwt = Assert-WinCiSandboxEphemeralJwt -CaseId "9a-1-nested-jwt" -SandboxEnvPath $nestedSandbox.SandboxEnv -ForbiddenValues @($outerSandboxJwt, [string]$pollutedEnv["JWT_SECRET"])
                    [System.Environment]::SetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", "NESTED_TEMP_SECRET_12345678", "Process")
                    [System.Environment]::SetEnvironmentVariable("JWT_SECRET", "NESTED_TEMP_JWT_12345678", "Process")
                } finally {
                    Close-SamAttIsolatedTestSandbox -Sandbox $nestedSandbox
                }
                Assert-Condition (-not (Test-Path -LiteralPath $nestedSandbox.SandboxDir)) "Nested sandbox cleanup must delete inner sandbox directory"
                Assert-WinCiSandboxVarExact -CaseId "9a-1-nested-close" -VarName "SAM_ATT_ENV_PATH" -ExpectedValue $unitSandbox.SandboxEnv -ExpectedState "RESTORED" -MatchedState "RESTORED"
                Assert-WinCiSandboxVarExact -CaseId "9a-1-nested-close" -VarName "SAM_ATT_SQLITE_PATH" -ExpectedValue $unitSandbox.SandboxSqlite -ExpectedState "RESTORED" -MatchedState "RESTORED"
                Assert-WinCiSandboxVarAbsent -CaseId "9a-1-nested-close" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
                Assert-WinCiSandboxVarExact -CaseId "9a-1-nested-close-jwt" -VarName "JWT_SECRET" -ExpectedValue $outerSandboxJwt -ExpectedState "RESTORED" -MatchedState "RESTORED"
                Assert-Condition (([System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")) -cne $nestedSandboxJwt) "Nested sandbox close must not leave inner ephemeral JWT active"
                Assert-Condition (([System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")) -cne [string]$pollutedEnv["JWT_SECRET"]) "Nested sandbox close must not leak original production JWT into outer sandbox"
                Write-Host "[TEST9-SANDBOX] PASS 9a-1-nested: Nested sandbox isolated independent JWT and restored exact outer sandbox JWT/env on close" -ForegroundColor Green
            } finally {
                Close-SamAttIsolatedTestSandbox -Sandbox $unitSandbox
                Close-SamAttIsolatedTestSandbox -Sandbox $unitSandbox
            }
            Write-Host "[TEST9-SANDBOX] START 9a-1-outer-close: Outer sandbox idempotent close and exact caller env restoration" -ForegroundColor Cyan
            Assert-Condition (-not (Test-Path -LiteralPath $unitSandbox.SandboxDir)) "Close-SamAttIsolatedTestSandbox must delete the sandbox directory"
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Close-SamAttIsolatedTestSandbox must NEVER delete unrelated files in os.tmpdir()"
            Assert-WinCiSandboxVarAbsent -CaseId "9a-1-outer-close" -VarName "GITHUB_TOKEN"
            Assert-WinCiSandboxVarAbsent -CaseId "9a-1-outer-close" -VarName "SAM_ATT_APPROVED_RELEASES_FILE"
            Assert-WinCiSandboxVarExact -CaseId "9a-1-outer-close" -VarName "SAM_ATT_UNRELATED_CI_MARKER" -ExpectedValue $unrelatedMarkerVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
            foreach ($pk in $pollutedEnv.Keys) {
                Assert-WinCiSandboxVarExact -CaseId "9a-1-outer-close-restore" -VarName $pk -ExpectedValue ([string]$pollutedEnv[$pk]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            }
            Write-Host "[TEST9-SANDBOX] PASS 9a-1-outer-close: Outer sandbox removed and caller env restored byte-for-byte" -ForegroundColor Green

            # 9a-1b. Originally absent signing variables remain ABSENT after outer sandbox close (WIN108-07)
            Write-Host "[TEST9-SANDBOX] START 9a-1b-absent-signing: Originally absent signing env vars remain ABSENT on close" -ForegroundColor Cyan
            $absentSignSnap = Save-SamAttProcessEnvSnapshot -Names @("JWT_SECRET", "SAM_ATT_ANCESTRY_PROOF_SECRET")
            try {
                [System.Environment]::SetEnvironmentVariable("JWT_SECRET", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", $null, "Process")
                $absentSignSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_ci_absentsign_sb"
                try {
                    [void](Assert-WinCiSandboxEphemeralJwt -CaseId "9a-1b-jwt" -SandboxEnvPath $absentSignSandbox.SandboxEnv -ForbiddenValues @([string]$pollutedEnv["JWT_SECRET"]))
                    Assert-WinCiSandboxVarAbsent -CaseId "9a-1b-scrub" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
                } finally {
                    Close-SamAttIsolatedTestSandbox -Sandbox $absentSignSandbox
                }
                Assert-Condition (-not (Test-Path -LiteralPath $absentSignSandbox.SandboxDir)) "Absent-signing sandbox cleanup must remove sandbox directory"
                Assert-WinCiSandboxVarAbsent -CaseId "9a-1b-close" -VarName "JWT_SECRET"
                Assert-WinCiSandboxVarAbsent -CaseId "9a-1b-close" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $absentSignSnap
            }
            Assert-WinCiSandboxVarExact -CaseId "9a-1b-rehydrate" -VarName "JWT_SECRET" -ExpectedValue ([string]$pollutedEnv["JWT_SECRET"]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarExact -CaseId "9a-1b-rehydrate" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET" -ExpectedValue ([string]$pollutedEnv["SAM_ATT_ANCESTRY_PROOF_SECRET"]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Write-Host "[TEST9-SANDBOX] PASS 9a-1b-absent-signing: Originally absent JWT_SECRET and SAM_ATT_ANCESTRY_PROOF_SECRET remained ABSENT" -ForegroundColor Green

            # 9a-2. Uppercase NPM_CONFIG_OMIT=dev + failed sandbox execution path (FIX #9 scenario 2 & 7 / WIN108-08 & WIN108-10)
            Write-Host "[TEST9-SANDBOX] START 9a-2-exception-restore: Exception path env restoration and uppercase NPM_CONFIG_OMIT casing preservation" -ForegroundColor Cyan
            [System.Environment]::SetEnvironmentVariable("npm_config_omit", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("NPM_CONFIG_OMIT", "dev", "Process")
            $failedUnitSandbox = $null
            $simFailCaught = $false
            try {
                $failedUnitSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_ci_fail_sb"
                try {
                    Assert-WinCiSandboxVarAbsent -CaseId "9a-2-scrub" -VarName "NPM_CONFIG_OMIT"
                    Assert-WinCiSandboxVarAbsent -CaseId "9a-2-scrub" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET"
                    [void](Assert-WinCiSandboxEphemeralJwt -CaseId "9a-2-jwt" -SandboxEnvPath $failedUnitSandbox.SandboxEnv -ForbiddenValues @([string]$pollutedEnv["JWT_SECRET"]))
                    throw "SIMULATED_SANDBOX_EXEC_FAILURE"
                } finally {
                    Close-SamAttIsolatedTestSandbox -Sandbox $failedUnitSandbox
                }
            } catch {
                if ($_.Exception.Message -match "SIMULATED_SANDBOX_EXEC_FAILURE") { $simFailCaught = $true }
            }
            Assert-Condition $simFailCaught "Simulated failed sandbox execution should surface test error"
            Assert-Condition (-not (Test-Path -LiteralPath $failedUnitSandbox.SandboxDir)) "Failed sandbox execution cleanup must remove sandbox directory"
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Failed sandbox cleanup must preserve unrelated files in os.tmpdir()"
            Assert-WinCiSandboxVarExact -CaseId "9a-2-restore" -VarName "NPM_CONFIG_OMIT" -ExpectedValue "dev" -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarExact -CaseId "9a-2-restore" -VarName "JWT_SECRET" -ExpectedValue ([string]$pollutedEnv["JWT_SECRET"]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarExact -CaseId "9a-2-restore" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET" -ExpectedValue ([string]$pollutedEnv["SAM_ATT_ANCESTRY_PROOF_SECRET"]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            $procEnvKeysAfterUpper = @(([System.Environment]::GetEnvironmentVariables("Process")).Keys | ForEach-Object { [string]$_ })
            Assert-Condition (($procEnvKeysAfterUpper -ccontains "NPM_CONFIG_OMIT")) "Failed sandbox cleanup must preserve exact original NPM_CONFIG_OMIT casing"
            Write-Host "[TEST9-SANDBOX] PASS 9a-2-exception-restore: Exception path removed sandbox and restored caller env with exact casing" -ForegroundColor Green

            # 9a-3. Partial initialization failure rollback test (FIX #9 scenario 8 / WIN108-08)
            Write-Host "[TEST9-SANDBOX] START 9a-3-partial-init-rollback: Partial initialization failure rollback and caller env restoration" -ForegroundColor Cyan
            $partialHookHit = $false
            $prePartialCount = @(Get-ChildItem -LiteralPath $nodeTmpRoot -Filter "sam_att_partial_init_*" -Directory -ErrorAction SilentlyContinue).Count
            try {
                [void](New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_partial_init" -PreReturnValidationHook {
                    throw "SIMULATED_PARTIAL_INIT_FAILURE"
                })
            } catch {
                if ($_.Exception.Message -match "SIMULATED_PARTIAL_INIT_FAILURE") { $partialHookHit = $true }
            }
            Assert-Condition $partialHookHit "Partial initialization failure hook should trigger rollback error"
            $postPartialCount = @(Get-ChildItem -LiteralPath $nodeTmpRoot -Filter "sam_att_partial_init_*" -Directory -ErrorAction SilentlyContinue).Count
            Assert-Condition ($postPartialCount -eq $prePartialCount) "Partial initialization failure must remove newly created sandbox directory"
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Partial init failure cleanup must preserve unrelated files in os.tmpdir()"
            Assert-WinCiSandboxVarExact -CaseId "9a-3-restore" -VarName "NPM_CONFIG_OMIT" -ExpectedValue "dev" -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarExact -CaseId "9a-3-restore" -VarName "JWT_SECRET" -ExpectedValue ([string]$pollutedEnv["JWT_SECRET"]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarExact -CaseId "9a-3-restore" -VarName "SAM_ATT_ANCESTRY_PROOF_SECRET" -ExpectedValue ([string]$pollutedEnv["SAM_ATT_ANCESTRY_PROOF_SECRET"]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarExact -CaseId "9a-3-restore" -VarName "SAM_ATT_UNRELATED_CI_MARKER" -ExpectedValue $unrelatedMarkerVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarAbsent -CaseId "9a-3-restore" -VarName "GITHUB_TOKEN"
            Write-Host "[TEST9-SANDBOX] PASS 9a-3-partial-init-rollback: Partial initialization rollback removed sandbox and restored caller env" -ForegroundColor Green

            # Reset lowercase npm_config_omit="dev" for full Stage_Build_Sam_Att.ps1 tests below
            [System.Environment]::SetEnvironmentVariable("NPM_CONFIG_OMIT", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("npm_config_omit", "dev", "Process")

            # 9b. Verify UNSAFE_TEST_ENV_PATH still rejects SAM_ATT_ENV_PATH outside os.tmpdir() in test runtime (no guard bypass)
            $envTsUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $WorkspaceRoot "backend\src\config\env.ts")
            $unsafeProbeSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV")
            try {
                $env:NODE_ENV = "test"
                $env:SAM_ATT_ENV_PATH = $extCfgEnv
                $unsafeProbe = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @(
                    "--import", $wsTsxLoaderUri,
                    "--input-type=module",
                    "-e", "import('$envTsUri').then((m) => { try { m.resolveDotEnvFilePath(); process.exit(2); } catch (e) { if (String(e.message).includes('UNSAFE_TEST_ENV_PATH')) { process.stdout.write('GUARD_OK'); process.exit(0); } console.error(e); process.exit(3); } });"
                ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "UNSAFE_GUARD_PROBE_FAILED"
                Assert-Condition ($unsafeProbe.ExitCode -eq 0 -and ($unsafeProbe.StdOut -match "GUARD_OK")) "UNSAFE_TEST_ENV_PATH security guard must remain strictly enforced"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $unsafeProbeSnap
            }

            # 9c. Execute REAL Stage_Build_Sam_Att.ps1 WITHOUT -SkipTests against non-temp external directories & polluted production shell
            $extStageLog = Join-Path $extDeploy "logs\ci_ext_stage_full_tests.log"
            $extStageRes = Join-Path $extRoot "ext_stage_res.json"
            & $stageScriptClean -SamAttRoot $extProdRoot -DeploymentsDir $extDeploy -ApprovedReleasesPath $extPolicyPath -ApprovedReleaseId "rel-ext-ok" -SourceArchivePath $extOkZip -AncestryProofPath $extAncestryProofPath -NodeExecutablePath $nodeInfo.NodeExe -LogFilePath $extStageLog -ResultJsonPath $extStageRes
            Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $extStageRes)) "Stage_Build_Sam_Att.ps1 WITHOUT -SkipTests must PASS when DeploymentsDir & parent SAM_ATT_ENV_PATH are outside os.tmpdir()"
            $extStageMeta = (Get-Content -LiteralPath $extStageRes -Raw -Encoding UTF8) | ConvertFrom-Json
            Assert-SamAttNoForbiddenRepoArtifacts -RootDir ([string]$extStageMeta.stagedAppDir) -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"

            $extLogText = Get-Content -LiteralPath $extStageLog -Raw -Encoding UTF8
            $idx4b = $extLogText.IndexOf("[Stage 4b/6]")
            $idx4c = $extLogText.IndexOf("[Stage 4c/6]")
            $idx5  = $extLogText.IndexOf("[Stage 5/6]")
            $idx6  = $extLogText.IndexOf("[Stage 6/6]")
            Assert-Condition ($idx4b -ge 0 -and $idx4c -gt $idx4b -and $idx5 -gt $idx4c -and $idx6 -gt $idx5) "Stage order must execute strictly [Stage 4b/6] -> [Stage 4c/6] -> [Stage 5/6] -> [Stage 6/6]"
            if ($extLogText -match '\[Stage 4b/6\][^\r\n]*\(([^)]+)\)') {
                $loggedSandboxPath = [System.IO.Path]::GetFullPath($Matches[1])
                Assert-Condition ($loggedSandboxPath.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "Logged Stage 4b sandbox '$loggedSandboxPath' must reside inside os.tmpdir() '$nodeTmpRoot'"
                Assert-Condition (-not (Test-Path -LiteralPath $loggedSandboxPath)) "Stage 4b sandbox '$loggedSandboxPath' must be removed after tests pass"
            } else {
                Assert-Condition $false "Expected Stage 4b log line to report os.tmpdir() sandbox path"
            }
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Stage 4b cleanup must NOT remove unrelated sentinel file in os.tmpdir()"
            Assert-Condition (((Get-FileHash -LiteralPath $extCfgEnv -Algorithm SHA256).Hash) -eq $extEnvPreHash) "External production Config\.env SHA-256 must remain unchanged after Stage 4b + Stage 5"
            Assert-WinCiSandboxVarExact -CaseId "9c-restore" -VarName "SAM_ATT_UNRELATED_CI_MARKER" -ExpectedValue $unrelatedMarkerVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
            Assert-WinCiSandboxVarAbsent -CaseId "9c-restore" -VarName "GITHUB_TOKEN"
            foreach ($pk in $pollutedEnv.Keys) {
                Assert-WinCiSandboxVarExact -CaseId "9c-restore" -VarName $pk -ExpectedValue ([string]$pollutedEnv[$pk]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            }

            # 9d. Simulated Failing Stage 4b Test: fail closed BEFORE Stage 4c/5/6, clean temp sandbox, restore caller env, leave Active App untouched, and isolate expected non-zero LASTEXITCODE
            $extFailLog = Join-Path $extDeploy "logs\ci_ext_stage_fail_test.log"
            $neg9dRes = Invoke-WinCiExpectedNegativeAction -SiteName "Test9d:Stage4bExpectedFail" -RequiredErrorPatterns @("STAGING_TEST_FAILED") -Action {
                & $stageScriptClean -SamAttRoot $extProdRoot -DeploymentsDir $extDeploy -ApprovedReleasesPath $extPolicyPath -ApprovedReleaseId "rel-ext-fail" -SourceArchivePath $extFailZip -AncestryProofPath $extAncestryProofPath -NodeExecutablePath $nodeInfo.NodeExe -LogFilePath $extFailLog
            }
            $stage4bFailedProperly = ($neg9dRes.Threw -and ($neg9dRes.CaughtMessage -match "STAGING_TEST_FAILED"))
            Assert-Condition $stage4bFailedProperly "Simulated Stage 4b test failure must fail closed with STAGING_TEST_FAILED"
            $failLogText = Get-Content -LiteralPath $extFailLog -Raw -Encoding UTF8
            Assert-Condition ($failLogText.IndexOf("[Stage 4b/6]") -ge 0) "Failure log must record [Stage 4b/6] execution"
            Assert-Condition ($failLogText -match "INTENTIONAL_STAGE_4B_FAILURE") "Failure log must preserve expected Stage 4b failure reason INTENTIONAL_STAGE_4B_FAILURE"
            Assert-Condition ($failLogText.IndexOf("[Stage 4c/6]") -lt 0 -and $failLogText.IndexOf("[Stage 5/6]") -lt 0 -and $failLogText.IndexOf("[Stage 6/6]") -lt 0) "Read-Only DB preflight [Stage 5/6] and Build/Manifest MUST NOT run when Stage 4b tests fail"
            if ($failLogText -match '\[Stage 4b/6\][^\r\n]*\(([^)]+)\)') {
                $failedSandboxPath = [System.IO.Path]::GetFullPath($Matches[1])
                Assert-Condition (-not (Test-Path -LiteralPath $failedSandboxPath)) "Failed Stage 4b sandbox '$failedSandboxPath' must still be cleaned up in finally block"
            }
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Failure cleanup must NOT remove unrelated sentinel file in os.tmpdir()"
            Assert-WinCiSandboxVarExact -CaseId "9d-restore" -VarName "SAM_ATT_UNRELATED_CI_MARKER" -ExpectedValue $unrelatedMarkerVal -ExpectedState "RESTORED" -MatchedState "RESTORED"
            foreach ($pk in $pollutedEnv.Keys) {
                Assert-WinCiSandboxVarExact -CaseId "9d-restore" -VarName $pk -ExpectedValue ([string]$pollutedEnv[$pk]) -ExpectedState "RESTORED" -MatchedState "RESTORED"
            }
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $extProdApp "package.json") -Algorithm SHA256).Hash) -eq $extAppPkgPreHash) "Active App package.json must remain untouched on Stage 4b failure"
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $extProdApp "server.ts") -Algorithm SHA256).Hash) -eq $extAppSrvPreHash) "Active App server.ts must remain untouched on Stage 4b failure"
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $extProdApp "release-manifest.json") -Algorithm SHA256).Hash) -eq $extAppManPreHash) "Active App release-manifest.json must remain untouched on Stage 4b failure"
            Assert-Condition ($LASTEXITCODE -eq 0) "Test 9d expected Stage 4b failure must leave LASTEXITCODE=0 after assertions pass"

            Write-Host "[PASS] Test 9/9: Production Test Environment Isolation, Case-Safe Env Restoration (10/10 FIX #9 Cases) & Selective Cleanup Verified!" -ForegroundColor Green
            $test9BodyPassed = $true
        } finally {
            $test9CleanupErrs = New-Object System.Collections.Generic.List[string]
            try {
                Restore-SamAttProcessEnvSnapshot -Snapshot $origRunnerEnvSnap
            } catch {
                [void]$test9CleanupErrs.Add("WIN_CI_ENV_RESTORE_FAILED (origRunnerEnvSnap): " + $_.Exception.Message)
            }
            foreach ($cleanupTarget in @($sentinelFile, $extRoot)) {
                if ([string]::IsNullOrWhiteSpace($cleanupTarget)) { continue }
                try {
                    if (Test-Path -LiteralPath $cleanupTarget) {
                        Remove-Item -LiteralPath $cleanupTarget -Recurse -Force -ErrorAction Stop
                    }
                    if (Test-Path -LiteralPath $cleanupTarget) {
                        [void]$test9CleanupErrs.Add("CLEANUP_PATH_REMAINED: $cleanupTarget")
                    }
                } catch {
                    [void]$test9CleanupErrs.Add(("CLEANUP_REMOVE_FAILED ({0}): {1}" -f $cleanupTarget, $_.Exception.Message))
                }
            }
            if ($test9CleanupErrs.Count -gt 0) {
                $t9ErrSummary = $test9CleanupErrs -join "; "
                if ($test9BodyPassed) {
                    throw "WIN_CI_CLEANUP_FAILED: Test 9 finally cleanup/env restore failed: $t9ErrSummary"
                } else {
                    Write-Warning "WIN_CI_CLEANUP_WARN (Test 9 primary failure preserved): $t9ErrSummary"
                }
            }
        }

        # CI #107 P0-02/P0-03 & CI #108 P0-03 Boundary Guard: verify Test 9 polluted env is fully restored and proof file is byte-exact BEFORE Gate 7l & Gate 7m
        Write-Host "[TEST9-SANDBOX] START 9-final-cleanup: Post-Test-9 boundary restoration and proof immutability check before Gate 7l/7m" -ForegroundColor Cyan
        Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_ENV_PATH", "Process")) -ne $extCfgEnv) "Test 9 finally must restore SAM_ATT_ENV_PATH before Gate 7l/7m (Case=9-final-cleanup Var=SAM_ATT_ENV_PATH Expected=RESTORED)"
        Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_ROOT", "Process")) -ne $extProdRoot) "Test 9 finally must restore SAM_ATT_ROOT before Gate 7l/7m (Case=9-final-cleanup Var=SAM_ATT_ROOT Expected=RESTORED)"
        Assert-Condition (([System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")) -ne "polluted_test9_jwt_secret_must_not_leak_32b") "Test 9 finally must restore JWT_SECRET before Gate 7l/7m (Case=9-final-cleanup Var=JWT_SECRET Expected=RESTORED)"
        Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", "Process")) -ne "polluted_test9_ancestry_secret_no_leak_32b") "Test 9 finally must restore SAM_ATT_ANCESTRY_PROOF_SECRET before Gate 7l/7m (Case=9-final-cleanup Var=SAM_ATT_ANCESTRY_PROOF_SECRET Expected=RESTORED)"
        Assert-CiAncestryProofUnchanged -StageLabel "AfterTest9ExtendedIsolation"
        Write-Host "[TEST9-SANDBOX] PASS 9-final-cleanup: Post-Test-9 runner environment restored and ancestry proof unchanged before Gate 7l/7m" -ForegroundColor Green

        # 7l. HOTFIX #24 FINAL CONSOLIDATION: Stage 4b / Harness Exit-Code Isolation, Cleanup Visibility & AST Gate (7l-01 .. 7l-08)
        Write-Host "=== [Win CI Consolidation Gate 7l] Expected Negative Stage 4b Isolation & Harness Boundary Matrix (7l-01 .. 7l-08) ===" -ForegroundColor Cyan
            $hf24FinalChildPath = Join-Path $ciTemp "probe_hf24final_stage4b_child.ps1"
            $hf24FinalChildBody = @(
                'param([string]$CaseMode = "Stage4bFail", [string]$ChildLogPath = "")'
                '$ErrorActionPreference = "Stop"'
                'switch ($CaseMode) {'
                '    "Stage4bFail" {'
                '        if (-not [string]::IsNullOrWhiteSpace($ChildLogPath)) { [System.IO.File]::WriteAllText($ChildLogPath, "[Stage 4b/6] INTENTIONAL_STAGE_4B_FAILURE`r`n", [System.Text.UTF8Encoding]::new($false)) }'
                '        & cmd.exe /d /c "exit 1"'
                '        throw "STAGING_TEST_FAILED: Stage 4b simulated failure"'
                '    }'
                '    "WrongErrorCode" {'
                '        if (-not [string]::IsNullOrWhiteSpace($ChildLogPath)) { [System.IO.File]::WriteAllText($ChildLogPath, "[Stage 4b/6] INTENTIONAL_STAGE_4B_FAILURE`r`n", [System.Text.UTF8Encoding]::new($false)) }'
                '        & cmd.exe /d /c "exit 1"'
                '        throw "WRONG_STAGE_ERROR_CODE: Unexpected error code"'
                '    }'
                '    "MissingReason" {'
                '        if (-not [string]::IsNullOrWhiteSpace($ChildLogPath)) { [System.IO.File]::WriteAllText($ChildLogPath, "[Stage 4b/6] STAGE_OUTPUT_WITHOUT_REASON`r`n", [System.Text.UTF8Encoding]::new($false)) }'
                '        & cmd.exe /d /c "exit 1"'
                '        throw "STAGING_TEST_FAILED: Reason marker omitted"'
                '    }'
                '    "UnexpectedSuccess" {'
                '        if (-not [string]::IsNullOrWhiteSpace($ChildLogPath)) { [System.IO.File]::WriteAllText($ChildLogPath, "STAGE4B_UNEXPECTED_OK`r`n", [System.Text.UTF8Encoding]::new($false)) }'
                '        Write-Output "STAGE4B_UNEXPECTED_OK"'
                '        exit 0'
                '    }'
                '    "PositiveOk" {'
                '        Write-Output "HF24FINAL_POSITIVE_OK"'
                '        exit 0'
                '    }'
                '    "PositiveFail" {'
                '        Write-Output "HF24FINAL_POSITIVE_BOOM"'
                '        exit 3'
                '    }'
                '    default { throw "UNKNOWN_7L_CASE_MODE" }'
                '}'
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($hf24FinalChildPath, ($hf24FinalChildBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
            [void](Test-SamAttScriptParamBlockAst -ScriptPath $hf24FinalChildPath -ExpectedParameters @("CaseMode", "ChildLogPath") -RequireParamBlock -RequireAscii -FailureCode "HF24FINAL_CHILD_AST_INVALID")

            $hf24FinalHarnessPath = Join-Path $ciTemp "probe_hf24final_harness.ps1"
            $hf24FinalHarnessBody = @(
                'param([string]$BootstrapPath, [string]$ChildPath, [string]$WorkDir, [string]$Scenario)'
                '$ErrorActionPreference = "Stop"'
                '. $BootstrapPath'
                '$psExe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"'
                'if (-not (Test-Path -LiteralPath $psExe -PathType Leaf)) { $psExe = "powershell.exe" }'
                '$ghaTail = { if ((Test-Path -LiteralPath variable:\LASTEXITCODE)) { exit $LASTEXITCODE } }'
                '$suiteOk = $false'
                '$caseTmp = Join-Path $WorkDir ("hf24final_" + $Scenario + "_" + [Guid]::NewGuid().ToString("N").Substring(0, 6))'
                'New-Item -ItemType Directory -Path $caseTmp -Force | Out-Null'
                '$childLog = Join-Path $caseTmp "stage4b_child.log"'
                '$snapEnv = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_7L_ENV_VAR")'
                'try {'
                '    $env:SAM_ATT_7L_ENV_VAR = "MUTATED_IN_CASE"'
                '    switch ($Scenario) {'
                '        "7l-01-IsolatedStage4bOk" {'
                '            $pre = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }'
                '            $caught = $false; $msg = ""'
                '            try { [void](& $ChildPath -CaseMode "Stage4bFail" -ChildLogPath $childLog) } catch { $caught = $true; $msg = [string]$_.Exception.Message }'
                '            $postInv = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }'
                '            $logTxt = if (Test-Path -LiteralPath $childLog) { Get-Content -LiteralPath $childLog -Raw -Encoding UTF8 } else { "" }'
                '            if (-not $caught -or ($msg -notmatch "STAGING_TEST_FAILED") -or ($logTxt -notmatch "INTENTIONAL_STAGE_4B_FAILURE")) { throw "HF24FINAL_7L01_ASSERT_FAIL" }'
                '            $global:LASTEXITCODE = 0'
                '            $postAssert = [int]$global:LASTEXITCODE'
                '            Write-Output ("TRACE_7L01=" + $pre + ":" + $postInv + ":" + $postInv + ":" + $postAssert)'
                '            $suiteOk = $true'
                '        }'
                '        "7l-02-UnisolatedStage4bBug" {'
                '            $caught = $false; $msg = ""'
                '            try { [void](& $ChildPath -CaseMode "Stage4bFail" -ChildLogPath $childLog) } catch { $caught = $true; $msg = [string]$_.Exception.Message }'
                '            if (-not $caught -or ($msg -notmatch "STAGING_TEST_FAILED")) { throw "HF24FINAL_7L02_ASSERT_FAIL" }'
                '            $suiteOk = $true'
                '        }'
                '        "7l-03a-WrongErrorCode" {'
                '            $caught = $false; $msg = ""'
                '            try { [void](& $ChildPath -CaseMode "WrongErrorCode" -ChildLogPath $childLog) } catch { $caught = $true; $msg = [string]$_.Exception.Message }'
                '            if (-not $caught -or ($msg -notmatch "STAGING_TEST_FAILED")) { throw "HF24FINAL_WRONG_ERROR_CODE" }'
                '            $global:LASTEXITCODE = 0; $suiteOk = $true'
                '        }'
                '        "7l-03b-MissingReason" {'
                '            $caught = $false; $msg = ""'
                '            try { [void](& $ChildPath -CaseMode "MissingReason" -ChildLogPath $childLog) } catch { $caught = $true; $msg = [string]$_.Exception.Message }'
                '            $logTxt = if (Test-Path -LiteralPath $childLog) { Get-Content -LiteralPath $childLog -Raw -Encoding UTF8 } else { "" }'
                '            if (-not $caught -or ($msg -notmatch "STAGING_TEST_FAILED") -or ($logTxt -notmatch "INTENTIONAL_STAGE_4B_FAILURE")) { throw "HF24FINAL_MISSING_REASON" }'
                '            $global:LASTEXITCODE = 0; $suiteOk = $true'
                '        }'
                '        "7l-04-UnexpectedSuccess" {'
                '            $caught = $false; $msg = ""'
                '            try { [void](& $ChildPath -CaseMode "UnexpectedSuccess") } catch { $caught = $true; $msg = [string]$_.Exception.Message }'
                '            if (-not $caught -or ($msg -notmatch "STAGING_TEST_FAILED")) { throw "HF24FINAL_UNEXPECTED_SUCCESS" }'
                '            $global:LASTEXITCODE = 0; $suiteOk = $true'
                '        }'
                '        "7l-05-PositiveCmdFailsFatal" {'
                '            [void](Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "PositiveFail") -WorkingDirectory $WorkDir -FailureCode "HF24FINAL_POSITIVE_FAILED")'
                '            $suiteOk = $true'
                '        }'
                '        "7l-06a-CleanupFailAfterPass" {'
                '            $suiteOk = $true'
                '        }'
                '        "7l-06b-CleanupFailAfterTestFail" {'
                '            throw "HF24FINAL_PRIMARY_TEST_FAILURE"'
                '        }'
                '        "7l-07-SequentialIsolation" {'
                '            $t1 = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "PositiveFail") -WorkingDirectory $WorkDir -AllowNonZeroExit -FailureCode "SEQ1"'
                '            $e1Pre = [int]$t1.ExitCode'
                '            if ($e1Pre -ne 3) { throw "SEQ1_BAD" }'
                '            $global:LASTEXITCODE = 0; $e1Post = [int]$global:LASTEXITCODE'
                '            $caught2 = $false'
                '            try { [void](& $ChildPath -CaseMode "Stage4bFail") } catch { $caught2 = $true }'
                '            $e2Pre = [int]$global:LASTEXITCODE'
                '            if (-not $caught2 -or $e2Pre -ne 1) { throw "SEQ2_BAD" }'
                '            $global:LASTEXITCODE = 0; $e2Post = [int]$global:LASTEXITCODE'
                '            $pos3 = Invoke-SamAttNativeCommand -Executable $psExe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $ChildPath, "-CaseMode", "PositiveOk") -WorkingDirectory $WorkDir -FailureCode "SEQ3"'
                '            if ($pos3.ExitCode -ne 0 -or ([int]$global:LASTEXITCODE -ne 0)) { throw "SEQ3_BAD" }'
                '            Write-Output ("TRACE_7L07=" + $e1Pre + ":" + $e1Post + ":" + $e2Pre + ":" + $e2Post)'
                '            $suiteOk = $true'
                '        }'
                '        default { throw "UNKNOWN_7L_SCENARIO" }'
                '    }'
                '} finally {'
                '    $finErrs = New-Object System.Collections.Generic.List[string]'
                '    try {'
                '        Restore-SamAttProcessEnvSnapshot -Snapshot $snapEnv'
                '    } catch {'
                '        [void]$finErrs.Add("WIN_CI_ENV_RESTORE_FAILED: " + $_.Exception.Message)'
                '    }'
                '    try {'
                '        if ($Scenario -eq "7l-06a-CleanupFailAfterPass" -or $Scenario -eq "7l-06b-CleanupFailAfterTestFail") {'
                '            throw "SIMULATED_TEST9_CLEANUP_IO_ERROR"'
                '        }'
                '        if (Test-Path -LiteralPath $caseTmp) { Remove-Item -LiteralPath $caseTmp -Recurse -Force -ErrorAction Stop }'
                '    } catch {'
                '        [void]$finErrs.Add("CLEANUP_ERR: " + $_.Exception.Message)'
                '    }'
                '    if ($finErrs.Count -gt 0) {'
                '        $fMsg = $finErrs -join "; "'
                '        if ($suiteOk) { throw ("WIN_CI_CLEANUP_FAILED: " + $fMsg) } else { Write-Warning ("WIN_CI_CLEANUP_WARN: " + $fMsg) }'
                '    }'
                '}'
                'if (-not $suiteOk) { throw "WIN_CI_SUITE_INCOMPLETE: Suite did not finish." }'
                'if ($LASTEXITCODE -ne 0) { throw "WIN_CI_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE) remained at harness completion." }'
                'Write-Output "HF24FINAL_HARNESS_OK=1"'
                '& $ghaTail'
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($hf24FinalHarnessPath, ($hf24FinalHarnessBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))
            [void](Test-SamAttScriptParamBlockAst -ScriptPath $hf24FinalHarnessPath -ExpectedParameters @("BootstrapPath", "ChildPath", "WorkDir", "Scenario") -RequireParamBlock -RequireAscii -FailureCode "HF24FINAL_HARNESS_AST_INVALID")

            foreach ($lCase in @(
                @{ Id = "7l-01"; Scenario = "7l-01-IsolatedStage4bOk"; ExactExit = 0; Match = "TRACE_7L01=0:1:1:0"; NotMatch = "WIN_CI_UNEXPECTED_LASTEXITCODE" },
                @{ Id = "7l-02"; Scenario = "7l-02-UnisolatedStage4bBug"; ExactExit = -1; Match = "WIN_CI_UNEXPECTED_LASTEXITCODE"; NotMatch = "HF24FINAL_HARNESS_OK=1" },
                @{ Id = "7l-03a"; Scenario = "7l-03a-WrongErrorCode"; ExactExit = -1; Match = "HF24FINAL_WRONG_ERROR_CODE"; NotMatch = "HF24FINAL_HARNESS_OK=1" },
                @{ Id = "7l-03b"; Scenario = "7l-03b-MissingReason"; ExactExit = -1; Match = "HF24FINAL_MISSING_REASON"; NotMatch = "HF24FINAL_HARNESS_OK=1" },
                @{ Id = "7l-04"; Scenario = "7l-04-UnexpectedSuccess"; ExactExit = -1; Match = "HF24FINAL_UNEXPECTED_SUCCESS"; NotMatch = "HF24FINAL_HARNESS_OK=1" },
                @{ Id = "7l-05"; Scenario = "7l-05-PositiveCmdFailsFatal"; ExactExit = -1; Match = "HF24FINAL_POSITIVE_FAILED"; NotMatch = "HF24FINAL_HARNESS_OK=1" },
                @{ Id = "7l-06a"; Scenario = "7l-06a-CleanupFailAfterPass"; ExactExit = -1; Match = "WIN_CI_CLEANUP_FAILED"; NotMatch = "HF24FINAL_HARNESS_OK=1" },
                @{ Id = "7l-06b"; Scenario = "7l-06b-CleanupFailAfterTestFail"; ExactExit = -1; Match = "HF24FINAL_PRIMARY_TEST_FAILURE"; NotMatch = "WIN_CI_CLEANUP_FAILED" },
                @{ Id = "7l-07"; Scenario = "7l-07-SequentialIsolation"; ExactExit = 0; Match = "TRACE_7L07=3:0:1:0"; NotMatch = "" }
            )) {
                $lRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                    "-File", $hf24FinalHarnessPath,
                    "-BootstrapPath", $cleanBootstrapPs1,
                    "-ChildPath", $hf24FinalChildPath,
                    "-WorkDir", $ciTemp,
                    "-Scenario", $lCase.Scenario
                ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "HF24FINAL_MATRIX_EXEC"
                $lCombined = ($lRes.StdOut + "`n" + $lRes.StdErr)
                if ($lCase.ExactExit -ge 0) {
                    Assert-Condition ($lRes.ExitCode -eq $lCase.ExactExit) "$($lCase.Id) ($($lCase.Scenario)): Expected exit $($lCase.ExactExit), got $($lRes.ExitCode): $lCombined"
                } else {
                    Assert-Condition ($lRes.ExitCode -ne 0) "$($lCase.Id) ($($lCase.Scenario)): Expected non-zero exit, got 0: $lCombined"
                }
                if (-not [string]::IsNullOrWhiteSpace($lCase.Match)) {
                    Assert-Condition ($lCombined -match [regex]::Escape($lCase.Match)) "$($lCase.Id) ($($lCase.Scenario)): Missing '$($lCase.Match)': $lCombined"
                }
                if (-not [string]::IsNullOrWhiteSpace($lCase.NotMatch)) {
                    Assert-Condition ($lCombined -notmatch [regex]::Escape($lCase.NotMatch)) "$($lCase.Id) ($($lCase.Scenario)): Forbidden output '$($lCase.NotMatch)': $lCombined"
                }
                $global:LASTEXITCODE = 0
            }

            # 7l-08: Validate real scripts\Test_Windows_Upgrade_CI.ps1 ParamBlock AST, zero finally/catch exit 0, and expected negative isolation markers
            $selfCiAst = Test-SamAttScriptParamBlockAst -ScriptPath $PSCommandPath -ExpectedParameters @("WorkspaceRoot", "NodeExecutablePath", "ExpectedNodeVersion") -RequireParamBlock -RequireAscii -FailureCode "SELF_UPGRADE_CI_AST_INVALID"
            Assert-Condition ($selfCiAst.Ok -and $selfCiAst.HasParamBlock -and $selfCiAst.ParseErrorCount -eq 0) "7l-08: Test_Windows_Upgrade_CI.ps1 must pass full PS 5.1 AST + 7-bit ASCII validation"
            $selfCiText = [System.IO.File]::ReadAllText($PSCommandPath, [System.Text.UTF8Encoding]::new($false))
            Assert-Condition ($selfCiText -notmatch '(?is)\b(?:finally|catch)\s*\{[^}]*\bexit\s+0\b') "7l-08: Test_Windows_Upgrade_CI.ps1 must never place exit 0 inside finally or catch"
            Assert-Condition ($selfCiText.Contains('Invoke-WinCiExpectedNegativeAction') -and $selfCiText.Contains('Test9d:Stage4bExpectedFail')) "7l-08: Test_Windows_Upgrade_CI.ps1 must enforce shared negative isolation helper across Test 9d"
            Write-Host "[PASS] Consolidation Gate 7l (7l-01 .. 7l-08): Stage 4b isolation, boundary checks, visible cleanup & AST gate verified!" -ForegroundColor Green

            Assert-CiAncestryProofUnchanged -StageLabel "BeforeGate7m"

            # 7m. CI #103/CI #107 Regression Gate: PS 5.1 Provenance Binding, Modern/Legacy Metadata Verification, Non-.git Forward-Only Enforcement & Signing Context Isolation
            Write-Host "=== [Win CI Regression Gate 7m] PS 5.1 Provenance Binding, Metadata Contract, Forward-Only Protection & Signing Isolation ===" -ForegroundColor Cyan
            $ci103ProbeDir = Join-Path $ciTemp "ci103_probe"
            New-Item -ItemType Directory -Path $ci103ProbeDir -Force | Out-Null
            $ci103ProbeScript = Join-Path $ci103ProbeDir "probe_ci103_ps51.ps1"
            $ci103ProbeBody = @(
                'param([string]$BootstrapPath, [string]$StageScriptPath, [string]$WorkDir, [string]$TargetCommit, [string]$InstalledCommit, [string]$NodeExe, [string]$WorkspaceRoot, [string]$PolicyPath, [string]$EnvFilePath, [string]$ProofPath, [string]$ExpectedProofSha256)'
                '$ErrorActionPreference = "Stop"'
                '. $BootstrapPath'
                '$tokens = $null; $errs = $null'
                '$ast = [System.Management.Automation.Language.Parser]::ParseFile($StageScriptPath, [ref]$tokens, [ref]$errs)'
                'if ($errs.Count -gt 0) { throw "STAGE_AST_PARSE_ERROR: $($errs.Count)" }'
                '$provFnName = "Assert-" + "SamAtt" + "ProvenanceAndScannerManifest"'
                '$fnNodes = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and ($n.Name -in @("Assert-NoReparsePoint", $provFnName)) }, $true)'
                'foreach ($fn in $fnNodes) { Invoke-Expression $fn.Extent.Text }'
                '$validSha = ("a" * 64)'
                '$modernDir = Join-Path $WorkDir "modern_extracted"'
                'New-Item -ItemType Directory -Path (Join-Path $modernDir "ScannerReader") -Force | Out-Null'
                '[System.IO.File]::WriteAllText((Join-Path $modernDir "ScannerReader\ScannerTimeCli.exe"), "MOCK_SCANNER_EXE", [System.Text.UTF8Encoding]::new($false))'
                '# 7m-01: Empty ProvenancePath must NOT fail PS 5.1 parameter binding; must fail closed with PROVENANCE_REQUIRED'
                'Write-Output "[GATE-7M] START 7m-01"'
                '$e1 = ""'
                'try { [void](& $provFnName -ProvenancePath "" -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $modernDir) } catch { $e1 = $_.Exception.Message; if ($_.FullyQualifiedErrorId -match "ParameterArgumentValidationErrorEmptyStringNotAllowed") { throw "REGRESSION_EMPTY_STRING_BINDING: $_" } }'
                'if ($e1 -notmatch "^PROVENANCE_REQUIRED:") { throw "7m-01 expected PROVENANCE_REQUIRED, got: $e1" }'
                'Write-Output "[GATE-7M] PASS 7m-01"'
                '# 7m-02: Malformed build-provenance.json -> PROVENANCE_MALFORMED'
                'Write-Output "[GATE-7M] START 7m-02"'
                '$badProv = Join-Path $WorkDir "bad_prov.json"'
                '[System.IO.File]::WriteAllText($badProv, "{broken-json", [System.Text.UTF8Encoding]::new($false))'
                '$e2 = ""'
                'try { [void](& $provFnName -ProvenancePath $badProv -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $modernDir) } catch { $e2 = $_.Exception.Message }'
                'if ($e2 -notmatch "^PROVENANCE_MALFORMED:") { throw "7m-02 expected PROVENANCE_MALFORMED, got: $e2" }'
                'Write-Output "[GATE-7M] PASS 7m-02"'
                '# 7m-03: Provenance commit mismatch -> PROVENANCE_MISMATCH'
                'Write-Output "[GATE-7M] START 7m-03"'
                '$misProv = Join-Path $WorkDir "mis_prov.json"'
                '[System.IO.File]::WriteAllText($misProv, ("{`"commitSha`":`"" + ("b" * 40) + "`",`"archiveSha256`":`"$validSha`"}"), [System.Text.UTF8Encoding]::new($false))'
                '$e3 = ""'
                'try { [void](& $provFnName -ProvenancePath $misProv -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $modernDir) } catch { $e3 = $_.Exception.Message }'
                'if ($e3 -notmatch "^PROVENANCE_MISMATCH:") { throw "7m-03 expected PROVENANCE_MISMATCH, got: $e3" }'
                'Write-Output "[GATE-7M] PASS 7m-03"'
                '# 7m-04: Modern release with valid provenance but missing ScannerTimeCli.manifest.json -> SCANNER_MANIFEST_REQUIRED'
                'Write-Output "[GATE-7M] START 7m-04"'
                '$okProv = Join-Path $WorkDir "ok_prov.json"'
                '[System.IO.File]::WriteAllText($okProv, ("{`"sourceCommitSha`":`"$TargetCommit`",`"releasePackageSha256`":`"$validSha`"}"), [System.Text.UTF8Encoding]::new($false))'
                '$e4 = ""'
                'try { [void](& $provFnName -ProvenancePath $okProv -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $modernDir -ReleaseCapability "SCANNER_TIME_CAPABLE") } catch { $e4 = $_.Exception.Message }'
                'if ($e4 -notmatch "^SCANNER_MANIFEST_REQUIRED:") { throw "7m-04 expected SCANNER_MANIFEST_REQUIRED, got: $e4" }'
                'Write-Output "[GATE-7M] PASS 7m-04"'
                '# 7m-05: Modern release with bundled provenance and mismatched scanner manifest commit -> SCANNER_MANIFEST_MISMATCH'
                'Write-Output "[GATE-7M] START 7m-05"'
                '[System.IO.File]::WriteAllText((Join-Path $modernDir "build-provenance.json"), ("{`"commitSha`":`"$TargetCommit`"}"), [System.Text.UTF8Encoding]::new($false))'
                '[System.IO.File]::WriteAllText((Join-Path $modernDir "ScannerReader\ScannerTimeCli.manifest.json"), ("{`"buildProvenance`":{`"sourceCommitSha`":`"" + ("c" * 40) + "`"},`"files`":[]}"), [System.Text.UTF8Encoding]::new($false))'
                '$e5 = ""'
                'try { [void](& $provFnName -ProvenancePath "" -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $modernDir -ReleaseCapability "SCANNER_TIME_CAPABLE") } catch { $e5 = $_.Exception.Message }'
                'if ($e5 -notmatch "^SCANNER_MANIFEST_MISMATCH:") { throw "7m-05 expected SCANNER_MANIFEST_MISMATCH, got: $e5" }'
                'Write-Output "[GATE-7M] PASS 7m-05"'
                '# 7m-06: Explicitly authorized LEGACY_PRE_SCANNER_TIME without ScannerTimeCli -> LEGACY_COMPATIBILITY_AUTHORIZED'
                'Write-Output "[GATE-7M] START 7m-06"'
                '$legacyDir = Join-Path $WorkDir "legacy_extracted"'
                'New-Item -ItemType Directory -Path $legacyDir -Force | Out-Null'
                '$legRes = & $provFnName -ProvenancePath "" -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $legacyDir -ReleaseCapability "LEGACY_PRE_SCANNER_TIME" -AllowLegacyWithoutExternalMetadata'
                'if ($legRes.Mode -ne "LEGACY_COMPATIBILITY_AUTHORIZED") { throw "7m-06 expected LEGACY_COMPATIBILITY_AUTHORIZED, got $($legRes.Mode)" }'
                'Write-Output "[GATE-7M] PASS 7m-06"'
                '# 7m-07: Legacy archive masquerading with ScannerTimeCli.exe -> SCANNER_MANIFEST_MISMATCH'
                'Write-Output "[GATE-7M] START 7m-07"'
                '$e7 = ""'
                'try { [void](& $provFnName -ProvenancePath "" -TargetCommit $TargetCommit -ActualArchiveSha $validSha -ExtractedRootDir $modernDir -ReleaseCapability "LEGACY_PRE_SCANNER_TIME" -AllowLegacyWithoutExternalMetadata) } catch { $e7 = $_.Exception.Message }'
                'if ($e7 -notmatch "^SCANNER_MANIFEST_MISMATCH:") { throw "7m-07 expected SCANNER_MANIFEST_MISMATCH, got: $e7" }'
                'Write-Output "[GATE-7M] PASS 7m-07"'
                '# 7m-08: Non-.git forward-only ancestry verification via Invoke-SamAttForwardAncestryCheck'
                'function Write-Gate7mReleaseManifest {'
                '    param([string]$AppDir, [string]$CommitSha, [string]$Version = "2.0.0", [string]$Provenance = "ci106-gate7m-fixture")'
                '    $shortSha = if ($CommitSha.Length -ge 8) { $CommitSha.Substring(0, 8) } else { $CommitSha }'
                '    $manifestObj = [ordered]@{'
                '        serviceName    = "Sam_Att V2 Standalone"'
                '        version        = $Version'
                '        releaseId      = ("v{0}-{1}" -f $Version, $shortSha)'
                '        commitSha      = $CommitSha'
                '        buildTimestamp = "2026-12-01T00:00:00.000Z"'
                '        provenance     = $Provenance'
                '    }'
                '    $manifestJson = ($manifestObj | ConvertTo-Json -Depth 4).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"'
                '    [System.IO.File]::WriteAllText((Join-Path $AppDir "release-manifest.json"), $manifestJson, (New-Object System.Text.UTF8Encoding($false)))'
                '}'
                '$verRt = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $WorkDir -DeploymentsDir $WorkDir -ToolkitRoot $WorkspaceRoot'
                'Write-Output ("[GATE-7M] DIAG verifierRuntimeSource=" + $verRt.Source + " verifierRuntimeDir=" + $verRt.RuntimeDir)'
                '$nonGitApp = Join-Path $WorkDir "nongit_app"'
                'New-Item -ItemType Directory -Path $nonGitApp -Force | Out-Null'
                'Set-Content -Path (Join-Path $nonGitApp "package.json") -Value "{`"name`":`"sam-att`"}" -Encoding ASCII'
                '# 7m-08a: Missing release-manifest.json on existing app -> INVALID_INSTALLATION_IDENTITY'
                'Write-Output "[GATE-7M] START 7m-08a"'
                '$e8a = ""'
                'try { [void](Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath) } catch { $e8a = $_.Exception.Message }'
                'if ($e8a -notmatch "^INVALID_INSTALLATION_IDENTITY:") { throw "7m-08a expected INVALID_INSTALLATION_IDENTITY, got: $e8a" }'
                'Write-Output "[GATE-7M] PASS 7m-08a"'
                '# 7m-08a2: Incomplete release-manifest.json missing version -> INVALID_INSTALLATION_IDENTITY'
                'Write-Output "[GATE-7M] START 7m-08a2"'
                '[System.IO.File]::WriteAllText((Join-Path $nonGitApp "release-manifest.json"), ("{`"commitSha`":`"$TargetCommit`"}" + "`n"), (New-Object System.Text.UTF8Encoding($false)))'
                '$e8a2 = ""'
                'try { [void](Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath) } catch { $e8a2 = $_.Exception.Message }'
                'if ($e8a2 -notmatch "^INVALID_INSTALLATION_IDENTITY:") { throw "7m-08a2 expected INVALID_INSTALLATION_IDENTITY, got: $e8a2" }'
                'Write-Output "[GATE-7M] PASS 7m-08a2"'
                '# 7m-08a3: Invalid commitSha in release-manifest.json -> INVALID_INSTALLATION_IDENTITY'
                'Write-Output "[GATE-7M] START 7m-08a3"'
                'Write-Gate7mReleaseManifest -AppDir $nonGitApp -CommitSha "not-a-valid-commit-sha" -Version "2.0.0"'
                '$e8a3 = ""'
                'try { [void](Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath) } catch { $e8a3 = $_.Exception.Message }'
                'if ($e8a3 -notmatch "^INVALID_INSTALLATION_IDENTITY:") { throw "7m-08a3 expected INVALID_INSTALLATION_IDENTITY, got: $e8a3" }'
                'Write-Output "[GATE-7M] PASS 7m-08a3"'
                '# 7m-08b: Complete canonical release-manifest.json with commitSha == TargetCommit -> NO_UPDATE_AVAILABLE'
                'Write-Output "[GATE-7M] START 7m-08b"'
                'Write-Gate7mReleaseManifest -AppDir $nonGitApp -CommitSha $TargetCommit -Version "2.0.0"'
                '$e8b = ""'
                'try { [void](Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath) } catch { $e8b = $_.Exception.Message }'
                'if ($e8b -notmatch "^NO_UPDATE_AVAILABLE:") { throw "7m-08b expected NO_UPDATE_AVAILABLE, got: $e8b" }'
                'Write-Output "[GATE-7M] PASS 7m-08b"'
                '# 7m-08c: Complete canonical release-manifest.json with commitSha == InstalledCommit + bare boolean proof -> INVALID_ANCESTRY_PROOF'
                'Write-Output "[GATE-7M] START 7m-08c"'
                'Write-Gate7mReleaseManifest -AppDir $nonGitApp -CommitSha $InstalledCommit -Version "2.0.0"'
                '$bareBoolProof = Join-Path $WorkDir "bare_bool_proof.json"'
                '[System.IO.File]::WriteAllText($bareBoolProof, "true", (New-Object System.Text.UTF8Encoding($false)))'
                '$e8c = ""'
                'try { [void](Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath -ProofFilePath $bareBoolProof) } catch { $e8c = $_.Exception.Message }'
                'if ($e8c -notmatch "^INVALID_ANCESTRY_PROOF:") { throw "7m-08c expected INVALID_ANCESTRY_PROOF, got: $e8c" }'
                'Write-Output "[GATE-7M] PASS 7m-08c"'
                '# 7m-08c2: Complete canonical release-manifest.json with commitSha == InstalledCommit + tampered signed proof (separate file) -> INVALID_ANCESTRY_PROOF'
                'Write-Output "[GATE-7M] START 7m-08c2"'
                '$tamperedProofObj = (Get-Content -LiteralPath $ProofPath -Raw -Encoding UTF8) | ConvertFrom-Json'
                '$tamperedProofObj.hmacSignature = ("0" * 64)'
                '$tamperedProof = Join-Path $WorkDir "tampered_proof.json"'
                'if ([System.IO.Path]::GetFullPath($tamperedProof) -eq [System.IO.Path]::GetFullPath($ProofPath)) { throw "7m-08c2 tampered_proof.json must be separate from original ProofPath" }'
                '[System.IO.File]::WriteAllText($tamperedProof, (($tamperedProofObj | ConvertTo-Json -Depth 6).Replace("`r`n", "`n").Replace("`r", "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))'
                '$e8c2 = ""'
                'try { [void](Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath -ProofFilePath $tamperedProof) } catch { $e8c2 = $_.Exception.Message }'
                'if ($e8c2 -notmatch "^INVALID_ANCESTRY_PROOF:") { throw "7m-08c2 expected INVALID_ANCESTRY_PROOF, got: $e8c2" }'
                '$proofShaBefore8d = (Get-FileHash -LiteralPath $ProofPath -Algorithm SHA256).Hash.ToLowerInvariant()'
                'if (-not [string]::IsNullOrWhiteSpace($ExpectedProofSha256) -and $proofShaBefore8d -ne $ExpectedProofSha256.ToLowerInvariant()) { throw "7m-08c2 mutated original ProofPath: expected $ExpectedProofSha256, got $proofShaBefore8d" }'
                'Write-Output ("[GATE-7M] PASS 7m-08c2 proofFileSha256=" + $proofShaBefore8d)'
                '# 7m-08d: Complete canonical release-manifest.json (preserved from 7m-08c) + valid signed proof -> FORWARD_DESCENDANT'
                'Write-Output "[GATE-7M] START 7m-08d"'
                '$ok8d = Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath -ProofFilePath $ProofPath'
                'if (-not $ok8d.ok -or $ok8d.relation -ne "FORWARD_DESCENDANT") { throw "7m-08d expected FORWARD_DESCENDANT pass" }'
                'if ($ok8d.diagnostics.signingContextSource -ne "EXPLICIT_ENV_FILE:JWT_SECRET" -or $ok8d.diagnostics.explicitEnvFileSupplied -ne $true) { throw "7m-08d unexpected signingContextSource: $($ok8d.diagnostics.signingContextSource)" }'
                'Write-Output ("[GATE-7M] PASS 7m-08d signingContextSource=" + $ok8d.diagnostics.signingContextSource + " explicitEnvFileSupplied=" + $ok8d.diagnostics.explicitEnvFileSupplied + " envOverridePresent=" + $ok8d.diagnostics.envOverridePresent + " proofFileSha256=" + $ok8d.diagnostics.proofFileSha256 + " proofDigest=" + $ok8d.diagnostics.proofDigest + " canonicalPayloadDigest=" + $ok8d.diagnostics.canonicalPayloadDigest + " installedCommit=" + $ok8d.installedCommitSha + " targetCommit=" + $ok8d.targetCommitSha + " approvedReleaseId=" + $ok8d.diagnostics.approvedReleaseId + " verifierExitCode=" + $ok8d.verifierExitCode)'
                '# 7m-08e: Conflicting inherited JWT_SECRET + SAM_ATT_ANCESTRY_PROOF_SECRET + NODE_ENV=production + SAM_ATT_ENV_PATH must NOT override explicit -EnvFilePath'
                'Write-Output "[GATE-7M] START 7m-08e"'
                '$conflictEnvPath = Join-Path $WorkDir "conflicting_foreign.env"'
                '[System.IO.File]::WriteAllText($conflictEnvPath, ("JWT_SECRET=`"foreign_conflicting_env_secret_must_never_win_32b`"" + "`n"), (New-Object System.Text.UTF8Encoding($false)))'
                '$snap8e = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "SAM_ATT_ENV_PATH", "JWT_SECRET", "SAM_ATT_ANCESTRY_PROOF_SECRET")'
                'try {'
                '    [System.Environment]::SetEnvironmentVariable("NODE_ENV", "production", "Process")'
                '    [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $conflictEnvPath, "Process")'
                '    [System.Environment]::SetEnvironmentVariable("JWT_SECRET", "conflicting_process_jwt_secret_must_not_win_32b", "Process")'
                '    [System.Environment]::SetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", "conflicting_process_ancestry_secret_not_win_32b", "Process")'
                '    $ok8e = Invoke-SamAttForwardAncestryCheck -NodeExe $NodeExe -VerifierRuntime $verRt -ApprovedReleasesPath $PolicyPath -AppDir $nonGitApp -ApprovedReleaseId "rel-ci-upgrade" -TargetCommit $TargetCommit -EnvFilePath $EnvFilePath -ProofFilePath $ProofPath'
                '    if (-not $ok8e.ok -or $ok8e.relation -ne "FORWARD_DESCENDANT" -or $ok8e.diagnostics.signingContextSource -ne "EXPLICIT_ENV_FILE:JWT_SECRET" -or $ok8e.diagnostics.envOverridePresent -ne $true) { throw "7m-08e explicit -EnvFilePath must deterministically win over conflicting inherited env" }'
                '    Write-Output ("[GATE-7M] PASS 7m-08e signingContextSource=" + $ok8e.diagnostics.signingContextSource + " explicitEnvFileSupplied=" + $ok8e.diagnostics.explicitEnvFileSupplied + " envOverridePresent=" + $ok8e.diagnostics.envOverridePresent + " verifierExitCode=" + $ok8e.verifierExitCode)'
                '} finally {'
                '    Restore-SamAttProcessEnvSnapshot -Snapshot $snap8e'
                '}'
                'Write-Output "CI103_GATE_7M_PASS"'
                'exit 0'
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($ci103ProbeScript, ($ci103ProbeBody + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
            $gate7mAst = Test-SamAttScriptParamBlockAst -ScriptPath $ci103ProbeScript -ExpectedParameters @("BootstrapPath", "StageScriptPath", "WorkDir", "TargetCommit", "InstalledCommit", "NodeExe", "WorkspaceRoot", "PolicyPath", "EnvFilePath", "ProofPath", "ExpectedProofSha256") -RequireParamBlock -RequireAscii -FailureCode "CI103_GATE_7M_PROBE_AST_INVALID"
            Assert-Condition ($gate7mAst.Ok -and $gate7mAst.HasParamBlock -and $gate7mAst.ParseErrorCount -eq 0) "Gate 7m probe script must pass PS 5.1 AST + 7-bit ASCII validation"
            $gate7mEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "SAM_ATT_ENV_PATH", "SAM_ATT_ROOT", "JWT_SECRET", "SAM_ATT_ANCESTRY_PROOF_SECRET", "SAM_ATT_TEST_ISOLATION")
            $gate7mRes = $null
            try {
                foreach ($scrub7m in @("SAM_ATT_ENV_PATH", "JWT_SECRET", "SAM_ATT_ANCESTRY_PROOF_SECRET")) {
                    [System.Environment]::SetEnvironmentVariable($scrub7m, $null, "Process")
                }
                $gate7mRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                    "-File", $ci103ProbeScript,
                    "-BootstrapPath", $cleanBootstrapPs1,
                    "-StageScriptPath", $stageScriptClean,
                    "-WorkDir", $ci103ProbeDir,
                    "-TargetCommit", $targetCommit,
                    "-InstalledCommit", $installedCommit,
                    "-NodeExe", $nodeInfo.NodeExe,
                    "-WorkspaceRoot", $WorkspaceRoot,
                    "-PolicyPath", $policyPath,
                    "-EnvFilePath", $prodEnvFilePath,
                    "-ProofPath", $ciAncestryProofPath,
                    "-ExpectedProofSha256", $ciAncestryProofSha256
                ) -WorkingDirectory $ciTemp -FailureCode "CI103_GATE_7M_FAILED"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $gate7mEnvSnap
            }
            $gate7mCombinedOut = ($gate7mRes.StdOut + "`n" + $gate7mRes.StdErr)
            Assert-Condition ($gate7mRes.ExitCode -eq 0 -and ($gate7mRes.StdOut -match "CI103_GATE_7M_PASS")) "Gate 7m CI #103/107 PS 5.1 regression checks must pass: $gate7mCombinedOut"
            foreach ($expectedMarker in @("[GATE-7M] PASS 7m-08a", "[GATE-7M] PASS 7m-08a2", "[GATE-7M] PASS 7m-08a3", "[GATE-7M] PASS 7m-08b", "[GATE-7M] PASS 7m-08c", "[GATE-7M] PASS 7m-08c2", "[GATE-7M] PASS 7m-08d", "[GATE-7M] PASS 7m-08e")) {
                Assert-Condition ($gate7mRes.StdOut.Contains($expectedMarker)) "Gate 7m output missing required case marker '$expectedMarker'"
            }
            foreach ($forbiddenSecret in @("ci_upgrade_test_signing_secret_minimum_32_bytes_ok", "ext_ci_upgrade_test_signing_secret_32_bytes_ok", "foreign_conflicting_env_secret_must_never_win_32b", "conflicting_process_jwt_secret_must_not_win_32b", "conflicting_process_ancestry_secret_not_win_32b", 'Keep#Protected$Password123')) {
                Assert-Condition (-not $gate7mCombinedOut.Contains($forbiddenSecret)) "Gate 7m diagnostics must NEVER leak raw secrets!"
            }
            Assert-CiAncestryProofUnchanged -StageLabel "AfterGate7m"
            $global:LASTEXITCODE = 0
            Write-Host "[PASS] Regression Gate 7m (7m-01 .. 7m-08): PS 5.1 provenance binding, metadata, non-.git forward-only enforcement & signing context isolation (a..e) verified!" -ForegroundColor Green

            # 7n. Prebuilt Deployment Compatibility V1.0 Regression Gate on Windows PowerShell 5.1
            Write-Host "=== [Win CI Regression Gate 7n] Dual-Mode Prebuilt Classification, Manifest/Dist Checks & Upgrade_Production_Safe.ps1 AST ===" -ForegroundColor Cyan
            $upgradeSafePs1 = Join-Path $WorkspaceRoot "scripts\Upgrade_Production_Safe.ps1"
            $upgSafeAst = Test-SamAttScriptParamBlockAst -ScriptPath $upgradeSafePs1 -ExpectedParameters @("SamAttRoot", "BackupRootDir", "DeploymentsDir", "SourceArchivePath", "ApprovedReleaseId", "ApprovedReleasesPath", "TargetCommit", "DryRun") -RequireParamBlock -RequireAscii -FailureCode "UPGRADE_SAFE_AST_INVALID"
            Assert-Condition ($upgSafeAst.Ok -and $upgSafeAst.HasParamBlock -and $upgSafeAst.ParseErrorCount -eq 0) "7n-01: Upgrade_Production_Safe.ps1 must pass PS 5.1 AST + 7-bit ASCII validation"

            $pbStageProbe = Join-Path $ciTemp "gate7n_prebuilt_probe"
            New-Item -ItemType Directory -Path (Join-Path $pbStageProbe "backend\src\config"), (Join-Path $pbStageProbe "backend\src\database"), (Join-Path $pbStageProbe "backend\src\modules\deployment"), (Join-Path $pbStageProbe "database\migrations"), (Join-Path $pbStageProbe "dist\assets"), (Join-Path $pbStageProbe "Config") -Force | Out-Null
            Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\application.config.example.json") -Destination (Join-Path $pbStageProbe "Config\application.config.example.json") -Force
            Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\winsw-sam-att.template.xml") -Destination (Join-Path $pbStageProbe "Config\winsw-sam-att.template.xml") -Force
            Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "database\migrations\008_department_shift_submissions.sql") -Destination (Join-Path $pbStageProbe "database\migrations\008_department_shift_submissions.sql") -Force
            $utf8NoBom7n = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "package.json"), '{"name":"sam-att-v2-standalone","version":"2.0.0"}', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "server.ts"), 'export const ok = true;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "approved-releases.json"), '{"autoUpdate":false,"approvedReleases":[]}', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "build-provenance.json"), ("{`"commitSha`":`"$targetCommit`"}"), $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\app.ts"), 'export const createExpressApp = () => ({});', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\server.ts"), 'export const s = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\config\env.ts"), 'export const e = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\config\release.ts"), 'export const r = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\database\adapter.ts"), 'export const d = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\database\cli-preflight.ts"), 'export const p = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\modules\deployment\cli-stage.ts"), 'export const c = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\modules\deployment\isolatedStaging.ts"), 'export const i = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "backend\src\modules\deployment\releasePolicy.ts"), 'export const rp = 1;', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "dist\index.html"), '<!doctype html><html><body><script type="module" src="./assets/index.js"></script></body></html>', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "dist\assets\index.js"), 'console.log("ok");', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "release-manifest.json"), ("{`"schemaVersion`":1,`"version`":`"2.0.0`",`"commitSha`":`"$targetCommit`",`"prebuilt`":true,`"selfContained`":false,`"autoUpdate`":false}"), $utf8NoBom7n)
            $pbMap7n = [ordered]@{}
            foreach ($pf7n in @(Get-ChildItem -LiteralPath $pbStageProbe -Recurse -File | Sort-Object FullName)) {
                $rel7n = Get-SamAttCanonicalRelativePath -BaseDir $pbStageProbe -FullPath $pf7n.FullName -FailureCode "GATE7N_RELPATH_ERROR"
                $pbMap7n[$rel7n] = (Get-FileHash -LiteralPath $pf7n.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            }
            $pbIntJson = ([ordered]@{ schemaVersion = 1; algorithm = "SHA-256"; fileCount = $pbMap7n.Count; files = $pbMap7n } | ConvertTo-Json -Depth 4) + "`n"
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), $pbIntJson, $utf8NoBom7n)

            $pbClass7n = Resolve-SamAttPackageDeploymentMode -RootDir $pbStageProbe -ExpectedCommitSha $targetCommit -FailureCode "GATE7N_PREBUILT_FAIL"
            Assert-Condition ($pbClass7n.Mode -eq "VERIFIED_PREBUILT" -and $pbClass7n.IsPrebuilt) "7n-02: Prebuilt fixture without vite.config.ts/index.html must classify as VERIFIED_PREBUILT"
            Assert-SamAttRequiredFilesComplete -RootDir $pbStageProbe -RequireDist -PackageMode AUTO -FailureCode "GATE7N_REQ_FAIL"

            # 7n-02b: CI #154 regression guard - Windows 8.3 short path ($env:TEMP / GetShortPathNameW) vs long path MUST never corrupt manifest relative paths (e.g. 'obe/approved-releases.json')
            $shortProbeBuf = New-Object System.Text.StringBuilder(4096)
            $shortProbeLen = [SamAttWin32PathUtil]::GetShortPathNameW($pbStageProbe, $shortProbeBuf, [uint32]4096)
            $pbStageProbeShort = if ($shortProbeLen -gt 0) { $shortProbeBuf.ToString() } else { Join-Path $ciTempRaw "gate7n_prebuilt_probe" }
            $longApprovedChild = Resolve-SamAttCanonicalLongPath -Path (Join-Path $pbStageProbe "approved-releases.json")
            $relFromShortBase = Get-SamAttCanonicalRelativePath -BaseDir $pbStageProbeShort -FullPath $longApprovedChild -FailureCode "GATE7N_SHORTPATH_REL_ERROR"
            Assert-Condition ($relFromShortBase -ceq "approved-releases.json") "7n-02b: Short-path base vs long-path child must resolve to exact 'approved-releases.json' (got '$relFromShortBase')"
            $intValid7n = Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbeShort
            Assert-Condition ($intValid7n.Ok -eq $true -and [int]$intValid7n.VerifiedFileCount -gt 0 -and [int]$intValid7n.VerifiedFileCount -eq $pbMap7n.Count -and [int]$intValid7n.FileCount -eq $pbMap7n.Count) "7n-02b: Assert-SamAttFileIntegrityManifestValid with 8.3 short-path RootDir must report exact VerifiedFileCount=$($pbMap7n.Count) (got $($intValid7n.VerifiedFileCount))"
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:OutsideBaseRelPath" -RequiredErrorPatterns @("RELATIVE_PATH_BASE_MISMATCH") -Action {
                Get-SamAttCanonicalRelativePath -BaseDir $pbStageProbe -FullPath (Join-Path $WorkspaceRoot "package.json")
            })

            # Negative 7n-a (1..6): tamper server.ts, empty manifest, malformed hash, missing listed file, duplicate normalized path, traversal path
            $origServer7n = [System.IO.File]::ReadAllText((Join-Path $pbStageProbe "server.ts"), [System.Text.Encoding]::UTF8)
            $origMan7n = [System.IO.File]::ReadAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), [System.Text.Encoding]::UTF8)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "server.ts"), 'export const tampered = true;', $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:ManifestTamper" -RequiredErrorPatterns @("PREBUILT_INTEGRITY_HASH_MISMATCH") -Action {
                Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
            })
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "server.ts"), $origServer7n, $utf8NoBom7n)

            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), '{"schemaVersion":1,"algorithm":"SHA-256","fileCount":0,"files":{}}', $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:EmptyManifest" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
                Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
            })
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), '{"schemaVersion":1,"algorithm":"SHA-256","fileCount":1,"files":{"server.ts":"not-a-valid-sha256"}}', $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:MalformedHash" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
                Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
            })
            $missingSha7n = ("a" * 64)
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), ("{`"schemaVersion`":1,`"algorithm`":`"SHA-256`",`"fileCount`":1,`"files`":{`"does-not-exist.ts`":`"$missingSha7n`"}}"), $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:MissingListedFile" -RequiredErrorPatterns @("PREBUILT_INTEGRITY_HASH_MISMATCH") -Action {
                Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
            })
            $appSha7n = $pbMap7n["backend/src/app.ts"]
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), ("{`"schemaVersion`":1,`"algorithm`":`"SHA-256`",`"fileCount`":2,`"files`":{`"backend/src/app.ts`":`"$appSha7n`",`"backend\\src\\app.ts`":`"$appSha7n`"}}"), $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:DuplicateNormalizedPath" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
                Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
            })
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), ("{`"schemaVersion`":1,`"algorithm`":`"SHA-256`",`"fileCount`":1,`"files`":{`"../escape.txt`":`"$missingSha7n`"}}"), $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:TraversalPath" -RequiredErrorPatterns @("INVALID_INTEGRITY_MANIFEST") -Action {
                Assert-SamAttFileIntegrityManifestValid -RootDir $pbStageProbe
            })
            [System.IO.File]::WriteAllText((Join-Path $pbStageProbe "file-integrity-manifest.json"), $origMan7n, $utf8NoBom7n)

            # 7n-02c-copy-policy: V1.0.7 Scoped Robocopy Regression Tests (AppRoot protection vs SourceSubtree backend\src\config preservation)
            $cpTestRoot = Join-Path $ciTemp "gate7n_copy_policy"
            $cpSrcRoot  = Join-Path $cpTestRoot "src_app"
            $cpDstApp   = Join-Path $cpTestRoot "dst_app"
            $cpDstSub   = Join-Path $cpTestRoot "dst_backend_src"
            New-Item -ItemType Directory -Path (Join-Path $cpSrcRoot "Config"), (Join-Path $cpSrcRoot "Certs"), (Join-Path $cpSrcRoot "Logs"), (Join-Path $cpSrcRoot "State"), (Join-Path $cpSrcRoot "Data"), (Join-Path $cpSrcRoot "backend\src\config\nested"), (Join-Path $cpSrcRoot "backend\src\database"), (Join-Path $cpDstApp "Config"), (Join-Path $cpDstApp "Certs") -Force | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Config\.env"), "JWT_SECRET=source_secret_must_never_copy`r`n", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Certs\server.key"), "SOURCE-PRIVATE-KEY-NEVER-COPY", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Certs\server.pem"), "SOURCE-PEM-NEVER-COPY", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Logs\app.log"), "runtime-log-line", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "State\scanner.lock"), "runtime-lock", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Data\prod.sqlite"), "sqlite-bytes", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "Data\prod.sqlite-wal"), "sqlite-wal-bytes", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\env.ts"), "export const loadConfig = () => ({ ok: true });", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\release.ts"), "export const releaseInfo = 'v2';", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\nested\deep.ts"), "export const deep = 42;", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\database\cli-migrate.ts"), "export const migrate = true;", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\.env"), "STRAY_SECRET=must_be_excluded", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\leak.key"), "STRAY_KEY=must_be_excluded", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpSrcRoot "backend\src\config\temp.sqlite"), "STRAY_DB=must_be_excluded", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpDstApp "Config\.env"), "JWT_SECRET=existing_prod_config_must_stay_untouched`r`n", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $cpDstApp "Certs\server.key"), "EXISTING-PROD-KEY-UNTOUCHED", $utf8NoBom7n)
            $preDstEnvSha7n = (Get-FileHash -LiteralPath (Join-Path $cpDstApp "Config\.env") -Algorithm SHA256).Hash.ToLowerInvariant()
            $preDstKeySha7n = (Get-FileHash -LiteralPath (Join-Path $cpDstApp "Certs\server.key") -Algorithm SHA256).Hash.ToLowerInvariant()
            $srcEnvTsSha7n  = (Get-FileHash -LiteralPath (Join-Path $cpSrcRoot "backend\src\config\env.ts") -Algorithm SHA256).Hash.ToLowerInvariant()
            $srcRelTsSha7n  = (Get-FileHash -LiteralPath (Join-Path $cpSrcRoot "backend\src\config\release.ts") -Algorithm SHA256).Hash.ToLowerInvariant()
            $srcDeepTsSha7n = (Get-FileHash -LiteralPath (Join-Path $cpSrcRoot "backend\src\config\nested\deep.ts") -Algorithm SHA256).Hash.ToLowerInvariant()

            Invoke-SamAttRobocopyMirror -SourceDir $cpSrcRoot -DestDir $cpDstApp -CopyScope AppRoot -Mirror -FailureCode "GATE7N_COPY_POLICY_APPROOT"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "Config\.env") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preDstEnvSha7n) "7n-02c: AppRoot copy must leave destination Config\.env untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "Certs\server.key") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preDstKeySha7n) "7n-02c: AppRoot copy must leave destination Certs\server.key untouched"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Certs\server.pem"))) "7n-02c: AppRoot copy must exclude Certs\server.pem"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Logs\app.log"))) "7n-02c: AppRoot copy must exclude root Logs"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "State\scanner.lock"))) "7n-02c: AppRoot copy must exclude root State"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "Data\prod.sqlite"))) "7n-02c: AppRoot copy must exclude SQLite DB files"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "backend\src\config\env.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcEnvTsSha7n) "7n-02c: AppRoot copy must preserve backend\src\config\env.ts"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "backend\src\config\release.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcRelTsSha7n) "7n-02c: AppRoot copy must preserve backend\src\config\release.ts"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstApp "backend\src\config\nested\deep.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcDeepTsSha7n) "7n-02c: AppRoot copy must preserve nested backend\src\config\nested\deep.ts"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "backend\src\config\.env"))) "7n-02c: AppRoot copy must exclude stray .env"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstApp "backend\src\config\leak.key"))) "7n-02c: AppRoot copy must exclude stray .key"

            Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $cpSrcRoot "backend\src") -DestDir $cpDstSub -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_COPY_POLICY_SUBTREE"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstSub "config\env.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcEnvTsSha7n) "7n-02c: SourceSubtree copy must preserve config\env.ts"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstSub "config\release.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcRelTsSha7n) "7n-02c: SourceSubtree copy must preserve config\release.ts"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $cpDstSub "config\nested\deep.ts") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $srcDeepTsSha7n) "7n-02c: SourceSubtree copy must preserve nested config\nested\deep.ts"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstSub "config\.env"))) "7n-02c: SourceSubtree copy must exclude stray .env"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstSub "config\leak.key"))) "7n-02c: SourceSubtree copy must exclude stray .key"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $cpDstSub "config\temp.sqlite"))) "7n-02c: SourceSubtree copy must exclude stray .sqlite"
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:InvalidSubtreeTemplates" -RequiredErrorPatterns @("CopyScope is AppRoot") -Action {
                Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $cpSrcRoot "backend\src") -DestDir $cpDstSub -CopyScope SourceSubtree -IncludeApprovedConfigTemplates -FailureCode "GATE7N_COPY_POLICY_GUARD"
            })

            # Negative 7n-b: nested winsw.sha256 tamper -> PRIVATE_RUNTIME_HASH_MISMATCH
            $rtProbe7n = Join-Path $ciTemp "gate7n_rt_probe"
            New-Item -ItemType Directory -Path (Join-Path $rtProbe7n "Runtime\Node"), (Join-Path $rtProbe7n "Service\WinSW") -Force | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Runtime\Node\node.exe"), "stub-node-binary", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Service\WinSW\SamAttV2Standalone.exe"), "stub-winsw-binary", $utf8NoBom7n)
            $stubNodeSha7n = (Get-FileHash -LiteralPath (Join-Path $rtProbe7n "Runtime\Node\node.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
            $stubWinSha7n  = (Get-FileHash -LiteralPath (Join-Path $rtProbe7n "Service\WinSW\SamAttV2Standalone.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
            $rtManOk7n = ([ordered]@{ nodeVersion = "v26.13.1"; nodeArch = "x64"; nodeExeSha256 = $stubNodeSha7n; winsw = [ordered]@{ sha256 = $stubWinSha7n } } | ConvertTo-Json -Depth 4)
            [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Runtime\Node\runtime-manifest.json"), $rtManOk7n, $utf8NoBom7n)
            $rtRes7n = Assert-SamAttPrivateRuntimeManifestValid -RootDir $rtProbe7n
            Assert-Condition ($rtRes7n.Ok -eq $true -and $rtRes7n.WinswSha256 -eq $stubWinSha7n) "7n-03: Nested winsw.sha256 must verify cleanly"
            [System.IO.File]::WriteAllText((Join-Path $rtProbe7n "Service\WinSW\SamAttV2Standalone.exe"), "tampered-winsw-binary", $utf8NoBom7n)
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:WinswNestedHashTamper" -RequiredErrorPatterns @("PRIVATE_RUNTIME_HASH_MISMATCH") -Action {
                Assert-SamAttPrivateRuntimeManifestValid -RootDir $rtProbe7n
            })

            # Negative 7n-c: tamper dist asset -> PREBUILT_DIST_ASSET_MISSING; missing dist/index.html -> PREBUILT_DIST_INDEX_MISSING
            Remove-Item -LiteralPath (Join-Path $pbStageProbe "dist\assets\index.js") -Force
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:MissingDistAsset" -RequiredErrorPatterns @("PREBUILT_DIST_ASSET_MISSING") -Action {
                Assert-SamAttDistAssetsComplete -RootDir $pbStageProbe
            })
            Remove-Item -LiteralPath (Join-Path $pbStageProbe "dist\index.html") -Force
            [void](Invoke-WinCiExpectedNegativeAction -SiteName "Gate7n:MissingDistIndex" -RequiredErrorPatterns @("PREBUILT_DIST_INDEX_MISSING") -Action {
                Assert-SamAttDistAssetsComplete -RootDir $pbStageProbe
            })

            # Helper: verify unified fail-closed DryRun JSON contract on Windows PowerShell 5.1
            function Assert-Gate7nDryRunFailClosed {
                param(
                    [Parameter(Mandatory = $true)][string]$CaseId,
                    [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$ScriptArguments,
                    [Parameter(Mandatory = $true)][string[]]$ExpectedFailedChecks,
                    [bool]$ExpectedReadOnlyVerified = $true,
                    [string]$ExpectedErrorCode = "",
                    [string]$ExpectedDetailPattern = "",
                    [switch]$RequireExactFailedChecks,
                    [string[]]$MustPassChecks = @()
                )
                $res = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments (@(
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                    "-File", $upgradeSafePs1
                ) + $ScriptArguments + @("-DryRun", "-Json")) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode ("GATE7N_DRYRUN_NEG_" + ($CaseId -replace '[^A-Za-z0-9_]', '_'))
                $exitCode = [int]$res.ExitCode
                $global:LASTEXITCODE = 0
                $rawOut = ($res.StdOut | Out-String).Trim()
                $rawErr = ($res.StdErr | Out-String).Trim()
                $diagSnap = "ExitCode=$exitCode; StdOut=[$rawOut]; StdErr=[$rawErr]"
                Assert-Condition ($exitCode -eq 1) "${CaseId}: DryRun fail-closed must exit 1 ($diagSnap)"
                Assert-Condition (-not [string]::IsNullOrWhiteSpace($rawOut)) "${CaseId}: DryRun fail-closed StdOut must contain JSON, not empty output ($diagSnap)"
                Assert-Condition ($rawOut.StartsWith("{") -and $rawOut.EndsWith("}")) "${CaseId}: DryRun -Json StdOut must be a single clean JSON object with no mixed logs ($diagSnap)"
                $parsed = $null
                try {
                    $parsed = $rawOut | ConvertFrom-Json
                } catch {
                    Assert-Condition $false "${CaseId}: DryRun StdOut is not valid JSON ($($_.Exception.Message)): $diagSnap"
                }
                Assert-Condition ($null -ne $parsed) "${CaseId}: Parsed DryRun JSON must not be null ($diagSnap)"
                Assert-Condition ($parsed.ok -eq $false -and $parsed.dryRun -eq $true -and $parsed.allPreconditionsVerified -eq $false) "${CaseId}: DryRun fail-closed JSON must report ok=false, dryRun=true, allPreconditionsVerified=false ($diagSnap)"
                $fcList = @($parsed.failedChecks)
                Assert-Condition ($fcList.Count -gt 0) "${CaseId}: DryRun fail-closed JSON must report non-empty failedChecks ($diagSnap)"
                foreach ($expFc in $ExpectedFailedChecks) {
                    Assert-Condition ($fcList -contains $expFc) "${CaseId}: failedChecks must include '$expFc' (got [$($fcList -join ', ')]): $diagSnap"
                }
                if ($RequireExactFailedChecks) {
                    Assert-Condition ($fcList.Count -eq $ExpectedFailedChecks.Count) "${CaseId}: failedChecks must match EXACTLY [$($ExpectedFailedChecks -join ', ')] with no unrelated failures (got [$($fcList -join ', ')]): $diagSnap"
                }
                Assert-Condition ($null -ne $parsed.checks) "${CaseId}: DryRun JSON must include checks object ($diagSnap)"
                foreach ($reqCheckKey in @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")) {
                    Assert-Condition ($null -ne $parsed.checks.PSObject.Properties[$reqCheckKey]) "${CaseId}: DryRun checks object missing '$reqCheckKey' ($diagSnap)"
                }
                foreach ($mpCheck in $MustPassChecks) {
                    if ([string]::IsNullOrWhiteSpace($mpCheck)) { continue }
                    Assert-Condition ($parsed.checks.$mpCheck.ok -eq $true) "${CaseId}: Unrelated check '$mpCheck' must PASS (got status='$($parsed.checks.$mpCheck.status)', detail='$($parsed.checks.$mpCheck.detail)'): $diagSnap"
                }
                Assert-Condition ($parsed.readOnlyVerified -is [bool] -and $parsed.readOnlyVerified -eq $ExpectedReadOnlyVerified) "${CaseId}: DryRun readOnlyVerified must equal $ExpectedReadOnlyVerified (got '$($parsed.readOnlyVerified)'): $diagSnap"
                if ($ExpectedReadOnlyVerified -and $null -ne $parsed.PSObject.Properties["readOnlyMutations"]) {
                    Assert-Condition (@($parsed.readOnlyMutations).Count -eq 0) "${CaseId}: DryRun readOnlyMutations must be empty when readOnlyVerified=true ($diagSnap)"
                }
                if (-not [string]::IsNullOrWhiteSpace($ExpectedErrorCode)) {
                    Assert-Condition ([string]$parsed.errorCode -eq $ExpectedErrorCode) "${CaseId}: Expected errorCode '$ExpectedErrorCode', got '$($parsed.errorCode)' ($diagSnap)"
                }
                if (-not [string]::IsNullOrWhiteSpace($ExpectedDetailPattern)) {
                    $detailCorpus = [string]$parsed.error
                    foreach ($expFc in $ExpectedFailedChecks) {
                        if ($null -ne $parsed.checks.PSObject.Properties[$expFc] -and $null -ne $parsed.checks.$expFc.PSObject.Properties["detail"]) {
                            $detailCorpus += " " + [string]$parsed.checks.$expFc.detail
                        }
                    }
                    Assert-Condition ($detailCorpus -match $ExpectedDetailPattern) "${CaseId}: Expected failure detail matching '$ExpectedDetailPattern' (got '$detailCorpus'): $diagSnap"
                }
                foreach ($secTok in @("gate7n_real_dryrun_ephemeral_secret_32bytes_ok", "ci_upgrade_test_signing_secret_minimum_32_bytes_ok", 'Keep#Protected$Password123')) {
                    Assert-Condition ((-not $rawOut.Contains($secTok)) -and (-not $rawErr.Contains($secTok))) "${CaseId}: DryRun output must NEVER leak raw secrets!"
                }
                return $parsed
            }

            # 7n-04a: Upgrade_Production_Safe.ps1 -DryRun -Json MUST fail closed (exit 1) when archive/releaseId preconditions are missing (no stub ok=true)
            $upgDryFailObj = Assert-Gate7nDryRunFailClosed -CaseId "7n-04a" -ScriptArguments @(
                "-SamAttRoot", $prodRoot,
                "-DeploymentsDir", $prodDeploy
            ) -ExpectedFailedChecks @("approvedReleasePolicy", "artifactSha256") -ExpectedReadOnlyVerified $true

            # 7n-04a-early: CI #157 / #158 regression guard - empty/whitespace -DeploymentsDir and floating ref MUST reach Upgrade_Production_Safe.ps1 and emit parseable fail-closed DryRun JSON
            [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04a-empty-deployments" -ScriptArguments @(
                "-SamAttRoot", $prodRoot,
                "-DeploymentsDir", ""
            ) -ExpectedFailedChecks @("preValidation") -ExpectedReadOnlyVerified $false -ExpectedErrorCode "INVALID_REQUIRED_PATH")
            [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04a-whitespace-deployments" -ScriptArguments @(
                "-SamAttRoot", $prodRoot,
                "-DeploymentsDir", "   "
            ) -ExpectedFailedChecks @("preValidation") -ExpectedReadOnlyVerified $false -ExpectedErrorCode "INVALID_REQUIRED_PATH")
            [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04a-floating-ref" -ScriptArguments @(
                "-SamAttRoot", $prodRoot,
                "-DeploymentsDir", $prodDeploy,
                "-TargetCommit", "main"
            ) -ExpectedFailedChecks @("preValidation") -ExpectedReadOnlyVerified $false -ExpectedErrorCode "FLOATING_REF_FORBIDDEN")

            # 7n-04a-argv-roundtrip: V1.0.5 native argument transport round-trip verification across Format-WindowsArgvString -> ProcessStartInfo -> powershell.exe -File & node.exe
            $argvProbeDir = Join-Path $ciTemp "gate7n_argv_roundtrip"
            New-Item -ItemType Directory -Path $argvProbeDir -Force | Out-Null
            $argvProbePs1 = Join-Path $argvProbeDir "probe_argv_roundtrip.ps1"
            $argvProbeSrc = @(
                'param(',
                '    [AllowEmptyString()][string]$EmptyVal = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$SpaceOnlyVal = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$SpacedPath = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$QuotedVal = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$TrailingSlashSpaced = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$TrailingSlashPlain = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$WinAbsPath = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$UnicodePath = "DEFAULT_NOT_BOUND",',
                '    [AllowEmptyString()][string]$OptionalVal = "OPTIONAL_DEFAULT_SENTINEL"',
                ')',
                '$b64 = [ordered]@{',
                '    EmptyVal            = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($EmptyVal))',
                '    SpaceOnlyVal        = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($SpaceOnlyVal))',
                '    SpacedPath          = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($SpacedPath))',
                '    QuotedVal           = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($QuotedVal))',
                '    TrailingSlashSpaced = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($TrailingSlashSpaced))',
                '    TrailingSlashPlain  = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($TrailingSlashPlain))',
                '    WinAbsPath          = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($WinAbsPath))',
                '    UnicodePath         = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($UnicodePath))',
                '    OptionalVal         = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($OptionalVal))',
                '}',
                'Write-Output ($b64 | ConvertTo-Json -Compress)'
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($argvProbePs1, ($argvProbeSrc + "`r`n"), $utf8NoBom7n)
            $unicodeTestPath7n = "C:\Temp\SamAtt_" + [char]0x0E17 + [char]0x0E14 + [char]0x0E2A + [char]0x0E2D + [char]0x0E1A + "_" + [char]0x03B1 + [char]0x03B2
            $expectedArgvMap7n = [ordered]@{
                EmptyVal            = ""
                SpaceOnlyVal        = "   "
                SpacedPath          = "C:\Program Files\Sam Att\Deploy Dir"
                QuotedVal           = 'arg "quoted" value'
                TrailingSlashSpaced = "C:\Dir With Space\"
                TrailingSlashPlain  = "C:\PlainDir\"
                WinAbsPath          = "D:\WebApps\Sam_Att"
                UnicodePath         = $unicodeTestPath7n
                OptionalVal         = "OPTIONAL_DEFAULT_SENTINEL"
            }
            $psArgvProbeRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $argvProbePs1,
                "-EmptyVal", $expectedArgvMap7n.EmptyVal,
                "-SpaceOnlyVal", $expectedArgvMap7n.SpaceOnlyVal,
                "-SpacedPath", $expectedArgvMap7n.SpacedPath,
                "-QuotedVal", $expectedArgvMap7n.QuotedVal,
                "-TrailingSlashSpaced", $expectedArgvMap7n.TrailingSlashSpaced,
                "-TrailingSlashPlain", $expectedArgvMap7n.TrailingSlashPlain,
                "-WinAbsPath", $expectedArgvMap7n.WinAbsPath,
                "-UnicodePath", $expectedArgvMap7n.UnicodePath
            ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_ARGV_ROUNDTRIP_PS_FAILED"
            $psArgvObj = ($psArgvProbeRes.StdOut | Out-String).Trim() | ConvertFrom-Json
            foreach ($ak in $expectedArgvMap7n.Keys) {
                $decodedVal = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$psArgvObj.$ak))
                Assert-Condition ($decodedVal -ceq $expectedArgvMap7n[$ak]) ("7n-04a-argv-roundtrip (PS51): Argument '{0}' mismatch (expected len={1}, got len={2})" -f $ak, $expectedArgvMap7n[$ak].Length, $decodedVal.Length)
            }
            # Mode 1: node -e SCRIPT -- ARGUMENTS (user arguments begin at process.argv.slice(1))
            $nodeEvalArgvJs = 'const args = process.argv.slice(1); console.log(JSON.stringify({ mode: "eval", argc: args.length, argv: args.map(s => Buffer.from(s, "utf8").toString("base64")) }));'
            # Mode 2: node probe.cjs ARGUMENTS (user arguments begin at process.argv.slice(2))
            $nodeScriptProbePath = Join-Path $argvProbeDir "probe_argv_roundtrip.cjs"
            $nodeScriptProbeSrc = 'const args = process.argv.slice(2);' + "`n" + 'console.log(JSON.stringify({ mode: "script", argc: args.length, argv: args.map(s => Buffer.from(s, "utf8").toString("base64")) }));' + "`n"
            [System.IO.File]::WriteAllText($nodeScriptProbePath, $nodeScriptProbeSrc, $utf8NoBom7n)
            $nodeArgvProbeInputs = @(
                $expectedArgvMap7n.EmptyVal,
                $expectedArgvMap7n.SpaceOnlyVal,
                $expectedArgvMap7n.SpacedPath,
                $expectedArgvMap7n.QuotedVal,
                $expectedArgvMap7n.TrailingSlashSpaced,
                $expectedArgvMap7n.TrailingSlashPlain,
                $expectedArgvMap7n.WinAbsPath,
                $expectedArgvMap7n.UnicodePath
            )
            foreach ($nodeProbeMode in @(
                @{ Label = "Node-Eval"; ExpectedMode = "eval"; Args = (@("-e", $nodeEvalArgvJs, "--") + $nodeArgvProbeInputs) },
                @{ Label = "Node-Script"; ExpectedMode = "script"; Args = (@($nodeScriptProbePath) + $nodeArgvProbeInputs) }
            )) {
                $nodeArgvRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments $nodeProbeMode.Args -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode ("GATE7N_ARGV_ROUNDTRIP_" + ($nodeProbeMode.ExpectedMode.ToUpperInvariant()))
                $nodeExitCode = [int]$nodeArgvRes.ExitCode
                $global:LASTEXITCODE = 0
                $nodeRawOut = ($nodeArgvRes.StdOut | Out-String).Trim()
                $nodeRawErr = ($nodeArgvRes.StdErr | Out-String).Trim()
                $nodeDiag = "Mode=$($nodeProbeMode.Label); ExitCode=$nodeExitCode; StdOut=[$nodeRawOut]; StdErr=[$nodeRawErr]"
                Assert-Condition ($nodeExitCode -eq 0) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Node.js probe must exit 0 ($nodeDiag)"
                Assert-Condition ($nodeRawOut.StartsWith("{") -and $nodeRawOut.EndsWith("}")) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Node.js probe must output a structured JSON object ($nodeDiag)"
                $nodeArgvObj = $nodeRawOut | ConvertFrom-Json
                Assert-Condition ($null -ne $nodeArgvObj -and ([string]$nodeArgvObj.mode -eq $nodeProbeMode.ExpectedMode)) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): JSON mode mismatch ($nodeDiag)"
                Assert-Condition ([int]$nodeArgvObj.argc -eq $nodeArgvProbeInputs.Count) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Expected argc=$($nodeArgvProbeInputs.Count), got '$($nodeArgvObj.argc)' ($nodeDiag)"
                $nodeArgvList = @($nodeArgvObj.argv)
                Assert-Condition ($nodeArgvList.Count -eq $nodeArgvProbeInputs.Count) "7n-04a-argv-roundtrip ($($nodeProbeMode.Label)): Expected $($nodeArgvProbeInputs.Count) argv elements, got $($nodeArgvList.Count) ($nodeDiag)"
                for ($ai = 0; $ai -lt $nodeArgvProbeInputs.Count; $ai++) {
                    $b64Item = [string]$nodeArgvList[$ai]
                    $decNodeVal = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64Item))
                    Assert-Condition ($decNodeVal -ceq $nodeArgvProbeInputs[$ai]) ("7n-04a-argv-roundtrip ({0}): argv[{1}] mismatch (expected len={2}, got len={3}; {4})" -f $nodeProbeMode.Label, $ai, $nodeArgvProbeInputs[$ai].Length, $decNodeVal.Length, $nodeDiag)
                }
            }

            # 7n-04b: Real 12-check read-only DryRun PASS against a valid prebuilt ZIP + isolated SQLite DB with ZERO host mutations
            $dry7nRoot = Join-Path $ciTemp "gate7n_real_dryrun"
            $dry7nPkg  = Join-Path $dry7nRoot "pkg"
            $dry7nSam  = Join-Path $dry7nRoot "Sam_Att"
            $dry7nDep  = Join-Path $dry7nRoot "Deployments"
            $dry7nBak  = Join-Path $dry7nRoot "Backups"
            New-Item -ItemType Directory -Path (Join-Path $dry7nSam "Config"), (Join-Path $dry7nSam "Certs"), (Join-Path $dry7nSam "Data"), (Join-Path $dry7nDep "worker\scripts"), (Join-Path $dry7nDep "bootstrap\runtime"), $dry7nBak -Force | Out-Null
            Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "scripts\LifecycleLock.ps1") -Destination (Join-Path $dry7nDep "worker\scripts\LifecycleLock.ps1") -Force
            [System.IO.File]::WriteAllText((Join-Path $dry7nDep "worker\sentinel_worker.txt"), "worker-preupgrade-v1", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json"), '{"commit":"cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4"}', $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $dry7nDep "bootstrap\runtime\sentinel_boot.txt"), "boot-preupgrade-v1", $utf8NoBom7n)

            $dry7nSqlite = (Join-Path $dry7nSam "Data\dry7n.sqlite").Replace('\', '/')
            $dry7nSqliteWin = Join-Path $dry7nSam "Data\dry7n.sqlite"
            $dry7nEnvPath = Join-Path $dry7nSam "Config\.env"
            $dry7nEnvBody = @(
                "NODE_ENV=development",
                "SAM_ATT_DB_ENGINE=sqlite_sandbox",
                "SAM_ATT_DATA_MODE=REAL",
                "SAM_ATT_SQLITE_PATH=$dry7nSqlite",
                'JWT_SECRET="gate7n_real_dryrun_ephemeral_secret_32bytes_ok"'
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($dry7nEnvPath, ($dry7nEnvBody + "`r`n"), $utf8NoBom7n)

            # Seed dry7n SQLite DB to schema 008 using repo node + tsx
            $dry7nTsxUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $WorkspaceRoot "node_modules\tsx\dist\loader.mjs")
            $dry7nSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
            try {
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $dry7nEnvPath, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "1", "Process")
                $seedDry7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $dry7nTsxUri, "backend/src/database/cli-migrate.ts", "--no-seed", "--json") -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_SEED_DB_FAILED"
                Assert-Condition ($seedDry7n.ExitCode -eq 0) "7n-04b: Seeding isolated SQLite DB to schema 008 failed"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $dry7nSnap
            }

            $goldenPkg7n = New-SamAttGate7nGoldenPackage -WorkspaceRoot $WorkspaceRoot -OutputDir $dry7nRoot -CommitSha $targetCommit -ReleaseId "rel-gate7n-prebuilt" -Version "2.1.19"
            $dry7nPkg = $goldenPkg7n.PackageDir
            $dry7nZip = $goldenPkg7n.ZipPath
            $dry7nZipSha = $goldenPkg7n.ZipSha256
            $dry7nMap = $goldenPkg7n.FileMap
            $goldenZipPreSha7n = (Get-FileHash -LiteralPath $dry7nZip -Algorithm SHA256).Hash.ToLowerInvariant()
            $goldenSnapPre7n = $goldenPkg7n.BaselineSnapshot

            # V1.0.7 Section 05: Extract ZIP into clean isolated directory and verify completeness + isolated cli-migrate & cli-preflight execution
            $dry7nVerifyExtract = Join-Path $dry7nRoot "verify_extracted_pkg"
            [System.IO.Compression.ZipFile]::ExtractToDirectory($dry7nZip, $dry7nVerifyExtract)
            $postExtComplete7n = Assert-SamAttPrebuiltPackageComplete -PackageRoot $dry7nVerifyExtract -ExpectedSourceRoot $WorkspaceRoot -RequireRuntimeModules -FailureCode "GATE7N_EXTRACTED_INCOMPLETE"
            Assert-Condition ($postExtComplete7n.Ok -eq $true -and [int]$postExtComplete7n.VerifiedFileCount -eq $dry7nMap.Count) "7n-04b: Post-extract completeness check must verify all $($dry7nMap.Count) manifest entries"
            $extTsxUri7n = ConvertTo-SamAttNodeFileUri -Path (Join-Path $dry7nVerifyExtract "node_modules\tsx\dist\loader.mjs")
            $extMigPath7n = Join-Path $dry7nVerifyExtract "backend\src\database\cli-migrate.ts"
            $extPrePath7n = Join-Path $dry7nVerifyExtract "backend\src\database\cli-preflight.ts"
            $extProbeSnap7n = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
            try {
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $dry7nEnvPath, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "1", "Process")
                $extMigRes7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $extTsxUri7n, $extMigPath7n, "--check-only", "--json") -WorkingDirectory $dry7nVerifyExtract -FailureCode "GATE7N_EXTRACTED_MIG_CHECK_FAILED"
                $extMigObj7n = ($extMigRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
                Assert-Condition ($extMigRes7n.ExitCode -eq 0 -and $extMigObj7n.schemaVerification.ok -eq $true -and $extMigObj7n.hasPendingMigrations -eq $false -and @($extMigObj7n.pendingFiles).Count -eq 0 -and (@($extMigObj7n.appliedVersions) -contains "008")) "7n-04b: Isolated extracted cli-migrate --check-only must pass with schema 008 and 0 pending migrations"
                $extPreRes7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $extTsxUri7n, $extPrePath7n, "--json") -WorkingDirectory $dry7nVerifyExtract -FailureCode "GATE7N_EXTRACTED_PREFLIGHT_FAILED"
                $extPreObj7n = ($extPreRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
                Assert-Condition ($extPreRes7n.ExitCode -eq 0 -and $extPreObj7n.ok -eq $true -and @($extPreObj7n.pendingMigrations).Count -eq 0) "7n-04b: Isolated extracted cli-preflight --json must pass with ok=true and 0 pending migrations"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $extProbeSnap7n
            }
            Remove-Item -LiteralPath $dry7nVerifyExtract -Recurse -Force

            $dry7nPolicyPath = Join-Path $dry7nDep "approved-releases.json"
            [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $dry7nPolicyPath -ReleaseId "rel-gate7n-prebuilt" -CommitSha $targetCommit -ArtifactSha256 $dry7nZipSha -Version "2.1.19")

            $preWorkerSha7n    = (Get-FileHash -LiteralPath (Join-Path $dry7nDep "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
            $preBootStampSha7n = (Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant()
            $preBootFileSha7n  = (Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\sentinel_boot.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
            $preEnvSha7n       = (Get-FileHash -LiteralPath $dry7nEnvPath -Algorithm SHA256).Hash.ToLowerInvariant()
            $prePolicySha7n    = (Get-FileHash -LiteralPath $dry7nPolicyPath -Algorithm SHA256).Hash.ToLowerInvariant()
            $preSqliteSha7n    = (Get-FileHash -LiteralPath $dry7nSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant()

            $upgDryPassRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $upgradeSafePs1,
                "-SamAttRoot", $dry7nSam,
                "-DeploymentsDir", $dry7nDep,
                "-BackupRootDir", $dry7nBak,
                "-SourceArchivePath", $dry7nZip,
                "-ApprovedReleaseId", "rel-gate7n-prebuilt",
                "-ApprovedReleasesPath", $dry7nPolicyPath,
                "-TargetCommit", $targetCommit,
                "-NodeExecutablePath", $nodeInfo.NodeExe,
                "-DryRun", "-Json"
            ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_UPGRADE_SAFE_DRYRUN_FAILED"
            $upgDryRawOut = ($upgDryPassRes.StdOut | Out-String).Trim()
            Assert-Condition ($upgDryRawOut.StartsWith("{") -and $upgDryRawOut.EndsWith("}")) "7n-04b: Real DryRun -Json StdOut must be a single clean JSON object"
            $upgDryObj = $upgDryRawOut | ConvertFrom-Json
            Assert-Condition ($upgDryPassRes.ExitCode -eq 0 -and $upgDryObj.ok -eq $true -and $upgDryObj.dryRun -eq $true -and $upgDryObj.readOnlyVerified -eq $true -and $upgDryObj.allPreconditionsVerified -eq $true -and @($upgDryObj.failedChecks).Count -eq 0) "7n-04b: Real 12-check DryRun must pass with ok=true, dryRun=true, readOnlyVerified=true, allPreconditionsVerified=true, failedChecks=[]"
            foreach ($req12Key in @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")) {
                Assert-Condition ($upgDryObj.checks.$req12Key.ok -eq $true) "7n-04b: DryRun precondition '$req12Key' must report ok=true"
            }
            Assert-Condition (([string]$upgDryObj.checks.approvedReleasePolicy.provenance).Trim().Length -ge 3) "7n-04b: DryRun approvedReleasePolicy must report authentic non-empty provenance"
            Assert-Condition ([int]$upgDryObj.checks.fileIntegrityManifest.verifiedFileCount -gt 0 -and [int]$upgDryObj.checks.fileIntegrityManifest.verifiedFileCount -eq $dry7nMap.Count) ("7n-04b: DryRun fileIntegrityManifest.verifiedFileCount must equal $($dry7nMap.Count) (> 0), got '$($upgDryObj.checks.fileIntegrityManifest.verifiedFileCount)'")
            Assert-Condition ($upgDryObj.checks.buildProvenance.sidecarChecked -eq $true -and $upgDryObj.checks.migrationInventoryAndPreflight.currentSchemaVersion -eq "008" -and @($upgDryObj.checks.migrationInventoryAndPreflight.pendingMigrations).Count -eq 0 -and $upgDryObj.checks.lifecycleLockAvailability.status -eq "AVAILABLE") "7n-04b: DryRun must verify provenance sidecar, read-only DB schema 008, 0 pending migrations, and read-only lock availability"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "lifecycle.lock"))) "7n-04b: DryRun must NEVER create lifecycle.lock"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "logs"))) "7n-04b: DryRun must NEVER create logs directory in DeploymentsDir"
            Assert-Condition ((Get-FileHash -LiteralPath $dry7nEnvPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preEnvSha7n) "7n-04b: DryRun must leave Config\.env byte-for-byte untouched"
            Assert-Condition ((Get-FileHash -LiteralPath $dry7nPolicyPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePolicySha7n) "7n-04b: DryRun must leave approved-releases.json byte-for-byte untouched"
            Assert-Condition ((Get-FileHash -LiteralPath $dry7nSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preSqliteSha7n) "7n-04b: DryRun must leave SQLite database byte-for-byte untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preWorkerSha7n) "7n-04b: DryRun must leave Worker untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preBootStampSha7n) "7n-04b: DryRun must leave Bootstrap untouched"

            # 7n-04c: Full Isolated Cloned-Golden Negative DryRun, Provenance, Deterministic Real Git Commit Ancestry & Migration Safety Matrix (V1.0.9)
            $negMatDir = Join-Path $dry7nRoot "neg_matrix"
            New-Item -ItemType Directory -Path $negMatDir -Force | Out-Null

            $negMatrixFailures7n = New-Object System.Collections.Generic.List[string]
            $negMatrixLog7n = New-Object System.Collections.Generic.List[string]
            function Invoke-Gate7nMatrixCase {
                param(
                    [Parameter(Mandatory = $true)][string]$CaseId,
                    [Parameter(Mandatory = $true)][scriptblock]$Body
                )
                try {
                    & $Body
                    [void]$negMatrixLog7n.Add("PASS | $CaseId")
                } catch {
                    $msg = [string]$_.Exception.Message
                    [void]$negMatrixLog7n.Add("FAIL | $CaseId | $msg")
                    [void]$negMatrixFailures7n.Add(("{0}: {1}" -f $CaseId, $msg))
                    Write-Host ("[FAIL] {0}: {1}" -f $CaseId, $msg) -ForegroundColor Red
                }
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-01-MissingArchive" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-01-MissingArchive" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", (Join-Path $negMatDir "does_not_exist.zip"),
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "ARTIFACT_ARCHIVE_REQUIRED" -ExpectedDetailPattern "ARTIFACT_ARCHIVE_REQUIRED" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-02-MissingReleaseId" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-02-MissingReleaseId" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "", "-ApprovedReleasesPath", $dry7nPolicyPath, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "APPROVED_RELEASE_ID_REQUIRED" -ExpectedDetailPattern "APPROVED_RELEASE_ID_REQUIRED" -MustPassChecks @("lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-03-MissingPolicy" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-03-MissingPolicy" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", (Join-Path $negMatDir "missing-policy.json"), "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "POLICY_MISSING" -ExpectedDetailPattern "POLICY_MISSING" -MustPassChecks @("lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-04-UnapprovedRelease" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-04-UnapprovedRelease" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-not-approved-999", "-ApprovedReleasesPath", $dry7nPolicyPath, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "RELEASE_NOT_APPROVED" -ExpectedDetailPattern "RELEASE_NOT_APPROVED" -MustPassChecks @("lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-05-InvalidSha256" -Body {
                $badShaZip7n = Join-Path $negMatDir "bad_sha.zip"
                Copy-Item -LiteralPath $dry7nZip -Destination $badShaZip7n -Force
                Add-Content -LiteralPath $badShaZip7n -Value "tamper7n" -NoNewline
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-05-InvalidSha256" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $badShaZip7n,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "ARTIFACT_SHA256_MISMATCH" -ExpectedDetailPattern "ARTIFACT_SHA256_MISMATCH" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-06-CorruptedZip" -Body {
                $corruptZip7n = Join-Path $negMatDir "corrupt.zip"
                [System.IO.File]::WriteAllText($corruptZip7n, "NOT_A_VALID_ZIP_ARCHIVE_BYTES", $utf8NoBom7n)
                $corruptZipSha7n = (Get-FileHash -LiteralPath $corruptZip7n -Algorithm SHA256).Hash.ToLowerInvariant()
                $corruptPol7n = Join-Path $negMatDir "corrupt_policy.json"
                [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $corruptPol7n -ReleaseId "rel-neg-7n" -CommitSha $targetCommit -ArtifactSha256 $corruptZipSha7n)
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-06-CorruptedZip" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $corruptZip7n,
                    "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $corruptPol7n, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-07-ZipTraversal" -Body {
                Add-Type -AssemblyName System.IO.Compression
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                $travZip7n = Join-Path $negMatDir "traversal.zip"
                $travStream7n = [System.IO.File]::Open($travZip7n, [System.IO.FileMode]::Create)
                try {
                    $travArc7n = New-Object System.IO.Compression.ZipArchive($travStream7n, [System.IO.Compression.ZipArchiveMode]::Create, $false)
                    try {
                        $travEnt7n = $travArc7n.CreateEntry("../evil_escape.txt")
                        $travSw7n = New-Object System.IO.StreamWriter($travEnt7n.Open())
                        try { $travSw7n.Write("escape-attempt") } finally { $travSw7n.Dispose() }
                    } finally { $travArc7n.Dispose() }
                } finally { $travStream7n.Dispose() }
                $travZipSha7n = (Get-FileHash -LiteralPath $travZip7n -Algorithm SHA256).Hash.ToLowerInvariant()
                $travPol7n = Join-Path $negMatDir "traversal_policy.json"
                [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $travPol7n -ReleaseId "rel-neg-7n" -CommitSha $targetCommit -ArtifactSha256 $travZipSha7n)
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-07-ZipTraversal" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $travZip7n,
                    "-ApprovedReleaseId", "rel-neg-7n", "-ApprovedReleasesPath", $travPol7n, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "UPGRADE_ZIP_UNSAFE" -ExpectedDetailPattern "UPGRADE_ZIP_UNSAFE" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "lifecycleLockAvailability"))
            }

            # 7n-04c-08 .. 7n-04c-11: Cloned Golden Package Isolated Single-Fault Matrix
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-08-InvalidIntegrityManifest" -Body {
                $n08 = New-SamAttGate7nClonedFaultZip -GoldenPackage $goldenPkg7n -NegMatDir $negMatDir -CaseName "bad_integrity" -PostManifestMutator {
                    param($d)
                    [System.IO.File]::WriteAllText((Join-Path $d "server.ts"), 'export const tampered = true;', (New-Object System.Text.UTF8Encoding($false)))
                }
                $n08Res = Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-08-InvalidIntegrityManifest" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $n08.ZipPath,
                    "-ApprovedReleaseId", $n08.ReleaseId, "-ApprovedReleasesPath", $n08.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("packageClassification", "fileIntegrityManifest") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "PREBUILT_INTEGRITY_HASH_MISMATCH" -ExpectedDetailPattern "PREBUILT_INTEGRITY_HASH_MISMATCH" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "releaseManifest", "buildProvenance", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")
                Assert-Condition ([string]$n08Res.checks.fileIntegrityManifest.detail -match "server\.ts") "7n-04c-08: fileIntegrityManifest failure must identify tampered 'server.ts' (got '$($n08Res.checks.fileIntegrityManifest.detail)')"
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-08b-EmptyIntegrityManifest" -Body {
                $n08b = New-SamAttGate7nClonedFaultZip -GoldenPackage $goldenPkg7n -NegMatDir $negMatDir -CaseName "empty_integrity" -PostManifestMutator {
                    param($d)
                    [System.IO.File]::WriteAllText((Join-Path $d "file-integrity-manifest.json"), '{"schemaVersion":1,"algorithm":"SHA-256","fileCount":0,"files":{}}', (New-Object System.Text.UTF8Encoding($false)))
                }
                $n08bRes = Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-08b-EmptyIntegrityManifest" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $n08b.ZipPath,
                    "-ApprovedReleaseId", $n08b.ReleaseId, "-ApprovedReleasesPath", $n08b.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("packageClassification", "fileIntegrityManifest") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "INVALID_INTEGRITY_MANIFEST" -ExpectedDetailPattern "INVALID_INTEGRITY_MANIFEST" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "releaseManifest", "buildProvenance", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")
                Assert-Condition ([int]$n08bRes.checks.fileIntegrityManifest.verifiedFileCount -eq 0) "7n-04c-08b: Empty manifest failure must report verifiedFileCount=0"
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-09-MissingDistIndex" -Body {
                $n09 = New-SamAttGate7nClonedFaultZip -GoldenPackage $goldenPkg7n -NegMatDir $negMatDir -CaseName "missing_dist_index" -RebuildIntegrityManifest -PreManifestMutator {
                    param($d)
                    Remove-Item -LiteralPath (Join-Path $d "dist\index.html") -Force
                }
                # Documented dependency: dist/index.html is a mandatory entry in Assert-SamAttFileIntegrityManifestValid AND checked in Assert-SamAttDistAssetsComplete/Resolve-SamAttPackageDeploymentMode.
                # Cloning the Golden Package guarantees approved-releases.json, private runtime/tsx, and migrations all remain valid so migrationInventoryAndPreflight and all other 9 checks PASS.
                $n09Res = Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-09-MissingDistIndex" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $n09.ZipPath,
                    "-ApprovedReleaseId", $n09.ReleaseId, "-ApprovedReleasesPath", $n09.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("packageClassification", "fileIntegrityManifest", "distAssets") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "PREBUILT_DIST_INDEX_MISSING" -ExpectedDetailPattern "PREBUILT_DIST_INDEX_MISSING" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "releaseManifest", "buildProvenance", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")
                Assert-Condition (([string]$n09Res.checks.fileIntegrityManifest.detail -match "missing mandatory entry 'dist/index\.html'") -and (-not ([string]$n09Res.checks.fileIntegrityManifest.detail -match "approved-releases\.json"))) "7n-04c-09: fileIntegrityManifest documented failure must cite ONLY missing mandatory entry 'dist/index.html' (got '$($n09Res.checks.fileIntegrityManifest.detail)')"
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-10-MissingDistAsset" -Body {
                $n10 = New-SamAttGate7nClonedFaultZip -GoldenPackage $goldenPkg7n -NegMatDir $negMatDir -CaseName "missing_dist_asset" -RebuildIntegrityManifest -PreManifestMutator {
                    param($d)
                    Remove-Item -LiteralPath (Join-Path $d "dist\assets\app.js") -Force
                }
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-10-MissingDistAsset" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $n10.ZipPath,
                    "-ApprovedReleaseId", $n10.ReleaseId, "-ApprovedReleasesPath", $n10.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("packageClassification", "distAssets") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "PREBUILT_DIST_ASSET_MISSING" -ExpectedDetailPattern "PREBUILT_DIST_ASSET_MISSING" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability"))
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-11-InvalidPrivateRuntime" -Body {
                $n11 = New-SamAttGate7nClonedFaultZip -GoldenPackage $goldenPkg7n -NegMatDir $negMatDir -CaseName "invalid_private_runtime" -RebuildIntegrityManifest -PreManifestMutator {
                    param($d)
                    $u8 = New-Object System.Text.UTF8Encoding($false)
                    $rmRaw = [System.IO.File]::ReadAllText((Join-Path $d "release-manifest.json"), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
                    $rmRaw.selfContained = $true
                    [System.IO.File]::WriteAllText((Join-Path $d "release-manifest.json"), (($rmRaw | ConvertTo-Json -Depth 4) + "`n"), $u8)
                    New-Item -ItemType Directory -Path (Join-Path $d "Runtime\Node"), (Join-Path $d "Service\WinSW") -Force | Out-Null
                    [System.IO.File]::WriteAllText((Join-Path $d "Runtime\Node\node.exe"), "tampered-private-node", $u8)
                    [System.IO.File]::WriteAllText((Join-Path $d "Service\WinSW\SamAttV2Standalone.exe"), "stub-winsw", $u8)
                    $badRtMan = ([ordered]@{ nodeVersion = "v26.13.1"; nodeArch = "x64"; nodeExeSha256 = ("0" * 64); winsw = [ordered]@{ sha256 = ("1" * 64) } } | ConvertTo-Json -Depth 4)
                    [System.IO.File]::WriteAllText((Join-Path $d "Runtime\Node\runtime-manifest.json"), $badRtMan, $u8)
                    [System.IO.File]::WriteAllText((Join-Path $d "dependency-manifest.json"), '{"schemaVersion":1,"selfContained":true}', $u8)
                }
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-11-InvalidPrivateRuntime" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $n11.ZipPath,
                    "-ApprovedReleaseId", $n11.ReleaseId, "-ApprovedReleasesPath", $n11.PolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("packageClassification", "privateRuntimeAndWinSW") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "PRIVATE_RUNTIME_HASH_MISMATCH" -ExpectedDetailPattern "PRIVATE_RUNTIME_HASH_MISMATCH" -MustPassChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "migrationInventoryAndPreflight", "lifecycleLockAvailability"))
            }

            # 7n-04c-12a / 12a2: Independent Release Provenance Validation (MUST fail with INVALID_RELEASE_PROVENANCE)
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12a-InvalidProvenanceMissing" -Body {
                $noProvPol7n = Join-Path $negMatDir "missing_provenance_policy.json"
                [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $noProvPol7n -ReleaseId "rel-gate7n-prebuilt" -CommitSha $targetCommit -ArtifactSha256 $dry7nZipSha -OmitProvenance)
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12a-InvalidProvenanceMissing" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $noProvPol7n, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "INVALID_RELEASE_PROVENANCE" -ExpectedDetailPattern "INVALID_RELEASE_PROVENANCE" -MustPassChecks @("lifecycleLockAvailability"))
                $directProvRes7n = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $dry7nTsxUri, (Join-Path $WorkspaceRoot "backend\src\modules\deployment\cli-stage.ts"), "verify-ancestry", "--policy", $noProvPol7n, "--release-id", "rel-gate7n-prebuilt", "--app-dir", (Join-Path $dry7nSam "App"), "--target-commit", $targetCommit, "--no-github-compare") -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "GATE7N_DIRECT_PROV"
                $global:LASTEXITCODE = 0
                $directProvErrObj7n = ($directProvRes7n.StdErr | Out-String).Trim() | ConvertFrom-Json
                Assert-Condition ($directProvRes7n.ExitCode -eq 1 -and [string]$directProvErrObj7n.errorCode -eq "INVALID_RELEASE_PROVENANCE") "7n-04c-12a: cli-stage.ts verify-ancestry must directly reject missing provenance with INVALID_RELEASE_PROVENANCE"
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12a2-InvalidProvenanceShort" -Body {
                $shortProvPol7n = Join-Path $negMatDir "short_provenance_policy.json"
                [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $shortProvPol7n -ReleaseId "rel-gate7n-prebuilt" -CommitSha $targetCommit -ArtifactSha256 $dry7nZipSha -UseShortInvalidProvenance)
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12a2-InvalidProvenanceShort" -ScriptArguments @(
                    "-SamAttRoot", $dry7nSam, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $shortProvPol7n, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "INVALID_RELEASE_PROVENANCE" -ExpectedDetailPattern "INVALID_RELEASE_PROVENANCE" -MustPassChecks @("lifecycleLockAvailability"))
            }

            # 7n-04c-12b .. 7n-04c-12g: Deterministic Offline Real Git Commit Ancestry Matrix (authentic provenance on ALL cases)
            $gitHist7n = New-SamAttGate7nGitHistoryFixture -BaseDir $negMatDir
            $ancSam7n = Join-Path $negMatDir "ancestry_installed_sam"
            New-Item -ItemType Directory -Path (Join-Path $ancSam7n "App"), (Join-Path $ancSam7n "Config") -Force | Out-Null
            Copy-Item -LiteralPath $dry7nEnvPath -Destination (Join-Path $ancSam7n "Config\.env") -Force
            [void](Write-SamAttGate7nInstalledReleaseManifest -AppDir (Join-Path $ancSam7n "App") -CommitSha $gitHist7n.ActiveInstalled -Version "2.1.18")

            $zipUnknown7n = New-SamAttGate7nPrebuiltZipVariant -BaseZipPath $dry7nZip -BaseManifestMap $dry7nMap -OutZipPath (Join-Path $negMatDir "anc_unknown.zip") -OutPolicyPath (Join-Path $negMatDir "anc_unknown_policy.json") -ReleaseId "rel-gate7n-unknown" -CommitSha $gitHist7n.UnknownCommit
            $zipFwd7n     = New-SamAttGate7nPrebuiltZipVariant -BaseZipPath $dry7nZip -BaseManifestMap $dry7nMap -OutZipPath (Join-Path $negMatDir "anc_forward.zip") -OutPolicyPath (Join-Path $negMatDir "anc_forward_policy.json") -ReleaseId "rel-gate7n-forward" -CommitSha $gitHist7n.ForwardDescendant
            $zipDiv7n     = New-SamAttGate7nPrebuiltZipVariant -BaseZipPath $dry7nZip -BaseManifestMap $dry7nMap -OutZipPath (Join-Path $negMatDir "anc_diverged.zip") -OutPolicyPath (Join-Path $negMatDir "anc_diverged_policy.json") -ReleaseId "rel-gate7n-diverged" -CommitSha $gitHist7n.DivergedCommit
            $zipOlder7n   = New-SamAttGate7nPrebuiltZipVariant -BaseZipPath $dry7nZip -BaseManifestMap $dry7nMap -OutZipPath (Join-Path $negMatDir "anc_downgrade.zip") -OutPolicyPath (Join-Path $negMatDir "anc_downgrade_policy.json") -ReleaseId "rel-gate7n-downgrade" -CommitSha $gitHist7n.OlderAncestor
            $zipSame7n    = New-SamAttGate7nPrebuiltZipVariant -BaseZipPath $dry7nZip -BaseManifestMap $dry7nMap -OutZipPath (Join-Path $negMatDir "anc_same.zip") -OutPolicyPath (Join-Path $negMatDir "anc_same_policy.json") -ReleaseId "rel-gate7n-same" -CommitSha $gitHist7n.SameCommit

            $ancUnrelatedPass7n = @("approvedReleasePolicy", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "migrationInventoryAndPreflight", "lifecycleLockAvailability")

            # Case B: Unknown / Unverifiable Commit -> ORDERING_UNPROVABLE
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12b-UnknownCommitUnprovable" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12b-UnknownCommitUnprovable" -ScriptArguments @(
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipUnknown7n.ZipPath,
                    "-ApprovedReleaseId", $zipUnknown7n.ReleaseId, "-ApprovedReleasesPath", $zipUnknown7n.PolicyPath, "-TargetCommit", $zipUnknown7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-GitRepoDir", $gitHist7n.RepoDir, "-NoGitHubCompare"
                ) -ExpectedFailedChecks @("releaseIdAndCommitSha") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "ORDERING_UNPROVABLE" -ExpectedDetailPattern "ORDERING_UNPROVABLE" -MustPassChecks $ancUnrelatedPass7n)
            }

            # Case C1 & C2: Invalid Ancestry Proof (tampered HMAC & wrong commit binding) -> INVALID_ANCESTRY_PROOF
            $validFwdProof7n = New-SamAttGate7nSignedAncestryProof -NodeExe $nodeInfo.NodeExe -WorkspaceRoot $WorkspaceRoot -PolicyPath $zipFwd7n.PolicyPath -GitRepoDir $gitHist7n.RepoDir -EnvFilePath (Join-Path $ancSam7n "Config\.env") -InstalledCommitSha $gitHist7n.ActiveInstalled -TargetCommitSha $gitHist7n.ForwardDescendant -OutProofPath (Join-Path $negMatDir "valid_fwd_proof.json")
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12c-InvalidAncestryProofTampered" -Body {
                $tamperedProofObj7n = ([System.IO.File]::ReadAllText($validFwdProof7n, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
                $tamperedProofObj7n.hmacSignature = ("0" * 64)
                $tamperedProofPath7n = Join-Path $negMatDir "tampered_fwd_proof.json"
                [System.IO.File]::WriteAllText($tamperedProofPath7n, (($tamperedProofObj7n | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom7n)
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12c-InvalidAncestryProofTampered" -ScriptArguments @(
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipFwd7n.ZipPath,
                    "-ApprovedReleaseId", $zipFwd7n.ReleaseId, "-ApprovedReleasesPath", $zipFwd7n.PolicyPath, "-TargetCommit", $zipFwd7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-AncestryProofPath", $tamperedProofPath7n, "-NoGitHubCompare"
                ) -ExpectedFailedChecks @("releaseIdAndCommitSha") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "INVALID_ANCESTRY_PROOF" -ExpectedDetailPattern "INVALID_ANCESTRY_PROOF" -MustPassChecks $ancUnrelatedPass7n)
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12c2-InvalidAncestryProofWrongBinding" -Body {
                $wrongBindProof7n = New-SamAttGate7nSignedAncestryProof -NodeExe $nodeInfo.NodeExe -WorkspaceRoot $WorkspaceRoot -PolicyPath $zipFwd7n.PolicyPath -GitRepoDir $gitHist7n.RepoDir -EnvFilePath (Join-Path $ancSam7n "Config\.env") -InstalledCommitSha $gitHist7n.CommonAncestor -TargetCommitSha $gitHist7n.ActiveInstalled -OutProofPath (Join-Path $negMatDir "wrong_bind_proof.json")
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12c2-InvalidAncestryProofWrongBinding" -ScriptArguments @(
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipFwd7n.ZipPath,
                    "-ApprovedReleaseId", $zipFwd7n.ReleaseId, "-ApprovedReleasesPath", $zipFwd7n.PolicyPath, "-TargetCommit", $zipFwd7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-AncestryProofPath", $wrongBindProof7n, "-NoGitHubCompare"
                ) -ExpectedFailedChecks @("releaseIdAndCommitSha") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "INVALID_ANCESTRY_PROOF" -ExpectedDetailPattern "INVALID_ANCESTRY_PROOF" -MustPassChecks $ancUnrelatedPass7n)
            }

            # Case D: Genuine Diverged Git History -> HISTORY_DIVERGED
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12d-GenuineDivergedHistory" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12d-GenuineDivergedHistory" -ScriptArguments @(
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipDiv7n.ZipPath,
                    "-ApprovedReleaseId", $zipDiv7n.ReleaseId, "-ApprovedReleasesPath", $zipDiv7n.PolicyPath, "-TargetCommit", $zipDiv7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-GitRepoDir", $gitHist7n.RepoDir, "-NoGitHubCompare"
                ) -ExpectedFailedChecks @("releaseIdAndCommitSha") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "HISTORY_DIVERGED" -ExpectedDetailPattern "HISTORY_DIVERGED" -MustPassChecks $ancUnrelatedPass7n)
            }

            # Case E: Genuine Downgrade Attempt (Older Ancestor) -> DOWNGRADE_NOT_ALLOWED
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12e-GenuineDowngradeAttempt" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12e-GenuineDowngradeAttempt" -ScriptArguments @(
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipOlder7n.ZipPath,
                    "-ApprovedReleaseId", $zipOlder7n.ReleaseId, "-ApprovedReleasesPath", $zipOlder7n.PolicyPath, "-TargetCommit", $zipOlder7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-GitRepoDir", $gitHist7n.RepoDir, "-NoGitHubCompare"
                ) -ExpectedFailedChecks @("releaseIdAndCommitSha") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "DOWNGRADE_NOT_ALLOWED" -ExpectedDetailPattern "DOWNGRADE_NOT_ALLOWED" -MustPassChecks $ancUnrelatedPass7n)
            }

            # Case F1: Valid Forward Descendant via real Git merge-base -> PASS (all 12 checks PASS)
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12f-ValidForwardDescendantGit" -Body {
                $fwdGitRes7n = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                    "-File", $upgradeSafePs1,
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipFwd7n.ZipPath,
                    "-ApprovedReleaseId", $zipFwd7n.ReleaseId, "-ApprovedReleasesPath", $zipFwd7n.PolicyPath, "-TargetCommit", $zipFwd7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-GitRepoDir", $gitHist7n.RepoDir, "-NoGitHubCompare", "-DryRun", "-Json"
                ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_12F_GIT_FAILED"
                $fwdGitObj7n = ($fwdGitRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
                Assert-Condition ($fwdGitRes7n.ExitCode -eq 0 -and $fwdGitObj7n.ok -eq $true -and $fwdGitObj7n.allPreconditionsVerified -eq $true -and $fwdGitObj7n.readOnlyVerified -eq $true -and @($fwdGitObj7n.failedChecks).Count -eq 0 -and [string]$fwdGitObj7n.checks.releaseIdAndCommitSha.ancestryRelation -eq "FORWARD_DESCENDANT" -and [string]$fwdGitObj7n.checks.releaseIdAndCommitSha.ancestryMethod -eq "GIT_MERGE_BASE" -and $fwdGitObj7n.checks.releaseIdAndCommitSha.customGitRepoUsed -eq $true -and $fwdGitObj7n.checks.releaseIdAndCommitSha.githubCompareDisabled -eq $true) "7n-04c-12f-ValidForwardDescendantGit: Forward descendant via real Git merge-base must PASS all 12 checks"
            }

            # Case F2: Valid Forward Descendant via signed BoundForwardAncestryProof (no Git repo) -> PASS
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12f2-ValidForwardDescendantBoundProof" -Body {
                $fwdProofRes7n = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                    "-File", $upgradeSafePs1,
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipFwd7n.ZipPath,
                    "-ApprovedReleaseId", $zipFwd7n.ReleaseId, "-ApprovedReleasesPath", $zipFwd7n.PolicyPath, "-TargetCommit", $zipFwd7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-AncestryProofPath", $validFwdProof7n, "-NoGitHubCompare", "-DryRun", "-Json"
                ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_12F2_PROOF_FAILED"
                $fwdProofObj7n = ($fwdProofRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
                Assert-Condition ($fwdProofRes7n.ExitCode -eq 0 -and $fwdProofObj7n.ok -eq $true -and $fwdProofObj7n.allPreconditionsVerified -eq $true -and $fwdProofObj7n.readOnlyVerified -eq $true -and @($fwdProofObj7n.failedChecks).Count -eq 0 -and [string]$fwdProofObj7n.checks.releaseIdAndCommitSha.ancestryRelation -eq "FORWARD_DESCENDANT" -and [string]$fwdProofObj7n.checks.releaseIdAndCommitSha.ancestryMethod -eq "BOUND_PROOF") "7n-04c-12f2-ValidForwardDescendantBoundProof: Forward descendant via signed bound proof must PASS all 12 checks"
            }

            # Case G: Same Commit Policy -> NO_UPDATE_AVAILABLE
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-12g-SameCommitPolicy" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-12g-SameCommitPolicy" -ScriptArguments @(
                    "-SamAttRoot", $ancSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $zipSame7n.ZipPath,
                    "-ApprovedReleaseId", $zipSame7n.ReleaseId, "-ApprovedReleasesPath", $zipSame7n.PolicyPath, "-TargetCommit", $zipSame7n.CommitSha, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-GitRepoDir", $gitHist7n.RepoDir, "-NoGitHubCompare"
                ) -ExpectedFailedChecks @("releaseIdAndCommitSha") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "NO_UPDATE_AVAILABLE" -ExpectedDetailPattern "NO_UPDATE_AVAILABLE" -MustPassChecks $ancUnrelatedPass7n)
            }

            # 7n-04c-13 / 13b / 13c: Pending Migration 008 Approval, Backup-Ack Gate, and Approved DryRun Zero-DDL Contract
            $pendSam7n = Join-Path $negMatDir "pending_mig_sam"
            $pendMig007Dir = Join-Path $negMatDir "mig_001_007"
            New-Item -ItemType Directory -Path (Join-Path $pendSam7n "Config"), (Join-Path $pendSam7n "Data"), $pendMig007Dir -Force | Out-Null
            $mig007SrcFiles = @(Get-ChildItem -LiteralPath (Join-Path $WorkspaceRoot "database\migrations") -File | Where-Object { $_.Extension -ieq ".sql" -and (-not $_.Name.StartsWith("008_")) } | Sort-Object Name)
            foreach ($mf07 in $mig007SrcFiles) {
                Copy-Item -LiteralPath $mf07.FullName -Destination (Join-Path $pendMig007Dir $mf07.Name) -Force
            }
            $pendSqliteWin = Join-Path $pendSam7n "Data\pending007.sqlite"
            $pendSqlitePosix = $pendSqliteWin.Replace('\', '/')
            $pendEnvPath = Join-Path $pendSam7n "Config\.env"
            $pendEnvBody = @(
                "NODE_ENV=development",
                "SAM_ATT_DB_ENGINE=sqlite_sandbox",
                "SAM_ATT_DATA_MODE=REAL",
                "SAM_ATT_SQLITE_PATH=$pendSqlitePosix",
                'JWT_SECRET="gate7n_real_dryrun_ephemeral_secret_32bytes_ok"'
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($pendEnvPath, ($pendEnvBody + "`r`n"), $utf8NoBom7n)
            $pendSeedSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
            try {
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $pendEnvPath, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $null, "Process")
                [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "1", "Process")
                $pendCsv = (@($mig007SrcFiles | ForEach-Object { $_.Name })) -join ","
                $seed007Res = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $dry7nTsxUri, "backend/src/database/cli-migrate.ts", ("--migrations-dir=" + $pendMig007Dir), ("--approved-migrations=" + $pendCsv), "--no-seed", "--json") -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_SEED_007_FAILED"
                Assert-Condition ($seed007Res.ExitCode -eq 0) "7n-04c-13: Seeding schema 007 DB failed"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $pendSeedSnap
            }
            $prePend007Sha = (Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant()
            $migUnrelatedPass7n = @("approvedReleasePolicy", "releaseIdAndCommitSha", "artifactSha256", "archiveStructureAndPathSafety", "packageClassification", "releaseManifest", "buildProvenance", "fileIntegrityManifest", "distAssets", "privateRuntimeAndWinSW", "lifecycleLockAvailability")

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-13-PendingMigration" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-13-PendingMigration" -ScriptArguments @(
                    "-SamAttRoot", $pendSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "MIGRATION_APPROVAL_REQUIRED" -ExpectedDetailPattern "MIGRATION_APPROVAL_REQUIRED" -MustPassChecks $migUnrelatedPass7n)
                Assert-Condition ((Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePend007Sha) "7n-04c-13: Pending migration DryRun must execute ZERO DDL and leave schema 007 DB untouched"
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-13b-MissingBackupAck" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-13b-MissingBackupAck" -ScriptArguments @(
                    "-SamAttRoot", $pendSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-ApproveSchemaMigration", "-ApprovedMigrations", "008_department_shift_submissions.sql"
                ) -ExpectedFailedChecks @("migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "DATABASE_BACKUP_ACK_REQUIRED" -ExpectedDetailPattern "DATABASE_BACKUP_ACK_REQUIRED" -MustPassChecks $migUnrelatedPass7n)
                Assert-Condition ((Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePend007Sha) "7n-04c-13b: Missing backup ack DryRun must execute ZERO DDL"
            }

            Invoke-Gate7nMatrixCase -CaseId "7n-04c-13c-ApprovedPendingDryRun" -Body {
                $appPendDryRes7n = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                    "-File", $upgradeSafePs1,
                    "-SamAttRoot", $pendSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe,
                    "-ApproveSchemaMigration", "-ApprovedMigrations", "008_department_shift_submissions.sql", "-AcknowledgeNoDatabaseBackup", "-DryRun", "-Json"
                ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_13C_DRYRUN_FAILED"
                $appPendDryObj7n = ($appPendDryRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
                Assert-Condition ($appPendDryRes7n.ExitCode -eq 0 -and $appPendDryObj7n.ok -eq $true -and $appPendDryObj7n.readOnlyVerified -eq $true -and $appPendDryObj7n.migrationPlan.executedInDryRun -eq $false -and [string]$appPendDryObj7n.checks.migrationInventoryAndPreflight.status -eq "PASS_PENDING_MIGRATION_APPROVED") "7n-04c-13c-ApprovedPendingDryRun: Approved pending migration DryRun must PASS with zero DDL executed"
                Assert-Condition ((Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePend007Sha) "7n-04c-13c: Approved pending migration DryRun must leave schema 007 DB untouched"
            }

            # 7n-04c-14: Database Preflight Failure (missing Config\.env)
            $noEnvSam7n = Join-Path $negMatDir "no_env_sam"
            New-Item -ItemType Directory -Path $noEnvSam7n -Force | Out-Null
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-14-DbPreflightFailure" -Body {
                [void](Assert-Gate7nDryRunFailClosed -CaseId "7n-04c-14-DbPreflightFailure" -ScriptArguments @(
                    "-SamAttRoot", $noEnvSam7n, "-DeploymentsDir", $dry7nDep, "-BackupRootDir", $dry7nBak,
                    "-SourceArchivePath", $dry7nZip,
                    "-ApprovedReleaseId", "rel-gate7n-prebuilt", "-ApprovedReleasesPath", $dry7nPolicyPath, "-TargetCommit", $targetCommit, "-NodeExecutablePath", $nodeInfo.NodeExe
                ) -ExpectedFailedChecks @("migrationInventoryAndPreflight") -RequireExactFailedChecks -ExpectedReadOnlyVerified $true -ExpectedErrorCode "CONFIG_ENV_MISSING" -ExpectedDetailPattern "CONFIG_ENV_MISSING" -MustPassChecks $migUnrelatedPass7n)
            }

            # Verify Golden Package byte-for-byte immutability across the entire isolated negative matrix
            Invoke-Gate7nMatrixCase -CaseId "7n-04c-GoldenPackageImmutability" -Body {
                $goldenZipPostSha7n = (Get-FileHash -LiteralPath $dry7nZip -Algorithm SHA256).Hash.ToLowerInvariant()
                $goldenSnapPost7n = Get-SamAttGate7nPackageDirectorySnapshot -DirectoryPath $dry7nPkg -FailureCode "GATE7N_GOLDEN_POST_SNAP"
                Assert-Condition ($goldenZipPostSha7n -eq $goldenZipPreSha7n -and $goldenSnapPost7n.FileCount -eq $goldenSnapPre7n.FileCount -and $goldenSnapPost7n.AggregateSha256 -eq $goldenSnapPre7n.AggregateSha256) ("Golden Package must remain 100% immutable across all negative tests (preFiles=$($goldenSnapPre7n.FileCount), postFiles=$($goldenSnapPost7n.FileCount), preZip=$goldenZipPreSha7n, postZip=$goldenZipPostSha7n)")
            }

            if ($negMatrixFailures7n.Count -gt 0) {
                throw ("GATE7N_MATRIX_FAILURES ({0} case(s) failed):`n{1}" -f $negMatrixFailures7n.Count, ($negMatrixFailures7n.ToArray() -join "`n"))
            }

            # Verify zero host mutations across the entire Negative DryRun Matrix
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "lifecycle.lock"))) "7n-04c: Negative DryRun matrix must NEVER create lifecycle.lock"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "logs"))) "7n-04c: Negative DryRun matrix must NEVER create logs directory"
            Assert-Condition ((Get-FileHash -LiteralPath $dry7nSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preSqliteSha7n) "7n-04c: Negative DryRun matrix must leave primary SQLite DB untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preWorkerSha7n) "7n-04c: Negative DryRun matrix must leave Worker untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preBootStampSha7n) "7n-04c: Negative DryRun matrix must leave Bootstrap untouched"
            Write-Host ("[PASS] 7n-04c-01..14 Cloned Golden Matrix ({0} cases PASS), Provenance, Real Git Ancestry, & Migration DryRun (Zero Host Mutations)" -f $negMatrixLog7n.Count) -ForegroundColor Green

            # 7n-04c-13d: Pre-migration failure isolation (BeforeMigration fault injection leaves DB 007, Worker, Bootstrap untouched & releases lock)
            $pendDep7n = Join-Path $negMatDir "pending_mig_dep"
            New-Item -ItemType Directory -Path (Join-Path $pendDep7n "worker\scripts"), (Join-Path $pendDep7n "bootstrap\runtime") -Force | Out-Null
            Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "scripts\LifecycleLock.ps1") -Destination (Join-Path $pendDep7n "worker\scripts\LifecycleLock.ps1") -Force
            [System.IO.File]::WriteAllText((Join-Path $pendDep7n "worker\sentinel_worker.txt"), "worker-premig-v1", $utf8NoBom7n)
            [System.IO.File]::WriteAllText((Join-Path $pendDep7n "bootstrap\runtime\sentinel_boot.txt"), "boot-premig-v1", $utf8NoBom7n)
            $preMigWorkerSha7n = (Get-FileHash -LiteralPath (Join-Path $pendDep7n "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
            $preMigBootSha7n   = (Get-FileHash -LiteralPath (Join-Path $pendDep7n "bootstrap\runtime\sentinel_boot.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
            $migFaultRes7n = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $upgradeSafePs1,
                "-SamAttRoot", $pendSam7n,
                "-DeploymentsDir", $pendDep7n,
                "-BackupRootDir", $dry7nBak,
                "-SourceArchivePath", $dry7nZip,
                "-ApprovedReleaseId", "rel-gate7n-prebuilt",
                "-ApprovedReleasesPath", $dry7nPolicyPath,
                "-TargetCommit", $targetCommit,
                "-NodeExecutablePath", $nodeInfo.NodeExe,
                "-ApproveSchemaMigration",
                "-ApprovedMigrations", "008_department_shift_submissions.sql",
                "-AcknowledgeNoDatabaseBackup",
                "-FaultInjectStage", "BeforeMigration",
                "-AllowTestFaultInjection",
                "-Json"
            ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "GATE7N_13D_MIG_FAULT"
            $migFaultExit7n = [int]$migFaultRes7n.ExitCode
            $global:LASTEXITCODE = 0
            $migFaultObj7n = ($migFaultRes7n.StdOut | Out-String).Trim() | ConvertFrom-Json
            Assert-Condition ($migFaultExit7n -eq 1 -and $migFaultObj7n.ok -eq $false -and ([string]$migFaultObj7n.error -match "FAULT_INJECTED_BEFORE_MIGRATION")) "7n-04c-13d-MigrationFailureIsolation: BeforeMigration fault injection must fail closed cleanly"
            Assert-Condition ((Get-FileHash -LiteralPath $pendSqliteWin -Algorithm SHA256).Hash.ToLowerInvariant() -eq $prePend007Sha) "7n-04c-13d: BeforeMigration fault must leave schema 007 SQLite DB untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $pendDep7n "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preMigWorkerSha7n) "7n-04c-13d: BeforeMigration fault must leave Worker untouched"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $pendDep7n "bootstrap\runtime\sentinel_boot.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preMigBootSha7n) "7n-04c-13d: BeforeMigration fault must leave Bootstrap untouched"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $pendDep7n "lifecycle.lock"))) "7n-04c-13d: lifecycle.lock must be released after BeforeMigration fault"

            # 7n-05: Injected failure after Worker + Bootstrap mutation MUST restore BOTH Worker and Bootstrap with verified SHA-256 hashes
            $upgFaultRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $upgradeSafePs1,
                "-SamAttRoot", $dry7nSam,
                "-DeploymentsDir", $dry7nDep,
                "-BackupRootDir", $dry7nBak,
                "-SourceArchivePath", $dry7nZip,
                "-ApprovedReleaseId", "rel-gate7n-prebuilt",
                "-ApprovedReleasesPath", $dry7nPolicyPath,
                "-TargetCommit", $targetCommit,
                "-NodeExecutablePath", $nodeInfo.NodeExe,
                "-FaultInjectStage", "AfterWorkerBootstrapRefresh",
                "-AllowTestFaultInjection",
                "-Json"
            ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "GATE7N_FAULT_RECOVERY_CHECK"
            $upgFaultExit = [int]$upgFaultRes.ExitCode
            $global:LASTEXITCODE = 0
            Assert-Condition ($upgFaultExit -eq 1) "7n-05: Injected failure must exit 1 (got $upgFaultExit)"
            $upgFaultObj = ($upgFaultRes.StdOut | Out-String).Trim() | ConvertFrom-Json
            Assert-Condition ($upgFaultObj.ok -eq $false -and $upgFaultObj.recovery.attempted -eq $true -and $upgFaultObj.recovery.ok -eq $true -and $upgFaultObj.recovery.allHashesVerified -eq $true -and $upgFaultObj.recovery.worker.ok -eq $true -and $upgFaultObj.recovery.bootstrap.ok -eq $true) "7n-05: Failure recovery must restore and SHA-256 verify BOTH Worker and Bootstrap"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "worker\sentinel_worker.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preWorkerSha7n) "7n-05: Worker file must match pre-upgrade SHA-256 byte-for-byte after rollback"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\.bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preBootStampSha7n) "7n-05: Bootstrap .bootstrap-stamp.json must be restored byte-for-byte after rollback"
            Assert-Condition ((Get-FileHash -LiteralPath (Join-Path $dry7nDep "bootstrap\runtime\sentinel_boot.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preBootFileSha7n) "7n-05: Bootstrap sentinel file must match pre-upgrade SHA-256 byte-for-byte after rollback"
            Assert-Condition (-not (Test-Path -LiteralPath (Join-Path $dry7nDep "lifecycle.lock"))) "7n-05: Owned lifecycle.lock must be cleanly released in finally after rollback"
            Write-Host "[PASS] Regression Gate 7n (V1.0.9): Golden package completeness, isolated cloned negative matrix (01..14), authentic provenance, deterministic Git commit ancestry (12a..12g), migration safety (13..13d), real 12-check DryRun, Golden immutability, and hash-verified Worker+Bootstrap recovery verified!" -ForegroundColor Green

            $stageOuterBodyPassed = $true
            $upgradeSuiteAllPassed = $true
    } finally {
        $outerStageErrs = New-Object System.Collections.Generic.List[string]
        try {
            Pop-Location -ErrorAction Stop
        } catch {
            [void]$outerStageErrs.Add("POP_LOCATION_FAILED: " + $_.Exception.Message)
        }
        try {
            Restore-SamAttProcessEnvSnapshot -Snapshot $stageOuterEnvSnap
        } catch {
            [void]$outerStageErrs.Add("WIN_CI_ENV_RESTORE_FAILED (stageOuterEnvSnap): " + $_.Exception.Message)
        }
        if ($outerStageErrs.Count -gt 0) {
            $outerStageMsg = $outerStageErrs -join "; "
            if ($stageOuterBodyPassed) {
                throw "WIN_CI_ENV_RESTORE_FAILED: Stage outer finally cleanup failed: $outerStageMsg"
            } else {
                Write-Warning "WIN_CI_CLEANUP_WARN (stage primary failure preserved): $outerStageMsg"
            }
        }
    }
} finally {
    $ciTempCleanupErr = ""
    try {
        if (Test-Path -LiteralPath $ciTemp) {
            Remove-Item -LiteralPath $ciTemp -Recurse -Force -ErrorAction Stop
        }
        if (Test-Path -LiteralPath $ciTemp) {
            $ciTempCleanupErr = "CLEANUP_PATH_REMAINED: $ciTemp"
        }
    } catch {
        $ciTempCleanupErr = ("CLEANUP_REMOVE_FAILED ({0}): {1}" -f $ciTemp, $_.Exception.Message)
    }
    if (-not [string]::IsNullOrWhiteSpace($ciTempCleanupErr)) {
        if ($upgradeSuiteAllPassed) {
            throw "WIN_CI_CLEANUP_FAILED: Harness ciTemp cleanup failed after suite pass: $ciTempCleanupErr"
        } else {
            Write-Warning "WIN_CI_CLEANUP_WARN (harness primary failure preserved): $ciTempCleanupErr"
        }
    }
}
if (-not $upgradeSuiteAllPassed) {
    throw "WIN_CI_SUITE_INCOMPLETE: Windows Upgrade CI Harness did not complete all stages."
}
if ($LASTEXITCODE -ne 0) {
    throw "WIN_CI_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE) remained at harness completion."
}
exit 0
