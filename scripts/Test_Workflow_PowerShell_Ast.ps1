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
    [switch]$IncludeJsonOutput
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

function Invoke-SamAttWorkflowPowerShellAstValidation {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [string]$WorkflowsRelativeDir = ".github\workflows",
        [string]$FailureCode = "WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED"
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
                $sanitizedScript = Convert-SamAttGitHubActionsExpressionsForAst -ScriptText ([string]$blk.ScriptText)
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

    if ($parseFailures.Count -gt 0) {
        $diagLines = New-Object System.Collections.Generic.List[string]
        foreach ($pf in $parseFailures) {
            [void]$diagLines.Add(
                "Workflow=$($pf.WorkflowFile) | Job=$($pf.JobName) | Step=$($pf.StepName) | ErrorId=$($pf.ErrorId) | Line=$($pf.Line) (WorkflowLine~$($pf.WorkflowLine)), Column=$($pf.Column) | Message=$($pf.Message)"
            )
        }
        $diagSummary = ($diagLines.ToArray() -join [Environment]::NewLine)
        throw "${FailureCode}: Detected $($parseFailures.Count) PowerShell AST parser error(s):$([Environment]::NewLine)$diagSummary"
    }

    return [PSCustomObject]@{
        Ok                = $true
        CheckedFileCount  = $wfFiles.Count
        CheckedBlockCount = $checkedBlocks
        ParseErrorCount   = 0
        WorkflowFiles     = @($wfFiles | ForEach-Object { $_.Name })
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

    # Self-Test 4: All existing repository workflow PowerShell blocks parse cleanly
    $repoAstRes = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $RepoRoot
    if (-not $repoAstRes.Ok -or $repoAstRes.CheckedBlockCount -lt 10 -or $repoAstRes.ParseErrorCount -ne 0) {
        throw "SELF_TEST_4_FAILED: Repository workflow AST check returned unexpected result."
    }
    [void]$results.Add("ST-04: Repository workflows parsed cleanly ($($repoAstRes.CheckedBlockCount) blocks across $($repoAstRes.CheckedFileCount) files)")

    # Self-Test 5 & 6: Temp fixture tests for malformed workflow rejection (child PS 5.1 non-zero exit + diagnostics) and GitHub Actions ${{ ... }} + multiline YAML
    $selfTmp = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_wf_ast_selftest_" + [Guid]::NewGuid().ToString("N"))
    $selfOk = $false
    try {
        # Self-Test 5: Malformed workflow YAML block must fail the Early Workflow AST Gate cleanly with diagnostics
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
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $psExe
        $psi.Arguments = ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -RepoRoot "{1}"' -f $GateScriptPath, $badRepo)
        $psi.WorkingDirectory = $badRepo
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true

        $proc = [System.Diagnostics.Process]::Start($psi)
        $badStdOut = $proc.StandardOutput.ReadToEnd()
        $badStdErr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        $badExitCode = [int]$proc.ExitCode
        $badOutText = ($badStdOut + "`n" + $badStdErr)
        if ($badExitCode -eq 0) {
            throw "SELF_TEST_5_FAILED: Malformed workflow fixture unexpectedly exited 0."
        }
        foreach ($diagMarker in @("malformed_ci_probe.yml", "Broken PowerShell Syntax Job", "Step With Invalid Variable Colon", "InvalidVariableReferenceWithDrive", "Line=2", "Column=")) {
            if ($badOutText -notmatch [regex]::Escape($diagMarker)) {
                throw "SELF_TEST_5_FAILED: Expected diagnostic '$diagMarker' missing from gate failure output: $badOutText"
            }
        }
        [void]$results.Add("ST-05: Malformed workflow block failed Early AST Gate non-zero (exit=$badExitCode) with exact diagnostics")

        # Self-Test 6: Valid GitHub Actions ${{ ... }} expressions, multiline YAML | / |- / >, and job defaults.run.shell must pass WITHOUT executing commands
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

$astResult = Invoke-SamAttWorkflowPowerShellAstValidation -RepoRoot $resolvedRepoRoot -WorkflowsRelativeDir $WorkflowsRelativeDir
$selfTestResult = $null
if ($RunSelfTests) {
    $selfTestResult = Invoke-SamAttWorkflowAstSelfTests -RepoRoot $resolvedRepoRoot -GateScriptPath $PSCommandPath
}

if ((Test-Path -LiteralPath variable:\LASTEXITCODE) -and ([int]$LASTEXITCODE -ne 0)) {
    throw "WORKFLOW_AST_UNEXPECTED_LASTEXITCODE: Unexpected non-zero `$LASTEXITCODE=$([int]$LASTEXITCODE) at Workflow AST Gate completion."
}

$outputPayload = [PSCustomObject]@{
    Ok                = $true
    PSVersion         = [string]$PSVersionTable.PSVersion
    CheckedFileCount  = $astResult.CheckedFileCount
    CheckedBlockCount = $astResult.CheckedBlockCount
    WorkflowFiles     = $astResult.WorkflowFiles
    SelfTestsPassed   = if ($RunSelfTests) { [bool]$selfTestResult.Ok } else { $null }
    SelfTestSummary   = if ($RunSelfTests) { $selfTestResult.Checks } else { @() }
}

if ($IncludeJsonOutput) {
    Write-Output ($outputPayload | ConvertTo-Json -Depth 5 -Compress)
} else {
    Write-Host ("[PASS] Workflow PowerShell 5.1 AST Validation Gate: {0} block(s) across {1} workflow file(s) parsed cleanly (PS={2})." -f $astResult.CheckedBlockCount, $astResult.CheckedFileCount, $PSVersionTable.PSVersion) -ForegroundColor Green
    if ($RunSelfTests) {
        foreach ($chk in $selfTestResult.Checks) {
            Write-Host "  [PASS] $chk" -ForegroundColor Green
        }
    }
}
