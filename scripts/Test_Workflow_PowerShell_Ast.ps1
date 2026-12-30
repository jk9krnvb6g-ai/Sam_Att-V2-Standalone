<#
.SYNOPSIS
    Early GitHub Actions Workflow PowerShell 5.1 AST Validation Gate & Self-Test Suite.
.DESCRIPTION
    Extracts every PowerShell workflow `run` block from .github/workflows/*.yml and *.yaml
    without executing any workflow commands, safely substitutes GitHub Actions `${{ ... }}`
    expressions with syntax-compatible stubs, writes isolated temporary scripts, and parses
    every block using Windows PowerShell `[System.Management.Automation.Language.Parser]::ParseInput(...)`.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string]$WorkflowsRelativeDir = ".github\workflows",
    [switch]$RunSelfTests,
    [switch]$IncludeJsonOutput,
    [string]$JsonDiagnosticsPath = ""
)

$ErrorActionPreference = "Stop"

function Unquote-SamAttYamlScalar {
    param(
        [string]$Value
    )
    if ($null -eq $Value) { return "" }
    $trimmed = $Value.Trim()
    if ($trimmed.Length -ge 2) {
        if ($trimmed.StartsWith("'") -and $trimmed.EndsWith("'")) {
            return $trimmed.Substring(1, $trimmed.Length - 2).Replace("''", "'")
        }
        if ($trimmed.StartsWith('"') -and $trimmed.EndsWith('"')) {
            $inner = $trimmed.Substring(1, $trimmed.Length - 2)
            $inner = $inner.Replace('\\', [char]0x0001).Replace('\"', '"').Replace('\n', "`n").Replace('\r', "`r").Replace('\t', "`t").Replace([char]0x0001, '\')
            return $inner
        }
    }
    return $trimmed
}

function Strip-SamAttYamlInlineComment {
    param(
        [string]$Value
    )
    if ($null -eq $Value) { return "" }
    $inSingle = $false
    $inDouble = $false
    for ($i = 0; $i -lt $Value.Length; $i++) {
        $ch = $Value[$i]
        if ($inSingle) {
            if ($ch -eq "'") {
                if (($i + 1) -lt $Value.Length -and $Value[$i + 1] -eq "'") {
                    $i++
                } else {
                    $inSingle = $false
                }
            }
            continue
        }
        if ($inDouble) {
            if ($ch -eq '\' -and ($i + 1) -lt $Value.Length) {
                $i++
                continue
            }
            if ($ch -eq '"') {
                $inDouble = $false
            }
            continue
        }
        if ($ch -eq "'") {
            $inSingle = $true
            continue
        }
        if ($ch -eq '"') {
            $inDouble = $true
            continue
        }
        if ($ch -eq '#' -and ($i -eq 0 -or [char]::IsWhiteSpace($Value[$i - 1]))) {
            return $Value.Substring(0, $i).TrimEnd()
        }
    }
    return $Value.TrimEnd()
}

function Convert-SamAttGitHubActionsExpressionsForAst {
    param(
        [string]$ScriptText
    )
    if ([string]::IsNullOrEmpty($ScriptText)) { return "" }

    $sb = New-Object System.Text.StringBuilder
    $inSingle = $false
    $inDouble = $false
    $i = 0
    $len = $ScriptText.Length

    while ($i -lt $len) {
        $ch = $ScriptText[$i]

        # Detect GitHub Actions ${{ ... }} expression anywhere
        if ($ch -eq '$' -and ($i + 2) -lt $len -and $ScriptText.Substring($i, 3) -eq '${{') {
            $closeIdx = $ScriptText.IndexOf('}}', $i + 3, [System.StringComparison]::Ordinal)
            if ($closeIdx -ge 0) {
                $exprRaw = $ScriptText.Substring($i, ($closeIdx + 2) - $i)
                $nlCount = 0
                for ($k = 0; $k -lt $exprRaw.Length; $k++) {
                    if ($exprRaw[$k] -eq "`n") { $nlCount++ }
                }
                if ($inSingle -or $inDouble) {
                    [void]$sb.Append("gh_expr_stub")
                } else {
                    [void]$sb.Append("'gh_expr_stub'")
                }
                if ($nlCount -gt 0) {
                    [void]$sb.Append(("`n" * $nlCount))
                }
                $i = $closeIdx + 2
                continue
            }
        }

        if ($inSingle) {
            [void]$sb.Append($ch)
            if ($ch -eq "'") {
                if (($i + 1) -lt $len -and $ScriptText[$i + 1] -eq "'") {
                    [void]$sb.Append("'")
                    $i += 2
                    continue
                }
                $inSingle = $false
            }
            $i++
            continue
        }

        if ($inDouble) {
            [void]$sb.Append($ch)
            if ($ch -eq '`' -and ($i + 1) -lt $len) {
                [void]$sb.Append($ScriptText[$i + 1])
                $i += 2
                continue
            }
            if ($ch -eq '"') {
                $inDouble = $false
            }
            $i++
            continue
        }

        if ($ch -eq "'") {
            $inSingle = $true
        } elseif ($ch -eq '"') {
            $inDouble = $true
        }

        [void]$sb.Append($ch)
        $i++
    }

    return $sb.ToString()
}

function Get-SamAttLeadingSpacesCount {
    param(
        [string]$Line
    )
    if ($null -eq $Line) { return 0 }
    $count = 0
    while ($count -lt $Line.Length -and $Line[$count] -eq ' ') {
        $count++
    }
    return $count
}

function Get-SamAttWorkflowPowerShellRunBlocks {
    param(
        [Parameter(Mandatory = $true)][string]$WorkflowPath,
        [string]$DisplayPath = ""
    )

    if (-not (Test-Path -LiteralPath $WorkflowPath -PathType Leaf)) {
        throw "WORKFLOW_FILE_MISSING: Workflow file not found at '$WorkflowPath'."
    }

    $labelPath = if (-not [string]::IsNullOrWhiteSpace($DisplayPath)) { $DisplayPath } else { $WorkflowPath }
    $rawContent = [System.IO.File]::ReadAllText($WorkflowPath, [System.Text.UTF8Encoding]::new($false))
    $lines = $rawContent -split "\r?\n"

    $workflowDefaultShell = ""
    $inTopDefaults = $false
    $topDefaultsIndent = -1
    $inTopDefaultsRun = $false
    $topDefaultsRunIndent = -1

    $inJobs = $false
    $jobsIndent = -1

    $currentJobId = ""
    $currentJobIndent = -1
    $currentJobName = ""
    $currentJobRunsOn = ""
    $currentJobDefaultShell = ""
    $inJobDefaults = $false
    $jobDefaultsIndent = -1
    $inJobDefaultsRun = $false
    $jobDefaultsRunIndent = -1

    $inSteps = $false
    $stepsIndent = -1
    $inStep = $false
    $stepDashIndent = -1
    $stepKeyIndent = -1
    $stepIndex = 0
    $stepName = ""
    $stepShell = ""
    $stepHasRun = $false
    $stepRunText = ""
    $stepRunStartLine = 0

    $blocks = New-Object System.Collections.Generic.List[object]

    function Finalize-PendingStep {
        param(
            [bool]$HasStep,
            [bool]$HasRun,
            [string]$RunText,
            [int]$RunStartLine,
            [string]$StName,
            [string]$StShell,
            [int]$StIndex,
            [string]$JobId,
            [string]$JobName,
            [string]$JobRunsOn,
            [string]$JobDefShell,
            [string]$WfDefShell,
            [string]$Label,
            [System.Collections.Generic.List[object]]$TargetList
        )
        if (-not $HasStep -or -not $HasRun) { return }

        $effShell = if (-not [string]::IsNullOrWhiteSpace($StShell)) {
            $StShell.Trim()
        } elseif (-not [string]::IsNullOrWhiteSpace($JobDefShell)) {
            $JobDefShell.Trim()
        } else {
            $WfDefShell.Trim()
        }

        $effLower = $effShell.ToLowerInvariant()
        $isPowerShell = $false
        if ($effLower -match '^(powershell|pwsh)(\b|$)') {
            $isPowerShell = $true
        } elseif ([string]::IsNullOrWhiteSpace($effLower)) {
            if ([string]::IsNullOrWhiteSpace($JobRunsOn) -or ($JobRunsOn -match '(?i)windows')) {
                $isPowerShell = $true
                $effShell = "(windows-default:pwsh)"
            }
        }

        if ($isPowerShell) {
            $resolvedJobName = if (-not [string]::IsNullOrWhiteSpace($JobName)) { "$JobId ($JobName)" } else { $JobId }
            $resolvedStepName = if (-not [string]::IsNullOrWhiteSpace($StName)) { $StName } else { "Step #$StIndex" }
            [void]$TargetList.Add([PSCustomObject]@{
                WorkflowFile   = $Label
                JobId          = $JobId
                JobName        = $resolvedJobName
                RunsOn         = $JobRunsOn
                StepIndex      = $StIndex
                StepName       = $resolvedStepName
                EffectiveShell = $effShell
                StartLine      = $RunStartLine
                ScriptText     = $RunText
            })
        }
    }

    for ($idx = 0; $idx -lt $lines.Count; $idx++) {
        $line = $lines[$idx]
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed.StartsWith('#')) {
            continue
        }

        $indent = Get-SamAttLeadingSpacesCount -Line $line

        # Reset nested defaults contexts when dedenting
        if ($inTopDefaults -and $indent -le $topDefaultsIndent) {
            $inTopDefaults = $false
            $inTopDefaultsRun = $false
        } elseif ($inTopDefaultsRun -and $indent -le $topDefaultsRunIndent) {
            $inTopDefaultsRun = $false
        }

        # Top-level sections (indent == 0)
        if ($indent -eq 0 -and -not $trimmed.StartsWith('-')) {
            Finalize-PendingStep -HasStep $inStep -HasRun $stepHasRun -RunText $stepRunText -RunStartLine $stepRunStartLine -StName $stepName -StShell $stepShell -StIndex $stepIndex -JobId $currentJobId -JobName $currentJobName -JobRunsOn $currentJobRunsOn -JobDefShell $currentJobDefaultShell -WfDefShell $workflowDefaultShell -Label $labelPath -TargetList $blocks
            $inStep = $false; $stepHasRun = $false
            $inSteps = $false; $inJobDefaults = $false; $inJobDefaultsRun = $false

            if ($trimmed -match '^jobs\s*:(?:\s*(?:#.*)?)?$') {
                $inJobs = $true
                $jobsIndent = 0
                $currentJobId = ""
                $currentJobIndent = -1
                $inTopDefaults = $false
                continue
            }
            if ($trimmed -match '^defaults\s*:(?:\s*(?:#.*)?)?$') {
                $inTopDefaults = $true
                $topDefaultsIndent = 0
                $inJobs = $false
                continue
            }
            $inJobs = $false
            $inTopDefaults = $false
            continue
        }

        if ($inTopDefaults) {
            if ($trimmed -match '^run\s*:(?:\s*(?:#.*)?)?$') {
                $inTopDefaultsRun = $true
                $topDefaultsRunIndent = $indent
                continue
            }
            if ($inTopDefaultsRun -and $trimmed -match '^shell\s*:\s*(.+)$') {
                $workflowDefaultShell = Unquote-SamAttYamlScalar (Strip-SamAttYamlInlineComment $Matches[1])
                continue
            }
            continue
        }

        if (-not $inJobs) {
            continue
        }

        # Detect new job entry under jobs:
        if (($currentJobIndent -lt 0 -and $indent -gt $jobsIndent -and -not $trimmed.StartsWith('-')) -or
            ($currentJobIndent -ge 0 -and $indent -eq $currentJobIndent -and -not $trimmed.StartsWith('-'))) {
            Finalize-PendingStep -HasStep $inStep -HasRun $stepHasRun -RunText $stepRunText -RunStartLine $stepRunStartLine -StName $stepName -StShell $stepShell -StIndex $stepIndex -JobId $currentJobId -JobName $currentJobName -JobRunsOn $currentJobRunsOn -JobDefShell $currentJobDefaultShell -WfDefShell $workflowDefaultShell -Label $labelPath -TargetList $blocks
            $inStep = $false; $stepHasRun = $false
            $inSteps = $false; $inJobDefaults = $false; $inJobDefaultsRun = $false

            if ($trimmed -match '^([A-Za-z0-9_-]+)\s*:(?:\s*(?:#.*)?)?$') {
                $currentJobIndent = $indent
                $currentJobId = $Matches[1]
                $currentJobName = ""
                $currentJobRunsOn = ""
                $currentJobDefaultShell = ""
                $stepIndex = 0
            }
            continue
        }

        if ([string]::IsNullOrWhiteSpace($currentJobId)) {
            continue
        }

        if ($inJobDefaults -and $indent -le $jobDefaultsIndent) {
            $inJobDefaults = $false
            $inJobDefaultsRun = $false
        } elseif ($inJobDefaultsRun -and $indent -le $jobDefaultsRunIndent) {
            $inJobDefaultsRun = $false
        }

        if ($inSteps -and $indent -le $stepsIndent -and -not ($indent -eq $stepDashIndent -and $trimmed.StartsWith('-'))) {
            Finalize-PendingStep -HasStep $inStep -HasRun $stepHasRun -RunText $stepRunText -RunStartLine $stepRunStartLine -StName $stepName -StShell $stepShell -StIndex $stepIndex -JobId $currentJobId -JobName $currentJobName -JobRunsOn $currentJobRunsOn -JobDefShell $currentJobDefaultShell -WfDefShell $workflowDefaultShell -Label $labelPath -TargetList $blocks
            $inStep = $false; $stepHasRun = $false
            $inSteps = $false
        }

        # Inside steps: list
        if ($inSteps) {
            $isNewStepItem = $false
            if ($trimmed.StartsWith('-') -and ($trimmed.Length -eq 1 -or [char]::IsWhiteSpace($trimmed[1]))) {
                if (-not $inStep -or $indent -eq $stepDashIndent) {
                    $isNewStepItem = $true
                }
            }

            if ($isNewStepItem) {
                Finalize-PendingStep -HasStep $inStep -HasRun $stepHasRun -RunText $stepRunText -RunStartLine $stepRunStartLine -StName $stepName -StShell $stepShell -StIndex $stepIndex -JobId $currentJobId -JobName $currentJobName -JobRunsOn $currentJobRunsOn -JobDefShell $currentJobDefaultShell -WfDefShell $workflowDefaultShell -Label $labelPath -TargetList $blocks
                $inStep = $true
                $stepDashIndent = $indent
                $stepIndex++
                $stepName = ""
                $stepShell = ""
                $stepHasRun = $false
                $stepRunText = ""
                $stepRunStartLine = 0

                $afterDash = $trimmed.Substring(1)
                if ([string]::IsNullOrWhiteSpace($afterDash)) {
                    $stepKeyIndent = -1
                    continue
                }
                $wsAfterDash = 0
                while ($wsAfterDash -lt $afterDash.Length -and $afterDash[$wsAfterDash] -eq ' ') {
                    $wsAfterDash++
                }
                $stepKeyIndent = $indent + 1 + $wsAfterDash
                $keyLineTrimmed = $afterDash.Trim()
            } elseif ($inStep) {
                if ($stepKeyIndent -lt 0 -and $indent -gt $stepDashIndent) {
                    $stepKeyIndent = $indent
                }
                if ($indent -ne $stepKeyIndent) {
                    continue
                }
                $keyLineTrimmed = $trimmed
            } else {
                continue
            }

            if ($keyLineTrimmed -match '^name\s*:\s*(.+)$') {
                $stepName = Unquote-SamAttYamlScalar (Strip-SamAttYamlInlineComment $Matches[1])
                continue
            }
            if ($keyLineTrimmed -match '^shell\s*:\s*(.+)$') {
                $stepShell = Unquote-SamAttYamlScalar (Strip-SamAttYamlInlineComment $Matches[1])
                continue
            }
            if ($keyLineTrimmed -match '^run\s*:\s*(.*)$') {
                $runHeader = $Matches[1].Trim()
                $runKeyIndent = $stepKeyIndent
                $stepHasRun = $true
                $stepRunStartLine = $idx + 1

                if ($runHeader -match '^([|>])([+-]?[1-9]?|[1-9]?[+-]?)\s*(?:#.*)?$') {
                    $scalarStyle = $Matches[1]
                    $modifiers = $Matches[2]
                    $chomp = ""
                    if ($modifiers.Contains('-')) { $chomp = "-" }
                    elseif ($modifiers.Contains('+')) { $chomp = "+" }

                    $explicitIndent = 0
                    if ($modifiers -match '([1-9])') {
                        $explicitIndent = [int]$Matches[1]
                    }

                    $blockContentIndent = if ($explicitIndent -gt 0) { $runKeyIndent + $explicitIndent } else { -1 }
                    $collected = New-Object System.Collections.Generic.List[string]
                    $stepRunStartLine = $idx + 2

                    $j = $idx + 1
                    while ($j -lt $lines.Count) {
                        $bLine = $lines[$j]
                        if ([string]::IsNullOrWhiteSpace($bLine)) {
                            if ($blockContentIndent -gt 0 -and $bLine.Length -gt $blockContentIndent) {
                                [void]$collected.Add($bLine.Substring($blockContentIndent))
                            } else {
                                [void]$collected.Add("")
                            }
                            $j++
                            continue
                        }

                        $bIndent = Get-SamAttLeadingSpacesCount -Line $bLine
                        if ($blockContentIndent -lt 0) {
                            if ($bIndent -le $runKeyIndent) {
                                break
                            }
                            $blockContentIndent = $bIndent
                        } elseif ($bIndent -le $runKeyIndent) {
                            break
                        }

                        if ($bLine.Length -ge $blockContentIndent) {
                            [void]$collected.Add($bLine.Substring($blockContentIndent))
                        } else {
                            [void]$collected.Add($bLine.TrimStart())
                        }
                        $j++
                    }

                    $idx = $j - 1

                    # Apply YAML block scalar chomping
                    while ($collected.Count -gt 0 -and [string]::IsNullOrEmpty($collected[$collected.Count - 1])) {
                        if ($chomp -eq "+") { break }
                        $collected.RemoveAt($collected.Count - 1)
                    }

                    if ($scalarStyle -eq '>') {
                        $foldedLines = New-Object System.Collections.Generic.List[string]
                        $paraBuf = ""
                        foreach ($cl in $collected) {
                            if ([string]::IsNullOrWhiteSpace($cl)) {
                                if (-not [string]::IsNullOrEmpty($paraBuf)) {
                                    [void]$foldedLines.Add($paraBuf)
                                    $paraBuf = ""
                                } else {
                                    [void]$foldedLines.Add("")
                                }
                            } elseif ($cl.StartsWith(' ') -or $cl.StartsWith("`t")) {
                                if (-not [string]::IsNullOrEmpty($paraBuf)) {
                                    [void]$foldedLines.Add($paraBuf)
                                    $paraBuf = ""
                                }
                                [void]$foldedLines.Add($cl)
                            } else {
                                $paraBuf = if ([string]::IsNullOrEmpty($paraBuf)) { $cl } else { "$paraBuf $cl" }
                            }
                        }
                        if (-not [string]::IsNullOrEmpty($paraBuf)) {
                            [void]$foldedLines.Add($paraBuf)
                        }
                        $stepRunText = ($foldedLines.ToArray() -join "`n")
                    } else {
                        $stepRunText = ($collected.ToArray() -join "`n")
                    }
                    if ($chomp -ne "-" -and -not [string]::IsNullOrEmpty($stepRunText)) {
                        $stepRunText += "`n"
                    }
                } else {
                    # Single-line or inline quoted scalar
                    $cleanRun = Strip-SamAttYamlInlineComment $runHeader
                    $stepRunText = Unquote-SamAttYamlScalar $cleanRun
                }
                continue
            }
            continue
        }

        # Job-level keys
        if ($inJobDefaults) {
            if ($trimmed -match '^run\s*:(?:\s*(?:#.*)?)?$') {
                $inJobDefaultsRun = $true
                $jobDefaultsRunIndent = $indent
                continue
            }
            if ($inJobDefaultsRun -and $trimmed -match '^shell\s*:\s*(.+)$') {
                $currentJobDefaultShell = Unquote-SamAttYamlScalar (Strip-SamAttYamlInlineComment $Matches[1])
                continue
            }
            continue
        }

        if ($trimmed -match '^defaults\s*:(?:\s*(?:#.*)?)?$') {
            $inJobDefaults = $true
            $jobDefaultsIndent = $indent
            continue
        }
        if ($trimmed -match '^name\s*:\s*(.+)$') {
            $currentJobName = Unquote-SamAttYamlScalar (Strip-SamAttYamlInlineComment $Matches[1])
            continue
        }
        if ($trimmed -match '^runs-on\s*:\s*(.+)$') {
            $currentJobRunsOn = Unquote-SamAttYamlScalar (Strip-SamAttYamlInlineComment $Matches[1])
            continue
        }
        if ($trimmed -match '^steps\s*:(?:\s*(?:#.*)?)?$') {
            $inSteps = $true
            $stepsIndent = $indent
            $inStep = $false
            $stepDashIndent = -1
            $stepKeyIndent = -1
            continue
        }
    }

    Finalize-PendingStep -HasStep $inStep -HasRun $stepHasRun -RunText $stepRunText -RunStartLine $stepRunStartLine -StName $stepName -StShell $stepShell -StIndex $stepIndex -JobId $currentJobId -JobName $currentJobName -JobRunsOn $currentJobRunsOn -JobDefShell $currentJobDefaultShell -WfDefShell $workflowDefaultShell -Label $labelPath -TargetList $blocks

    return [PSCustomObject]@{
        WorkflowFile = $labelPath
        BlockCount   = $blocks.Count
        Blocks       = @($blocks.ToArray())
    }
}

function Normalize-SamAttAstDiagnosticText {
    param(
        [string]$Text
    )
    if ([string]::IsNullOrEmpty($Text)) { return "" }
    $normalized = $Text -replace "`r`n|`r|`n", " "
    $normalized = $normalized -replace "\s+", " "
    return $normalized.Trim()
}

function Format-SamAttWorkflowAstHumanDiagnostic {
    param(
        [string]$FailureCode = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED",
        [Parameter(Mandatory = $true)][object[]]$ParseFailures
    )

    $lines = New-Object System.Collections.Generic.List[string]
    [void]$lines.Add("${FailureCode}: Detected $($ParseFailures.Count) PowerShell AST parser error(s):")
    $errIdx = 0
    foreach ($pf in $ParseFailures) {
        $errIdx++
        [void]$lines.Add("[$errIdx]")
        [void]$lines.Add("  Workflow=$($pf.WorkflowFile)")
        [void]$lines.Add("  Job=$($pf.JobName)")
        [void]$lines.Add("  Step=$($pf.StepName)")
        [void]$lines.Add("  ErrorId=$($pf.ErrorId)")
        [void]$lines.Add("  Line=$($pf.Line) (WorkflowLine~$($pf.WorkflowLine)), Column=$($pf.Column)")
        if (-not [string]::IsNullOrWhiteSpace([string]$pf.ExtentText)) {
            [void]$lines.Add("  Context=$($pf.ExtentText)")
        }
        [void]$lines.Add("  Message=$($pf.Message)")
    }
    return ($lines.ToArray() -join [Environment]::NewLine)
}

function Get-SamAttSourceLocationFromOffset {
    param(
        [Parameter(Mandatory = $true)][string]$SourceText,
        [Parameter(Mandatory = $true)][int]$Offset
    )

    $safeOffset = [Math]::Max(0, [Math]::Min($Offset, $SourceText.Length))
    $lineNum = 1
    $lineStart = 0
    for ($k = 0; $k -lt $safeOffset; $k++) {
        if ($SourceText[$k] -eq "`n") {
            $lineNum++
            $lineStart = $k + 1
        }
    }
    $colNum = ($safeOffset - $lineStart) + 1
    $lineEnd = $SourceText.Length
    for ($k = $lineStart; $k -lt $SourceText.Length; $k++) {
        if ($SourceText[$k] -eq "`r" -or $SourceText[$k] -eq "`n") {
            $lineEnd = $k
            break
        }
    }
    $lineText = $SourceText.Substring($lineStart, $lineEnd - $lineStart).Trim()
    if ($lineText.Length -gt 160) {
        $lineText = $lineText.Substring(0, 157) + "..."
    }
    return [PSCustomObject]@{
        Line     = $lineNum
        Column   = $colNum
        LineText = $lineText
    }
}

function Find-SamAttUnresolvedGitHubExpressionsInScript {
    param(
        [Parameter(Mandatory = $true)][string]$ScriptText,
        [object[]]$Tokens = @(),
        [string]$RelativePath = ""
    )

    $findings = New-Object System.Collections.Generic.List[object]
    $openMarker = '$' + '{{'
    if ([string]::IsNullOrEmpty($ScriptText) -or (-not $ScriptText.Contains($openMarker))) {
        return @($findings.ToArray())
    }

    $searchIdx = 0
    while ($searchIdx -lt $ScriptText.Length) {
        $idx = $ScriptText.IndexOf($openMarker, $searchIdx, [System.StringComparison]::Ordinal)
        if ($idx -lt 0) { break }

        $enclosingTok = $null
        foreach ($tok in @($Tokens)) {
            if ($null -eq $tok -or $tok.Kind -eq [System.Management.Automation.Language.TokenKind]::EndOfInput) {
                continue
            }
            if ($tok.Extent.StartOffset -le $idx -and $idx -lt $tok.Extent.EndOffset) {
                $enclosingTok = $tok
                break
            }
        }

        # 1. Comments (# ... or <# ... #>) are non-executable documentation
        if ($null -ne $enclosingTok -and $enclosingTok.Kind -eq [System.Management.Automation.Language.TokenKind]::Comment) {
            $searchIdx = [Math]::Max($idx + 3, $enclosingTok.Extent.EndOffset)
            continue
        }

        $isStringTok = ($null -ne $enclosingTok) -and ($enclosingTok.Kind -in @(
            [System.Management.Automation.Language.TokenKind]::StringLiteral,
            [System.Management.Automation.Language.TokenKind]::HereStringLiteral,
            [System.Management.Automation.Language.TokenKind]::StringExpandable,
            [System.Management.Automation.Language.TokenKind]::HereStringExpandable
        ))

        if ($isStringTok) {
            $tokStart = $enclosingTok.Extent.StartOffset
            $tokText = $enclosingTok.Extent.Text
            $relInTok = $idx - $tokStart
            $closeInTok = $tokText.IndexOf('}}', $relInTok + 3, [System.StringComparison]::Ordinal)

            # 2a. Bare validator prefix/marker pattern (no closing '}}' in this string token)
            if ($closeInTok -lt 0) {
                $searchIdx = $idx + 3
                continue
            }

            $exprRaw = $tokText.Substring($relInTok, ($closeInTok + 2) - $relInTok)
            $exprBody = $tokText.Substring($relInTok + 3, $closeInTok - ($relInTok + 3)).Trim()

            # 2b. Diagnostic or documentation placeholder ('${{ ... }}' or empty '${{ }}')
            if ([string]::IsNullOrWhiteSpace($exprBody) -or $exprBody -eq '...') {
                $searchIdx = $tokStart + $closeInTok + 2
                continue
            }

            # 2c. Embedded GitHub Actions YAML workflow test fixture in single-quoted here-string (@' ... '@)
            if ($enclosingTok.Kind -eq [System.Management.Automation.Language.TokenKind]::HereStringLiteral) {
                $hereVal = [string]$enclosingTok.Value
                $isYamlWorkflowFixture = ($hereVal -match '(?m)^\s*jobs\s*:') -and (($hereVal -match '(?m)^\s*steps\s*:') -or ($hereVal -match '(?m)^\s*runs-on\s*:') -or ($hereVal -match '(?m)^\s*run\s*:'))
                if ($isYamlWorkflowFixture) {
                    $searchIdx = $enclosingTok.Extent.EndOffset
                    continue
                }
            }

            # 2d. Backtick-escaped literal inside expandable PowerShell diagnostic string ("`${{ ... }}")
            if ($enclosingTok.Kind -in @([System.Management.Automation.Language.TokenKind]::StringExpandable, [System.Management.Automation.Language.TokenKind]::HereStringExpandable)) {
                $btCount = 0
                $p = $relInTok - 1
                while ($p -ge 0 -and $tokText[$p] -eq '`') {
                    $btCount++
                    $p--
                }
                if (($btCount % 2) -eq 1) {
                    $searchIdx = $tokStart + $closeInTok + 2
                    continue
                }
            }

            $loc = Get-SamAttSourceLocationFromOffset -SourceText $ScriptText -Offset $idx
            [void]$findings.Add([PSCustomObject]@{
                Line       = $loc.Line
                Column     = $loc.Column
                ExtentText = $exprRaw
                LineText   = $loc.LineText
                Context    = ("string literal {0} at line {1}, column {2} ({3})" -f $exprRaw, $loc.Line, $loc.Column, $loc.LineText)
            })
            $searchIdx = $tokStart + $closeInTok + 2
            continue
        }

        # 3. Executable PowerShell code outside comments and string literals
        $closeAbs = $ScriptText.IndexOf('}}', $idx + 3, [System.StringComparison]::Ordinal)
        $exprRawExec = if ($closeAbs -ge 0 -and ($closeAbs - $idx) -le 160 -and $ScriptText.Substring($idx, ($closeAbs + 2) - $idx) -notmatch '[\r\n]') {
            $ScriptText.Substring($idx, ($closeAbs + 2) - $idx)
        } else {
            $openMarker
        }
        $locExec = Get-SamAttSourceLocationFromOffset -SourceText $ScriptText -Offset $idx
        [void]$findings.Add([PSCustomObject]@{
            Line       = $locExec.Line
            Column     = $locExec.Column
            ExtentText = $exprRawExec
            LineText   = $locExec.LineText
            Context    = ("executable code {0} at line {1}, column {2} ({3})" -f $exprRawExec, $locExec.Line, $locExec.Column, $locExec.LineText)
        })
        $searchIdx = if ($closeAbs -ge 0 -and $exprRawExec -ne $openMarker) { $closeAbs + 2 } else { $idx + 3 }
    }

    return @($findings.ToArray())
}

function Test-SamAttAstFailureDiagnosticContract {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][int]$ExitCode,
        [string]$JsonText = "",
        [string]$HumanReadableText = "",
        [Parameter(Mandatory = $true)][string]$ExpectedWorkflowFile,
        [Parameter(Mandatory = $true)][string]$ExpectedJobId,
        [Parameter(Mandatory = $true)][string]$ExpectedJobName,
        [Parameter(Mandatory = $true)][string]$ExpectedStepName,
        [Parameter(Mandatory = $true)][string]$ExpectedErrorId,
        [Parameter(Mandatory = $true)][int]$ExpectedLine,
        [int]$ExpectedColumn = 0,
        [string]$ExpectedFailureCode = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED",
        [string[]]$ForbiddenMarkers = @("[PASS] Workflow PowerShell", "SelfTestsPassed=True", '"Ok":true'),
        [switch]$RequireJson,
        [switch]$RequireHumanText
    )

    if ($ExitCode -eq 0) {
        throw "DIAGNOSTIC_CONTRACT_FAILED: Expected non-zero child exit code, got ExitCode=0."
    }

    $hasJson = -not [string]::IsNullOrWhiteSpace($JsonText)
    $hasText = -not [string]::IsNullOrWhiteSpace($HumanReadableText)
    if ($RequireJson -and -not $hasJson) {
        throw "DIAGNOSTIC_CONTRACT_FAILED: Structured JSON diagnostic output is missing or empty."
    }
    if ($RequireHumanText -and -not $hasText) {
        throw "DIAGNOSTIC_CONTRACT_FAILED: Human-readable diagnostic output is missing or empty."
    }
    if (-not $hasJson -and -not $hasText) {
        throw "DIAGNOSTIC_CONTRACT_FAILED: Both structured JSON and human-readable diagnostics are empty."
    }

    $matchedJsonRecord = $null
    if ($hasJson) {
        $payload = $null
        try {
            $payload = $JsonText.Trim() | ConvertFrom-Json
        } catch {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Invalid JSON diagnostic payload: $($_.Exception.Message)"
        }
        if ($null -eq $payload) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Parsed JSON diagnostic payload is null."
        }
        if ($null -eq $payload.PSObject.Properties["Ok"] -or [bool]$payload.Ok -ne $false) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: JSON field Ok must be false on failure (got '$($payload.Ok)')."
        }
        if (-not [string]::Equals([string]$payload.FailureCode, $ExpectedFailureCode, [System.StringComparison]::Ordinal)) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: JSON FailureCode mismatch (expected '$ExpectedFailureCode', got '$($payload.FailureCode)')."
        }
        if ($null -eq $payload.PSObject.Properties["ParseErrorCount"] -or [int]$payload.ParseErrorCount -lt 1) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: JSON ParseErrorCount must be >= 1."
        }
        $failuresArr = @($payload.Failures)
        if ($failuresArr.Count -eq 0) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: JSON Failures array is empty."
        }

        foreach ($f in $failuresArr) {
            $wfVal = [string]$f.WorkflowFile
            $jIdVal = [string]$f.JobId
            $jNameVal = [string]$f.JobName
            $stVal = [string]$f.StepName
            $errVal = [string]$f.ErrorId
            $lnVal = if ($null -ne $f.PSObject.Properties["Line"] -and $null -ne $f.Line) { [int]$f.Line } else { 0 }
            $colVal = if ($null -ne $f.PSObject.Properties["Column"] -and $null -ne $f.Column) { [int]$f.Column } else { 0 }
            $msgVal = [string]$f.Message

            if ([string]::IsNullOrWhiteSpace($wfVal) -or
                [string]::IsNullOrWhiteSpace($jIdVal) -or
                [string]::IsNullOrWhiteSpace($jNameVal) -or
                [string]::IsNullOrWhiteSpace($stVal) -or
                [string]::IsNullOrWhiteSpace($errVal) -or
                [string]::IsNullOrWhiteSpace($msgVal) -or
                $lnVal -le 0 -or
                $colVal -le 0) {
                throw "DIAGNOSTIC_CONTRACT_FAILED: JSON failure entry is missing required non-empty fields (WorkflowFile/JobId/JobName/StepName/ErrorId/Line/Column/Message)."
            }

            $wfMatch = ($wfVal -match ([regex]::Escape($ExpectedWorkflowFile) + "$"))
            $jobMatch = ([string]::Equals($jIdVal, $ExpectedJobId, [System.StringComparison]::Ordinal)) -and ($jNameVal -match [regex]::Escape($ExpectedJobName))
            $stepMatch = [string]::Equals($stVal, $ExpectedStepName, [System.StringComparison]::Ordinal)
            $errMatch = [string]::Equals($errVal, $ExpectedErrorId, [System.StringComparison]::Ordinal)
            $lineMatch = ($lnVal -eq $ExpectedLine)
            $colMatch = ($ExpectedColumn -le 0) -or ($colVal -eq $ExpectedColumn)

            if ($wfMatch -and $jobMatch -and $stepMatch -and $errMatch -and $lineMatch -and $colMatch) {
                $matchedJsonRecord = $f
                break
            }
        }
        if ($null -eq $matchedJsonRecord) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: No JSON failure record matched WorkflowFile='$ExpectedWorkflowFile', JobId='$ExpectedJobId', JobName='$ExpectedJobName', StepName='$ExpectedStepName', ErrorId='$ExpectedErrorId', Line=$ExpectedLine, Column=$ExpectedColumn."
        }
    }

    if ($hasText) {
        $normText = Normalize-SamAttAstDiagnosticText -Text $HumanReadableText
        foreach ($forbid in @($ForbiddenMarkers)) {
            if ([string]::IsNullOrWhiteSpace($forbid)) { continue }
            if ($normText -match [regex]::Escape($forbid)) {
                throw "DIAGNOSTIC_CONTRACT_FAILED: Forbidden false success marker '$forbid' present in diagnostic output."
            }
        }

        $normWf = Normalize-SamAttAstDiagnosticText -Text $ExpectedWorkflowFile
        $normJobId = Normalize-SamAttAstDiagnosticText -Text $ExpectedJobId
        $normJobName = Normalize-SamAttAstDiagnosticText -Text $ExpectedJobName
        $normStep = Normalize-SamAttAstDiagnosticText -Text $ExpectedStepName
        $normErr = Normalize-SamAttAstDiagnosticText -Text $ExpectedErrorId

        if ($normText -notmatch [regex]::Escape($ExpectedFailureCode)) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Failure code '$ExpectedFailureCode' missing from normalized diagnostic output: $normText"
        }
        if ($normText -notmatch ("Workflow=[^\s]*" + [regex]::Escape($normWf))) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Expected workflow '$normWf' missing from normalized diagnostic output: $normText"
        }
        if (($normText -notmatch ("Job=" + [regex]::Escape($normJobId) + "\b")) -or ($normText -notmatch [regex]::Escape($normJobName))) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Expected job '$normJobId' / '$normJobName' missing from normalized diagnostic output: $normText"
        }
        if ($normText -notmatch ("Step=" + [regex]::Escape($normStep))) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Expected step '$normStep' missing from normalized diagnostic output: $normText"
        }
        if ($normText -notmatch ("ErrorId=" + [regex]::Escape($normErr) + "\b")) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Expected parser ErrorId '$normErr' missing from normalized diagnostic output: $normText"
        }
        if ($normText -notmatch ("Line=" + $ExpectedLine + "\b")) {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Expected Line=$ExpectedLine missing from normalized diagnostic output: $normText"
        }
        if ($ExpectedColumn -gt 0) {
            if ($normText -notmatch ("Column=" + $ExpectedColumn + "\b")) {
                throw "DIAGNOSTIC_CONTRACT_FAILED: Expected Column=$ExpectedColumn missing from normalized diagnostic output: $normText"
            }
        } elseif ($normText -notmatch "Column=[1-9][0-9]*\b") {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Numeric Column=<n> missing from normalized diagnostic output: $normText"
        }
        if ($normText -notmatch "Message=\S+") {
            throw "DIAGNOSTIC_CONTRACT_FAILED: Non-empty Message= field missing from normalized diagnostic output: $normText"
        }
    }

    return [PSCustomObject]@{
        Ok                 = $true
        MatchedJsonRecord  = $matchedJsonRecord
        NormalizedTextUsed = $hasText
    }
}

function Invoke-SamAttWorkflowPowerShellAstValidation {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [string]$WorkflowsRelativeDir = ".github\workflows",
        [string]$FailureCode = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED",
        [switch]$ReturnResultObject
    )

    $resolvedRoot = [System.IO.Path]::GetFullPath($RepoRoot)
    $wfDir = Join-Path $resolvedRoot $WorkflowsRelativeDir
    if (-not (Test-Path -LiteralPath $wfDir -PathType Container)) {
        throw "${FailureCode}: Workflows directory not found at '$wfDir'."
    }

    $wfFiles = @(Get-ChildItem -LiteralPath $wfDir -File | Where-Object { $_.Extension -in @(".yml", ".yaml") } | Sort-Object Name)
    if ($wfFiles.Count -eq 0) {
        throw "${FailureCode}: No workflow YAML files (*.yml, *.yaml) found in '$wfDir'."
    }

    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_wf_ast_" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

    $parseFailures = New-Object System.Collections.Generic.List[object]
    $checkedBlocks = 0
    $validationBodyOk = $false

    try {
        foreach ($wfFile in $wfFiles) {
            $relWfPath = $wfFile.FullName.Substring($resolvedRoot.Length).TrimStart('\', '/').Replace('\', '/')
            $extracted = Get-SamAttWorkflowPowerShellRunBlocks -WorkflowPath $wfFile.FullName -DisplayPath $relWfPath
            foreach ($blk in @($extracted.Blocks)) {
                $checkedBlocks++
                $rawBlockText = [string]$blk.ScriptText
                if ($rawBlockText.Contains('${{') -and $rawBlockText.Length -ge 21000) {
                    [void]$parseFailures.Add([PSCustomObject]@{
                        WorkflowFile = [string]$blk.WorkflowFile
                        JobId        = [string]$blk.JobId
                        JobName      = [string]$blk.JobName
                        StepIndex    = [int]$blk.StepIndex
                        StepName     = [string]$blk.StepName
                        ErrorId      = "ExceededMaxExpressionLength21000"
                        Line         = 1
                        Column       = 1
                        WorkflowLine = [int]$blk.StartLine
                        Message      = ("Exceeded max expression length 21000 (actual length={0} in step '{1}')." -f $rawBlockText.Length, $blk.StepName)
                        ExtentText   = "run: |"
                    })
                    continue
                }
                $sanitizedScript = Convert-SamAttGitHubActionsExpressionsForAst -ScriptText $rawBlockText
                $tempScriptPath = Join-Path $tempDir ("wf_ast_{0:D3}.ps1" -f $checkedBlocks)
                [System.IO.File]::WriteAllText($tempScriptPath, $sanitizedScript, [System.Text.UTF8Encoding]::new($false))

                # Read back from isolated script file and validate syntax strictly via AST Parser without execution
                $isolatedSource = [System.IO.File]::ReadAllText($tempScriptPath, [System.Text.UTF8Encoding]::new($false))
                $tokens = $null
                $parseErrors = $null
                [void][System.Management.Automation.Language.Parser]::ParseInput($isolatedSource, [ref]$tokens, [ref]$parseErrors)

                if ($null -ne $parseErrors -and $parseErrors.Count -gt 0) {
                    foreach ($err in $parseErrors) {
                        $errLine = [int]$err.Extent.StartLineNumber
                        $approxWfLine = [int]$blk.StartLine + [Math]::Max(0, $errLine - 1)
                        [void]$parseFailures.Add([PSCustomObject]@{
                            WorkflowFile = [string]$blk.WorkflowFile
                            JobId        = [string]$blk.JobId
                            JobName      = [string]$blk.JobName
                            StepIndex    = [int]$blk.StepIndex
                            StepName     = [string]$blk.StepName
                            ErrorId      = [string]$err.ErrorId
                            Line         = $errLine
                            Column       = [int]$err.Extent.StartColumnNumber
                            WorkflowLine = $approxWfLine
                            Message      = [string]$err.Message
                            ExtentText   = [string]$err.Extent.Text
                        })
                    }
                }
            }
        }

        # Validate ALL PowerShell scripts (.ps1) across repository directories in collect-all mode (never stop at first invalid file)
        $psModuleOnlyRelPaths = @(
            "scripts/BootstrapRuntime.ps1",
            "scripts/ReleaseIdentity.ps1",
            "scripts/LifecycleLock.ps1",
            "scripts/Gate7nFixtureHelper.ps1"
        )
        $psSearchRoots = New-Object System.Collections.Generic.List[object]
        $psSearchRoots.Add([PSCustomObject]@{ Path = $resolvedRoot; Recurse = $false })
        foreach ($subRel in @("deployment", "scripts", "tests\ci")) {
            $subFull = Join-Path $resolvedRoot $subRel
            if (Test-Path -LiteralPath $subFull -PathType Container) {
                $psSearchRoots.Add([PSCustomObject]@{ Path = $subFull; Recurse = $true })
            }
        }
        $seenPsPaths = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)
        $discoveredPsList = New-Object System.Collections.Generic.List[object]
        foreach ($sr in $psSearchRoots) {
            $foundItems = if ($sr.Recurse) {
                Get-ChildItem -LiteralPath $sr.Path -Filter "*.ps1" -File -Recurse -ErrorAction SilentlyContinue
            } else {
                Get-ChildItem -LiteralPath $sr.Path -Filter "*.ps1" -File -ErrorAction SilentlyContinue
            }
            foreach ($fi in @($foundItems)) {
                $fullNorm = [System.IO.Path]::GetFullPath($fi.FullName)
                if ($fullNorm -match '(?i)[\\/]node_modules[\\/]') { continue }
                if ($seenPsPaths.Add($fullNorm)) {
                    $relPs = $fullNorm.Substring($resolvedRoot.Length).TrimStart('\', '/').Replace('\', '/')
                    [void]$discoveredPsList.Add([PSCustomObject]@{
                        FileInfo = $fi
                        FullPath = $fullNorm
                        RelPath  = $relPs
                    })
                }
            }
        }
        $sortedPsEntries = @($discoveredPsList | Sort-Object RelPath)
        $checkedScripts = 0

        foreach ($psEntry in $sortedPsEntries) {
            $checkedScripts++
            $checkedBlocks++
            $psFull = [string]$psEntry.FullPath
            $relPsPath = [string]$psEntry.RelPath
            $psFileName = [string]$psEntry.FileInfo.Name
            $psJobId = if ($relPsPath -eq "scripts/Build_Verify_Release_CI.ps1") { "build-and-test" } else { "powershell-script" }
            $psJobName = if ($relPsPath -eq "scripts/Build_Verify_Release_CI.ps1") { "build-and-test (Extracted Release CI Script)" } else { "powershell-script ($relPsPath)" }

            $psBytes = [System.IO.File]::ReadAllBytes($psFull)
            if ($psBytes.Length -ge 3 -and $psBytes[0] -eq 0xEF -and $psBytes[1] -eq 0xBB -and $psBytes[2] -eq 0xBF) {
                [void]$parseFailures.Add([PSCustomObject]@{
                    WorkflowFile = $relPsPath
                    JobId        = $psJobId
                    JobName      = $psJobName
                    StepIndex    = $checkedScripts
                    StepName     = $psFileName
                    ErrorId      = "Utf8BomForbidden"
                    Line         = 1
                    Column       = 1
                    WorkflowLine = 1
                    Message      = "PowerShell script '$relPsPath' must be UTF-8 without BOM."
                    ExtentText   = "BOM"
                })
            }

            $psSource = [System.IO.File]::ReadAllText($psFull, [System.Text.UTF8Encoding]::new($false))
            $nonAsciiMatch = [regex]::Match($psSource, '[^\x00-\x7F]')
            if ($nonAsciiMatch.Success) {
                $naLoc = Get-SamAttSourceLocationFromOffset -SourceText $psSource -Offset $nonAsciiMatch.Index
                [void]$parseFailures.Add([PSCustomObject]@{
                    WorkflowFile = $relPsPath
                    JobId        = $psJobId
                    JobName      = $psJobName
                    StepIndex    = $checkedScripts
                    StepName     = $psFileName
                    ErrorId      = "NonAsciiCharacterForbidden"
                    Line         = $naLoc.Line
                    Column       = $naLoc.Column
                    WorkflowLine = $naLoc.Line
                    Message      = "PowerShell script '$relPsPath' must be 100% 7-bit ASCII for Windows PowerShell 5.1 (line $($naLoc.Line), column $($naLoc.Column))."
                    ExtentText   = $naLoc.LineText
                })
            }
            $forbiddenEncCall = "[System.Text.Encoding" + "]::new("
            foreach ($encMatch in @([regex]::Matches($psSource, [regex]::Escape($forbiddenEncCall)))) {
                $encLoc = Get-SamAttSourceLocationFromOffset -SourceText $psSource -Offset $encMatch.Index
                [void]$parseFailures.Add([PSCustomObject]@{
                    WorkflowFile = $relPsPath
                    JobId        = $psJobId
                    JobName      = $psJobName
                    StepIndex    = $checkedScripts
                    StepName     = $psFileName
                    ErrorId      = "ForbiddenEncodingConstructor"
                    Line         = $encLoc.Line
                    Column       = $encLoc.Column
                    WorkflowLine = $encLoc.Line
                    Message      = ("PowerShell script '$relPsPath' calls forbidden abstract " + $forbiddenEncCall + ") at line $($encLoc.Line), column $($encLoc.Column).")
                    ExtentText   = $encLoc.LineText
                })
            }

            $psTokens = $null
            $psErrors = $null
            $psAst = [System.Management.Automation.Language.Parser]::ParseFile($psFull, [ref]$psTokens, [ref]$psErrors)

            $unresolvedExprs = Find-SamAttUnresolvedGitHubExpressionsInScript -ScriptText $psSource -Tokens $psTokens -RelativePath $relPsPath
            foreach ($ux in @($unresolvedExprs)) {
                [void]$parseFailures.Add([PSCustomObject]@{
                    WorkflowFile = $relPsPath
                    JobId        = $psJobId
                    JobName      = $psJobName
                    StepIndex    = $checkedScripts
                    StepName     = $psFileName
                    ErrorId      = "UnresolvedGitHubActionsExpression"
                    Line         = [int]$ux.Line
                    Column       = [int]$ux.Column
                    WorkflowLine = [int]$ux.Line
                    Message      = "External PowerShell script '$relPsPath' contains unresolved GitHub Actions expression in $($ux.Context)."
                    ExtentText   = [string]$ux.ExtentText
                })
            }

            if ($null -ne $psErrors -and $psErrors.Count -gt 0) {
                foreach ($err in $psErrors) {
                    [void]$parseFailures.Add([PSCustomObject]@{
                        WorkflowFile = $relPsPath
                        JobId        = $psJobId
                        JobName      = $psJobName
                        StepIndex    = $checkedScripts
                        StepName     = $psFileName
                        ErrorId      = [string]$err.ErrorId
                        Line         = [int]$err.Extent.StartLineNumber
                        Column       = [int]$err.Extent.StartColumnNumber
                        WorkflowLine = [int]$err.Extent.StartLineNumber
                        Message      = [string]$err.Message
                        ExtentText   = [string]$err.Extent.Text
                    })
                }
            } elseif ($psModuleOnlyRelPaths -notcontains $relPsPath) {
                if ($null -eq $psAst -or $null -eq $psAst.ParamBlock) {
                    [void]$parseFailures.Add([PSCustomObject]@{
                        WorkflowFile = $relPsPath
                        JobId        = $psJobId
                        JobName      = $psJobName
                        StepIndex    = $checkedScripts
                        StepName     = $psFileName
                        ErrorId      = "MissingParamBlock"
                        Line         = 1
                        Column       = 1
                        WorkflowLine = 1
                        Message      = "$relPsPath must declare a top-level param(...) block."
                        ExtentText   = "param"
                    })
                } else {
                    foreach ($blk in @($psAst.DynamicParamBlock, $psAst.BeginBlock, $psAst.ProcessBlock, $psAst.EndBlock)) {
                        if ($null -eq $blk -or $null -eq $blk.Statements) { continue }
                        foreach ($stmt in @($blk.Statements)) {
                            if ($stmt.Extent.StartOffset -lt $psAst.ParamBlock.Extent.StartOffset) {
                                [void]$parseFailures.Add([PSCustomObject]@{
                                    WorkflowFile = $relPsPath
                                    JobId        = $psJobId
                                    JobName      = $psJobName
                                    StepIndex    = $checkedScripts
                                    StepName     = $psFileName
                                    ErrorId      = "ExecutableBeforeParamBlock"
                                    Line         = [int]$stmt.Extent.StartLineNumber
                                    Column       = [int]$stmt.Extent.StartColumnNumber
                                    WorkflowLine = [int]$stmt.Extent.StartLineNumber
                                    Message      = "Executable statement precedes script-level param(...) in '$relPsPath'."
                                    ExtentText   = [string]$stmt.Extent.Text
                                })
                            }
                        }
                    }
                }
            }
        }
        $validationBodyOk = $true
    } finally {
        if (Test-Path -LiteralPath $tempDir) {
            try {
                Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction Stop
            } catch {
                if ($validationBodyOk) {
                    throw "WORKFLOW_AST_CLEANUP_FAILED: Failed to clean temporary workflow AST directory '$tempDir': $($_.Exception.Message)"
                } else {
                    Write-Warning "WORKFLOW_AST_CLEANUP_WARN: Failed to clean temporary workflow AST directory '$tempDir': $($_.Exception.Message)"
                }
            }
        }
    }

    if ($checkedBlocks -eq 0) {
        throw "${FailureCode}: Extracted 0 PowerShell workflow run blocks across $($wfFiles.Count) workflow file(s)."
    }

    $humanDiag = ""
    if ($parseFailures.Count -gt 0) {
        $humanDiag = Format-SamAttWorkflowAstHumanDiagnostic -FailureCode $FailureCode -ParseFailures $parseFailures.ToArray()
        if (-not $ReturnResultObject) {
            throw $humanDiag
        }
    }

    return [PSCustomObject]@{
        Ok                      = ($parseFailures.Count -eq 0)
        FailureCode             = if ($parseFailures.Count -gt 0) { $FailureCode } else { "" }
        CheckedFileCount        = $wfFiles.Count
        CheckedScriptCount      = $checkedScripts
        CheckedBlockCount       = $checkedBlocks
        ParseErrorCount         = $parseFailures.Count
        WorkflowFiles           = @($wfFiles | ForEach-Object { $_.Name })
        ScriptFiles             = @($sortedPsEntries | ForEach-Object { $_.RelPath })
        Failures                = @($parseFailures.ToArray())
        HumanReadableDiagnostic = $humanDiag
    }
}

function Invoke-SamAttWorkflowAstChildProcess {
    param(
        [Parameter(Mandatory = $true)][string]$PowerShellExe,
        [Parameter(Mandatory = $true)][string]$ScriptPath,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [Parameter(Mandatory = $true)][string]$ArgumentsLine
    )

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $PowerShellExe
    $psi.Arguments = $ArgumentsLine
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $proc = [System.Diagnostics.Process]::Start($psi)
    $stdOut = $proc.StandardOutput.ReadToEnd()
    $stdErr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    return [PSCustomObject]@{
        ExitCode = [int]$proc.ExitCode
        StdOut   = [string]$stdOut
        StdErr   = [string]$stdErr
    }
}

function Invoke-SamAttWorkflowAstSelfTests {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [Parameter(Mandatory = $true)][string]$GateScriptPath
    )

    $results = New-Object System.Collections.Generic.List[string]

    # Self-Test 1: Parser rejects invalid unbraced $dryIter: interpolation with InvalidVariableReferenceWithDrive
    $tokens = $null
    $errs1 = $null
    $badSnippet = 'throw "DryRun repetition violation #$dryIter: State directory created during -DryRun"'
    [void][System.Management.Automation.Language.Parser]::ParseInput($badSnippet, [ref]$tokens, [ref]$errs1)
    if ($null -eq $errs1 -or $errs1.Count -eq 0 -or ($errs1[0].ErrorId -ne "InvalidVariableReferenceWithDrive")) {
        throw "SELF_TEST_1_FAILED: Expected InvalidVariableReferenceWithDrive on unbraced `$dryIter:, got: $(if ($errs1) { $errs1[0].ErrorId } else { 'no error' })"
    }
    [void]$results.Add("ST-01: Invalid unbraced `$dryIter: rejected ($($errs1[0].ErrorId))")

    # Self-Test 2: Parser accepts braced ${dryIter}: interpolation cleanly
    $errs2 = $null
    $goodSnippet = 'throw "DryRun repetition violation #${dryIter}: State directory created during -DryRun at $hf20UpgradeTestRoot"'
    [void][System.Management.Automation.Language.Parser]::ParseInput($goodSnippet, [ref]$tokens, [ref]$errs2)
    if ($null -ne $errs2 -and $errs2.Count -gt 0) {
        throw "SELF_TEST_2_FAILED: Valid `${dryIter}: raised parser error: $($errs2[0].ErrorId) $($errs2[0].Message)"
    }
    [void]$results.Add("ST-02: Valid `${dryIter}: passes AST parser cleanly")

    # Self-Test 3: Valid scoped variables ($env:, $global:, $script:) pass cleanly
    $errs3 = $null
    $scopedSnippet = @'
$a = $env:TEMP
$b = $env:GITHUB_SHA
$global:LASTEXITCODE = 0
$script:sampleFlag = $true
Write-Host "Env=$a Global=$LASTEXITCODE Script=$script:sampleFlag"
'@
    [void][System.Management.Automation.Language.Parser]::ParseInput($scopedSnippet, [ref]$tokens, [ref]$errs3)
    if ($null -ne $errs3 -and $errs3.Count -gt 0) {
        throw "SELF_TEST_3_FAILED: Valid scoped variable raised parser error: $($errs3[0].ErrorId) $($errs3[0].Message)"
    }
    [void]$results.Add("ST-03: Valid scoped variables (`$env:, `$global:, `$script:) pass AST parser")

    # Self-Test 4: All existing repository workflow PowerShell blocks and .ps1 scripts (including this validator itself) parse cleanly
    $repoAstRes = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $RepoRoot
    if (-not $repoAstRes.Ok -or $repoAstRes.CheckedBlockCount -lt 10 -or $repoAstRes.CheckedScriptCount -lt 40 -or $repoAstRes.ParseErrorCount -ne 0) {
        throw "SELF_TEST_4_FAILED: Repository workflow & script AST check returned unexpected result."
    }
    if (@($repoAstRes.ScriptFiles) -notcontains "scripts/Test_Workflow_PowerShell_Ast.ps1") {
        throw "SELF_TEST_4_FAILED: Validator self-file scripts/Test_Workflow_PowerShell_Ast.ps1 must NOT be excluded from AST validation."
    }
    [void]$results.Add("ST-04: Repository workflows and scripts (including validator self-check) parsed cleanly ($($repoAstRes.CheckedBlockCount) checks across $($repoAstRes.CheckedFileCount) workflows, $($repoAstRes.CheckedScriptCount) scripts)")

    # Self-Tests 5, 6 & 7: Malformed workflow rejection (JSON + normalized human text), GH expressions + multiline YAML, and diagnostic wrapping/negative contract matrix
    $selfTmp = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_wf_ast_selftest_" + [Guid]::NewGuid().ToString("N"))
    $selfOk = $false
    try {
        $badRepo = Join-Path $selfTmp "bad_repo"
        $badWfDir = Join-Path $badRepo ".github\workflows"
        New-Item -ItemType Directory -Path $badWfDir -Force | Out-Null
        $badWfPath = Join-Path $badWfDir "malformed_ci_probe.yml"
        $badWfYaml = @'
name: Malformed Probe Workflow
on: [push]
jobs:
  broken-job:
    name: Broken PowerShell Syntax Job
    runs-on: windows-latest
    steps:
      - name: Step With Invalid Variable Colon
        shell: powershell
        run: |
          $dryIter = 1
          throw "DryRun repetition violation #$dryIter: State directory created during -DryRun"
'@
        [System.IO.File]::WriteAllText($badWfPath, ($badWfYaml + "`n"), [System.Text.UTF8Encoding]::new($false))

        $psExe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
        if (-not (Test-Path -LiteralPath $psExe -PathType Leaf)) {
            $psExe = (Get-Command -Name "powershell.exe" -ErrorAction SilentlyContinue).Source
            if ([string]::IsNullOrWhiteSpace($psExe)) {
                $psExe = (Get-Command -Name "pwsh" -ErrorAction SilentlyContinue).Source
            }
        }

        # Self-Test 5a: Child process with -IncludeJsonOutput emits machine-readable JSON on StdOut AND human-readable text on StdErr cleanly
        $badJsonFile = Join-Path $selfTmp "bad_diag.json"
        $jsonProc = Invoke-SamAttWorkflowAstChildProcess -PowerShellExe $psExe -ScriptPath $GateScriptPath -WorkingDirectory $badRepo -ArgumentsLine ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -RepoRoot "{1}" -IncludeJsonOutput -JsonDiagnosticsPath "{2}"' -f $GateScriptPath, $badRepo, $badJsonFile)
        $jsonValidation = Test-SamAttAstFailureDiagnosticContract `
            -ExitCode $jsonProc.ExitCode `
            -JsonText $jsonProc.StdOut `
            -HumanReadableText $jsonProc.StdErr `
            -ExpectedWorkflowFile ".github/workflows/malformed_ci_probe.yml" `
            -ExpectedJobId "broken-job" `
            -ExpectedJobName "Broken PowerShell Syntax Job" `
            -ExpectedStepName "Step With Invalid Variable Colon" `
            -ExpectedErrorId "InvalidVariableReferenceWithDrive" `
            -ExpectedLine 2 `
            -RequireJson `
            -RequireHumanText

        if (-not (Test-Path -LiteralPath $badJsonFile -PathType Leaf)) {
            throw "SELF_TEST_5_FAILED: Expected JsonDiagnosticsPath file was not written at '$badJsonFile'."
        }
        $badJsonDisk = [System.IO.File]::ReadAllText($badJsonFile, [System.Text.UTF8Encoding]::new($false))
        $observedCol = [int]$jsonValidation.MatchedJsonRecord.Column
        [void](Test-SamAttAstFailureDiagnosticContract `
            -ExitCode $jsonProc.ExitCode `
            -JsonText $badJsonDisk `
            -ExpectedWorkflowFile ".github/workflows/malformed_ci_probe.yml" `
            -ExpectedJobId "broken-job" `
            -ExpectedJobName "Broken PowerShell Syntax Job" `
            -ExpectedStepName "Step With Invalid Variable Colon" `
            -ExpectedErrorId "InvalidVariableReferenceWithDrive" `
            -ExpectedLine 2 `
            -ExpectedColumn $observedCol `
            -RequireJson)

        # Self-Test 5b: Default human-readable mode (no -IncludeJsonOutput) verified resilient to PS 5.1 line wrapping
        $textProc = Invoke-SamAttWorkflowAstChildProcess -PowerShellExe $psExe -ScriptPath $GateScriptPath -WorkingDirectory $badRepo -ArgumentsLine ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -RepoRoot "{1}"' -f $GateScriptPath, $badRepo)
        $combinedTextErr = ($textProc.StdOut + "`n" + $textProc.StdErr)
        [void](Test-SamAttAstFailureDiagnosticContract `
            -ExitCode $textProc.ExitCode `
            -HumanReadableText $combinedTextErr `
            -ExpectedWorkflowFile ".github/workflows/malformed_ci_probe.yml" `
            -ExpectedJobId "broken-job" `
            -ExpectedJobName "Broken PowerShell Syntax Job" `
            -ExpectedStepName "Step With Invalid Variable Colon" `
            -ExpectedErrorId "InvalidVariableReferenceWithDrive" `
            -ExpectedLine 2 `
            -ExpectedColumn $observedCol `
            -RequireHumanText)

        [void]$results.Add("ST-05: Malformed workflow failed Early AST Gate non-zero (jsonExit=$($jsonProc.ExitCode), textExit=$($textProc.ExitCode), col=$observedCol) with structured JSON and wrap-normalized diagnostics")

        # Self-Test 6: Valid GitHub Actions ${{ ... }} expressions, multiline YAML | / |- / >, and job defaults.run.shell pass WITHOUT executing commands
        $goodRepo = Join-Path $selfTmp "good_repo"
        $goodWfDir = Join-Path $goodRepo ".github\workflows"
        New-Item -ItemType Directory -Path $goodWfDir -Force | Out-Null
        $goodWfPath = Join-Path $goodWfDir "gh_expr_multiline.yaml"
        $goodWfYaml = @'
name: Multi-expression YAML AST Fixture
on: [push]
jobs:
  expr-job:
    name: Expressions and Multiline YAML Job
    runs-on: windows-latest
    defaults:
      run:
        shell: powershell
    steps:
      - name: Multiline Pipe With GH Expressions
        run: |
          $sha = '${{ github.sha }}'
          $tmp = "${{ runner.temp }}\probe"
          if (${{ inputs.flag }}) {
            Write-Host "Sha=$sha Temp=$tmp Env=$env:TEMP"
          }
          $dryIter = 2
          $msg = "Check #${dryIter}: ok"
          throw "MUST_NOT_EXECUTE_DURING_AST_PARSE"
      - name: Stripped Block Scalar With Valid Scoped Vars
        shell: powershell
        run: |-
          $global:LASTEXITCODE = 0
          $script:counter = 1
          Write-Output "Counter=$script:counter Exit=$global:LASTEXITCODE"
      - name: Folded Block Scalar Step
        run: >
          Write-Host
          "Folded ${{ github.run_id }} done"
      - name: Non-PowerShell Bash Step Should Be Ignored
        shell: bash
        run: |
          echo "not powershell syntax: ${1:-default} $(echo hi)"
          if [ -n "$HOME" ]; then echo ok; fi
'@
        [System.IO.File]::WriteAllText($goodWfPath, ($goodWfYaml + "`n"), [System.Text.UTF8Encoding]::new($false))
        $goodRes = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $goodRepo
        if (-not $goodRes.Ok -or $goodRes.CheckedBlockCount -ne 3 -or $goodRes.ParseErrorCount -ne 0) {
            throw "SELF_TEST_6_FAILED: Expected 3 extracted PowerShell blocks (ignoring bash) with 0 parse errors, got CheckedBlockCount=$($goodRes.CheckedBlockCount), ParseErrorCount=$($goodRes.ParseErrorCount)"
        }
        [void]$results.Add("ST-06: GitHub Actions expressions & multiline YAML | / |- / > validated without command execution (3 PS blocks, 1 bash ignored)")

        # Self-Test 7: Diagnostic formatting matrix (single-line, CRLF/LF wrapping, multi-space/indent, simulated console widths, and fail-closed negative assertions)
        $singleLineDiag = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Detected 1 PowerShell AST parser error(s): Workflow=.github/workflows/malformed_ci_probe.yml | Job=broken-job (Broken PowerShell Syntax Job) | Step=Step With Invalid Variable Colon | ErrorId=InvalidVariableReferenceWithDrive | Line=2 (WorkflowLine~12), Column=$observedCol | Message=Variable reference is not valid."
        $crlfWrappedDiag = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Detected 1`r`nWorkflow=.github/workflows/malformed_ci_probe.yml`r`nJob=broken-job (Broken`r`nPowerShell Syntax Job)`r`nStep=Step With`r`nInvalid Variable Colon`r`nErrorId=InvalidVariableReferenceWithDrive`r`nLine=2 (WorkflowLine~12), Column=$observedCol`r`nMessage=Variable reference is not valid."
        $lfWrappedDiag = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Detected 1`nWorkflow=.github/workflows/malformed_ci_probe.yml`nJob=broken-job (Broken`nPowerShell Syntax Job)`nStep=Step With`nInvalid Variable Colon`nErrorId=InvalidVariableReferenceWithDrive`nLine=2 (WorkflowLine~12), Column=$observedCol`nMessage=Variable reference is not valid."
        $multiSpaceIndentDiag = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED:   Detected 1`r`n    Workflow=.github/workflows/malformed_ci_probe.yml`r`n      Job=broken-job (Broken   PowerShell`r`n        Syntax Job)`r`n      Step=Step   With`r`n        Invalid    Variable`r`n        Colon`r`n      ErrorId=InvalidVariableReferenceWithDrive`r`n      Line=2,   Column=$observedCol`r`n      Message=Variable   reference is not valid."

        # Simulated console width wrapping at word boundaries (widths 40, 60, 80, 120)
        $widthWrappedVariants = New-Object System.Collections.Generic.List[string]
        foreach ($consoleWidth in @(40, 60, 80, 120)) {
            $words = $singleLineDiag -split ' '
            $wLines = New-Object System.Collections.Generic.List[string]
            $curLine = ""
            foreach ($w in $words) {
                if ([string]::IsNullOrEmpty($curLine)) {
                    $curLine = $w
                } elseif (($curLine.Length + 1 + $w.Length) -le $consoleWidth) {
                    $curLine = "$curLine $w"
                } else {
                    [void]$wLines.Add($curLine)
                    $curLine = $w
                }
            }
            if (-not [string]::IsNullOrEmpty($curLine)) {
                [void]$wLines.Add($curLine)
            }
            [void]$widthWrappedVariants.Add(($wLines.ToArray() -join "`r`n"))
        }

        foreach ($positiveText in (@($singleLineDiag, $crlfWrappedDiag, $lfWrappedDiag, $multiSpaceIndentDiag) + $widthWrappedVariants.ToArray())) {
            [void](Test-SamAttAstFailureDiagnosticContract `
                -ExitCode 1 `
                -JsonText $jsonProc.StdOut `
                -HumanReadableText $positiveText `
                -ExpectedWorkflowFile ".github/workflows/malformed_ci_probe.yml" `
                -ExpectedJobId "broken-job" `
                -ExpectedJobName "Broken PowerShell Syntax Job" `
                -ExpectedStepName "Step With Invalid Variable Colon" `
                -ExpectedErrorId "InvalidVariableReferenceWithDrive" `
                -ExpectedLine 2 `
                -ExpectedColumn $observedCol `
                -RequireJson `
                -RequireHumanText)
        }

        # Negative fail-closed assertions (all MUST throw)
        $negDiagCases = @(
            @{ Label = "ZeroExitCode"; Exit = 0; Json = $jsonProc.StdOut; Text = $singleLineDiag },
            @{ Label = "MissingWorkflow"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Job=broken-job (Broken PowerShell Syntax Job) Step=Step With Invalid Variable Colon ErrorId=InvalidVariableReferenceWithDrive Line=2 Column=$observedCol Message=err" },
            @{ Label = "MissingJob"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Step=Step With Invalid Variable Colon ErrorId=InvalidVariableReferenceWithDrive Line=2 Column=$observedCol Message=err" },
            @{ Label = "MissingStep"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=broken-job (Broken PowerShell Syntax Job) ErrorId=InvalidVariableReferenceWithDrive Line=2 Column=$observedCol Message=err" },
            @{ Label = "MissingErrorId"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=broken-job (Broken PowerShell Syntax Job) Step=Step With Invalid Variable Colon Line=2 Column=$observedCol Message=err" },
            @{ Label = "MissingLine"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=broken-job (Broken PowerShell Syntax Job) Step=Step With Invalid Variable Colon ErrorId=InvalidVariableReferenceWithDrive Column=$observedCol Message=err" },
            @{ Label = "MissingColumn"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=broken-job (Broken PowerShell Syntax Job) Step=Step With Invalid Variable Colon ErrorId=InvalidVariableReferenceWithDrive Line=2 Message=err" },
            @{ Label = "WrongErrorId"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=broken-job (Broken PowerShell Syntax Job) Step=Step With Invalid Variable Colon ErrorId=UnexpectedToken Line=2 Column=$observedCol Message=err" },
            @{ Label = "WrongWorkflow"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/other.yml Job=broken-job (Broken PowerShell Syntax Job) Step=Step With Invalid Variable Colon ErrorId=InvalidVariableReferenceWithDrive Line=2 Column=$observedCol Message=err" },
            @{ Label = "WrongJob"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=other-job (Other Job) Step=Step With Invalid Variable Colon ErrorId=InvalidVariableReferenceWithDrive Line=2 Column=$observedCol Message=err" },
            @{ Label = "WrongStep"; Exit = 1; Json = ""; Text = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml Job=broken-job (Broken PowerShell Syntax Job) Step=Other Step ErrorId=InvalidVariableReferenceWithDrive Line=2 Column=$observedCol Message=err" },
            @{ Label = "FalseSuccessMarker"; Exit = 1; Json = ""; Text = ($singleLineDiag + " [PASS] Workflow PowerShell") },
            @{ Label = "JsonOkTrue"; Exit = 1; Json = '{"Ok":true,"FailureCode":"","ParseErrorCount":0,"Failures":[]}'; Text = "" },
            @{ Label = "JsonMissingField"; Exit = 1; Json = ('{"Ok":false,"FailureCode":"WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED","ParseErrorCount":1,"Failures":[{"WorkflowFile":".github/workflows/malformed_ci_probe.yml","JobId":"broken-job","JobName":"broken-job (Broken PowerShell Syntax Job)","StepName":"","ErrorId":"InvalidVariableReferenceWithDrive","Line":2,"Column":' + $observedCol + ',"Message":"err"}]}'); Text = "" },
            @{ Label = "JsonWrongErrorId"; Exit = 1; Json = ('{"Ok":false,"FailureCode":"WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED","ParseErrorCount":1,"Failures":[{"WorkflowFile":".github/workflows/malformed_ci_probe.yml","JobId":"broken-job","JobName":"broken-job (Broken PowerShell Syntax Job)","StepName":"Step With Invalid Variable Colon","ErrorId":"UnexpectedToken","Line":2,"Column":' + $observedCol + ',"Message":"err"}]}'); Text = "" },
            @{ Label = "JsonWrongColumn"; Exit = 1; Json = ('{"Ok":false,"FailureCode":"WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED","ParseErrorCount":1,"Failures":[{"WorkflowFile":".github/workflows/malformed_ci_probe.yml","JobId":"broken-job","JobName":"broken-job (Broken PowerShell Syntax Job)","StepName":"Step With Invalid Variable Colon","ErrorId":"InvalidVariableReferenceWithDrive","Line":2,"Column":' + ($observedCol + 99) + ',"Message":"err"}]}'); Text = "" }
        )

        foreach ($negCase in $negDiagCases) {
            $threw = $false
            try {
                [void](Test-SamAttAstFailureDiagnosticContract `
                    -ExitCode ([int]$negCase.Exit) `
                    -JsonText ([string]$negCase.Json) `
                    -HumanReadableText ([string]$negCase.Text) `
                    -ExpectedWorkflowFile ".github/workflows/malformed_ci_probe.yml" `
                    -ExpectedJobId "broken-job" `
                    -ExpectedJobName "Broken PowerShell Syntax Job" `
                    -ExpectedStepName "Step With Invalid Variable Colon" `
                    -ExpectedErrorId "InvalidVariableReferenceWithDrive" `
                    -ExpectedLine 2 `
                    -ExpectedColumn $observedCol)
            } catch {
                if ($_.Exception.Message -match "DIAGNOSTIC_CONTRACT_FAILED") {
                    $threw = $true
                }
            }
            if (-not $threw) {
                throw "SELF_TEST_7_FAILED: Negative diagnostic case '$($negCase.Label)' failed to fail closed."
            }
        }
        [void]$results.Add("ST-07: Verified JSON + single-line/CRLF/LF/multi-space/4-width wrapping and 16 fail-closed negative diagnostic assertions")

        # Self-Test 8: Collect-All across multiple invalid .ps1 files without stopping at first failure
        $multiPsRepo = Join-Path $selfTmp "multi_broken_ps_repo"
        $multiWfDir = Join-Path $multiPsRepo ".github\workflows"
        $multiScriptsDir = Join-Path $multiPsRepo "scripts"
        New-Item -ItemType Directory -Path $multiWfDir, $multiScriptsDir -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $multiWfDir "ok.yml"), "name: Ok`non: [push]`njobs:`n  ok:`n    runs-on: windows-latest`n    steps:`n      - run: Write-Host 'ok'`n", [System.Text.UTF8Encoding]::new($false))
        $badFnProbe = "Write-Group" + "Results()"
        [System.IO.File]::WriteAllText((Join-Path $multiScriptsDir "broken_one.ps1"), ("param([string]`$Root)`n`$x = " + $badFnProbe + "`n"), [System.Text.UTF8Encoding]::new($false))
        [System.IO.File]::WriteAllText((Join-Path $multiScriptsDir "broken_two.ps1"), "param([string]`$Root)`nthrow `"Error #`$dryIter: invalid`"`n", [System.Text.UTF8Encoding]::new($false))
        $multiRes = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $multiPsRepo -ReturnResultObject
        $failedFiles = @($multiRes.Failures | ForEach-Object { $_.WorkflowFile } | Select-Object -Unique)
        if ($multiRes.Ok -or ($failedFiles -notcontains "scripts/broken_one.ps1") -or ($failedFiles -notcontains "scripts/broken_two.ps1")) {
            throw "SELF_TEST_8_FAILED: Expected collect-all .ps1 AST scan to report BOTH scripts/broken_one.ps1 and scripts/broken_two.ps1, got: $($failedFiles -join ', ')"
        }
        [void]$results.Add("ST-08: Collect-all .ps1 AST scan reported all multiple invalid files without stopping early")

        # Self-Test 9: Context-aware GitHub Actions expression detection (legitimate examples PASS; unresolved executable expressions FAIL; all collected)
        $exprOpen = '$' + '{{'
        $ctxPassRepo = Join-Path $selfTmp "ctx_expr_pass_repo"
        $ctxPassWfDir = Join-Path $ctxPassRepo ".github\workflows"
        $ctxPassScriptsDir = Join-Path $ctxPassRepo "scripts"
        New-Item -ItemType Directory -Path $ctxPassWfDir, $ctxPassScriptsDir -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $ctxPassWfDir "ok.yml"), "name: Ok`non: [push]`njobs:`n  ok:`n    runs-on: windows-latest`n    steps:`n      - run: Write-Host 'ok'`n", [System.Text.UTF8Encoding]::new($false))
        $validCtxLines = @(
            'param([string]$Root = "")',
            ("# Comment mentioning " + $exprOpen + " github.sha }} cleanly"),
            ("<# Block comment with " + $exprOpen + " runner.temp }} cleanly #>"),
            ('$marker = ''' + $exprOpen + ''''),
            ('$diagPlaceholder = "External script must not contain `' + $exprOpen + ' ... }} syntax."'),
            ('$singlePlaceholder = ''Placeholder ' + $exprOpen + ' ... }}'''),
            ('$escapedExample = "Example literal `' + $exprOpen + ' github.sha }} in message."'),
            '$wfFixture = @''',
            'name: Fixture',
            'on: [push]',
            'jobs:',
            '  probe:',
            '    runs-on: windows-latest',
            '    steps:',
            '      - run: |',
            ('          $sha = ''' + $exprOpen + ' github.sha }}'''),
            '''@',
            '$dryIter = 3',
            '$validBraced = "Iter #${dryIter}: $env:TEMP"',
            'Write-Output $validBraced'
        )
        [System.IO.File]::WriteAllText((Join-Path $ctxPassScriptsDir "valid_expressions_and_comments.ps1"), (($validCtxLines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
        $ctxPassRes = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $ctxPassRepo -ReturnResultObject
        if (-not $ctxPassRes.Ok -or $ctxPassRes.ParseErrorCount -ne 0) {
            throw "SELF_TEST_9_FAILED: Legitimate comments, patterns, diagnostic strings, and YAML fixtures raised false positive: $($ctxPassRes.HumanReadableDiagnostic)"
        }

        $ctxFailRepo = Join-Path $selfTmp "ctx_expr_fail_repo"
        $ctxFailWfDir = Join-Path $ctxFailRepo ".github\workflows"
        $ctxFailScriptsDir = Join-Path $ctxFailRepo "scripts"
        New-Item -ItemType Directory -Path $ctxFailWfDir, $ctxFailScriptsDir -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $ctxFailWfDir "ok.yml"), "name: Ok`non: [push]`njobs:`n  ok:`n    runs-on: windows-latest`n    steps:`n      - run: Write-Host 'ok'`n", [System.Text.UTF8Encoding]::new($false))
        $badCtxLines = @(
            'param([string]$Root = "")',
            ('$sha = ' + $exprOpen + ' github.sha }}'),
            ('if (' + $exprOpen + ' inputs.flag }}) { Write-Host "ok" }'),
            ('$tmp = "' + $exprOpen + ' runner.temp }}\probe"'),
            ('$single = ''' + $exprOpen + ' github.actor }}'''),
            'throw "Broken #$dryIter: syntax"'
        )
        [System.IO.File]::WriteAllText((Join-Path $ctxFailScriptsDir "bad_exec_expr.ps1"), (($badCtxLines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
        $ctxFailRes = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $ctxFailRepo -ReturnResultObject
        if ($ctxFailRes.Ok) {
            throw "SELF_TEST_9_FAILED: Unresolved executable expressions in bad_exec_expr.ps1 unexpectedly passed."
        }
        $unresFailures = @($ctxFailRes.Failures | Where-Object { $_.ErrorId -eq "UnresolvedGitHubActionsExpression" })
        $unresLines = @($unresFailures | ForEach-Object { [int]$_.Line })
        foreach ($expectedLn in @(2, 3, 4, 5)) {
            if ($unresLines -notcontains $expectedLn) {
                throw "SELF_TEST_9_FAILED: Expected UnresolvedGitHubActionsExpression at line $expectedLn, got lines=[$($unresLines -join ',')]. Diagnostic: $($ctxFailRes.HumanReadableDiagnostic)"
            }
        }
        foreach ($uf in $unresFailures) {
            if ([int]$uf.Column -le 1 -or [string]::IsNullOrWhiteSpace([string]$uf.ExtentText)) {
                throw "SELF_TEST_9_FAILED: Expected exact Column > 1 and non-empty ExtentText context on UnresolvedGitHubActionsExpression (line=$($uf.Line), col=$($uf.Column))."
            }
        }
        $syntaxErrs = @($ctxFailRes.Failures | Where-Object { $_.ErrorId -eq "InvalidVariableReferenceWithDrive" -and [int]$_.Line -eq 6 })
        if ($syntaxErrs.Count -eq 0) {
            throw "SELF_TEST_9_FAILED: Expected InvalidVariableReferenceWithDrive on line 6 to be collected alongside UnresolvedGitHubActionsExpression failures."
        }

        $ctxChildJson = Join-Path $selfTmp "ctx_fail_diag.json"
        $ctxProc = Invoke-SamAttWorkflowAstChildProcess -PowerShellExe $psExe -ScriptPath $GateScriptPath -WorkingDirectory $ctxFailRepo -ArgumentsLine ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -RepoRoot "{1}" -IncludeJsonOutput -JsonDiagnosticsPath "{2}"' -f $GateScriptPath, $ctxFailRepo, $ctxChildJson)
        if ($ctxProc.ExitCode -eq 0) {
            throw "SELF_TEST_9_FAILED: Child process must exit non-zero on unresolved executable expression."
        }
        $ctxJsonObj = ([System.IO.File]::ReadAllText($ctxChildJson, [System.Text.UTF8Encoding]::new($false))) | ConvertFrom-Json
        if ([bool]$ctxJsonObj.Ok -ne $false -or [int]$ctxJsonObj.ParseErrorCount -lt 5) {
            throw "SELF_TEST_9_FAILED: Expected Ok=false and ParseErrorCount >= 5 in JSON diagnostic output."
        }
        [void]$results.Add("ST-09: Context-aware expression validation passed legitimate examples and collected all unresolved executable expressions + syntax errors with exact line/column/context")

        $selfOk = $true
    } finally {
        if (Test-Path -LiteralPath $selfTmp) {
            try {
                Remove-Item -LiteralPath $selfTmp -Recurse -Force -ErrorAction Stop
            } catch {
                if ($selfOk) {
                    throw "SELF_TEST_CLEANUP_FAILED: Failed to remove '$selfTmp': $($_.Exception.Message)"
                } else {
                    Write-Warning "SELF_TEST_CLEANUP_WARN: Failed to remove '$selfTmp': $($_.Exception.Message)"
                }
            }
        }
    }

    return [PSCustomObject]@{
        Ok      = $true
        Checks  = @($results.ToArray())
        Summary = ($results.ToArray() -join "; ")
    }
}

# Validate own script AST & parameter block cleanly
$selfTokens = $null
$selfParseErrors = $null
$selfAst = [System.Management.Automation.Language.Parser]::ParseFile($PSCommandPath, [ref]$selfTokens, [ref]$selfParseErrors)
if ($null -ne $selfParseErrors -and $selfParseErrors.Count -gt 0) {
    $msg = ($selfParseErrors | ForEach-Object { "$($_.ErrorId) L$($_.Extent.StartLineNumber):$($_.Extent.StartColumnNumber) $($_.Message)" }) -join "; "
    throw "SELF_SCRIPT_AST_ERROR: $msg"
}
if ($null -eq $selfAst -or $null -eq $selfAst.ParamBlock) {
    throw "SELF_SCRIPT_PARAM_BLOCK_MISSING: Test_Workflow_PowerShell_Ast.ps1 must declare a top-level param(...) block."
}

$resolvedRepoRoot = if (-not [string]::IsNullOrWhiteSpace($RepoRoot)) {
    [System.IO.Path]::GetFullPath($RepoRoot)
} else {
    [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
}

$astResult = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $resolvedRepoRoot -WorkflowsRelativeDir $WorkflowsRelativeDir -ReturnResultObject

if (-not $astResult.Ok) {
    $failurePayload = [PSCustomObject]@{
        Ok                 = $false
        FailureCode        = $astResult.FailureCode
        PSVersion          = [string]$PSVersionTable.PSVersion
        CheckedFileCount   = $astResult.CheckedFileCount
        CheckedScriptCount = $astResult.CheckedScriptCount
        CheckedBlockCount  = $astResult.CheckedBlockCount
        ParseErrorCount    = $astResult.ParseErrorCount
        WorkflowFiles      = $astResult.WorkflowFiles
        ScriptFiles        = $astResult.ScriptFiles
        Failures           = $astResult.Failures
        SelfTestsPassed    = $null
        SelfTestSummary    = @()
    }
    $failureJson = $failurePayload | ConvertTo-Json -Depth 6 -Compress
    if (-not [string]::IsNullOrWhiteSpace($JsonDiagnosticsPath)) {
        [System.IO.File]::WriteAllText($JsonDiagnosticsPath, ($failureJson + "`n"), [System.Text.UTF8Encoding]::new($false))
    }
    if ($IncludeJsonOutput) {
        [Console]::Out.WriteLine($failureJson)
        [Console]::Error.WriteLine($astResult.HumanReadableDiagnostic)
        exit 1
    }
    throw $astResult.HumanReadableDiagnostic
}

$selfTestResult = $null
if ($RunSelfTests) {
    $selfTestResult = Invoke-SamAttWorkflowAstSelfTests -RepoRoot $resolvedRepoRoot -GateScriptPath $PSCommandPath
}

if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
    throw "WORKFLOW_AST_UNEXPECTED_LASTEXITCODE: Unexpected non-zero `$LASTEXITCODE=$([int]$LASTEXITCODE) at Workflow AST Gate completion."
}

$outputPayload = [PSCustomObject]@{
    Ok                 = $true
    FailureCode        = ""
    PSVersion          = [string]$PSVersionTable.PSVersion
    CheckedFileCount   = $astResult.CheckedFileCount
    CheckedScriptCount = $astResult.CheckedScriptCount
    CheckedBlockCount  = $astResult.CheckedBlockCount
    ParseErrorCount    = 0
    WorkflowFiles      = $astResult.WorkflowFiles
    ScriptFiles        = $astResult.ScriptFiles
    Failures           = @()
    SelfTestsPassed    = if ($RunSelfTests) { [bool]$selfTestResult.Ok } else { $null }
    SelfTestSummary    = if ($RunSelfTests) { $selfTestResult.Checks } else { @() }
}
$outputJson = $outputPayload | ConvertTo-Json -Depth 6 -Compress
if (-not [string]::IsNullOrWhiteSpace($JsonDiagnosticsPath)) {
    [System.IO.File]::WriteAllText($JsonDiagnosticsPath, ($outputJson + "`n"), (New-Object System.Text.UTF8Encoding($false)))
}

if ($IncludeJsonOutput) {
    [Console]::Out.WriteLine($outputJson)
} else {
    Write-Host ("[PASS] Workflow & Scripts PowerShell 5.1 AST Validation Gate: {0} block(s)/script(s) ({1} workflow(s), {2} .ps1 script(s)) parsed cleanly (PS={3})." -f $astResult.CheckedBlockCount, $astResult.CheckedFileCount, $astResult.CheckedScriptCount, $PSVersionTable.PSVersion) -ForegroundColor Green
    if ($RunSelfTests) {
        foreach ($chk in $selfTestResult.Checks) {
            Write-Host "  [PASS] $chk" -ForegroundColor Green
        }
    }
}

$global:LASTEXITCODE = 0
exit 0
