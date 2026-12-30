<#
.SYNOPSIS
    Sam_Att V2 Standalone - Shared Bootstrap Runtime, Root-Scoped Robocopy, Source Completeness & Native Command Helpers
.DESCRIPTION
    Implements SAM-DEV V1.2 production upgrade invariants for Windows PowerShell 5.1:
    - P0-01: Strictly root-scoped Robocopy directory exclusions (never bare "Config", "Certs", "Logs"
             that accidentally strip nested backend/src/config/) + post-copy source completeness verification.
    - P0-02: Trusted verification runtime resolution (never falls back to unverified candidate staging code).
    - P0-03: Working directory isolation via explicit ProcessStartInfo.WorkingDirectory and Push-Location/Pop-Location
             plus Node module resolution confinement verification (blocks cross-app bleed such as Procurement).
    - P0-05: Safe PowerShell 5.1 native command execution via System.Diagnostics.Process async stdout/stderr
             so exit-code-0 stderr warnings never raise NativeCommandError while non-zero exit codes always fail closed.
    - P0-06: Secret-redacted deployment logging + full command output visibility + isolated structured JSON.
    Note: Contains ZERO package manager invocations so privileged SYSTEM scripts may safely dot-source this helper.
#>

function Protect-SamAttLogText {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return "" }
    $s = [string]$Text
    $s = [regex]::Replace($s, '(?i)(password|pwd|secret|token|apikey|api_key|jwt_secret|authorization)\s*([:=])\s*([^\r\n\s"'']+|"[^"]*"|''[^'']*'')', '$1$2***REDACTED***')
    $s = [regex]::Replace($s, '(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}', '$1 ***REDACTED***')
    $s = [regex]::Replace($s, '(?i)\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{12,}', '***REDACTED***')
    $s = [regex]::Replace($s, '(?i)(https?://)([^:/\s@]+):([^@/\s]+)@', '$1***:***@')
    return $s
}

function Test-SamAttJsonStdoutSuppressed {
    return ($env:SAM_ATT_JSON_STDOUT_SUPPRESS -eq "1")
}

function Enter-SamAttJsonStdoutSuppression {
    $previousValue = $env:SAM_ATT_JSON_STDOUT_SUPPRESS
    $env:SAM_ATT_JSON_STDOUT_SUPPRESS = "1"
    return $previousValue
}

function Exit-SamAttJsonStdoutSuppression {
    param([AllowNull()][string]$PreviousValue = $null)
    if ([string]::IsNullOrEmpty($PreviousValue)) {
        Remove-Item Env:SAM_ATT_JSON_STDOUT_SUPPRESS -ErrorAction SilentlyContinue
    } else {
        $env:SAM_ATT_JSON_STDOUT_SUPPRESS = $PreviousValue
    }
}

function Write-SamAttDeployLog {
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [string]$LogFilePath = "",
        [ValidateSet("INFO", "WARN", "ERROR", "SUCCESS", "STEP")]
        [string]$Level = "INFO"
    )
    $safeMsg = Protect-SamAttLogText -Text $Message
    $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
    $line = "[$ts] [$Level] $safeMsg"
    if (-not [string]::IsNullOrWhiteSpace($LogFilePath)) {
        try {
            $dir = Split-Path -Parent $LogFilePath
            if (-not [string]::IsNullOrWhiteSpace($dir) -and -not (Test-Path -LiteralPath $dir)) {
                New-Item -ItemType Directory -Path $dir -Force | Out-Null
            }
            $utf8NoBomLog = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::AppendAllText($LogFilePath, ($line + "`r`n"), $utf8NoBomLog)
        } catch {
            # Best-effort file log write; console output still emitted below
        }
    }
    if (-not (Test-SamAttJsonStdoutSuppressed)) {
        $color = switch ($Level) {
            "ERROR"   { "Red" }
            "WARN"    { "Yellow" }
            "SUCCESS" { "Green" }
            "STEP"    { "Cyan" }
            default   { "Gray" }
        }
        Write-Host $safeMsg -ForegroundColor $color
    }
}

function Format-WindowsArgvString {
    param([AllowEmptyString()][AllowEmptyCollection()][string[]]$Arguments = @())
    if ($null -eq $Arguments -or $Arguments.Count -eq 0) { return "" }
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($rawArg in $Arguments) {
        $a = [string]$rawArg
        if ($a -eq "") {
            [void]$parts.Add('""')
        } elseif ($a -notmatch '[\s"]') {
            [void]$parts.Add($a)
        } else {
            $sb = New-Object System.Text.StringBuilder
            [void]$sb.Append('"')
            $bsCount = 0
            for ($i = 0; $i -lt $a.Length; $i++) {
                $ch = $a[$i]
                if ($ch -eq '\') {
                    $bsCount++
                } elseif ($ch -eq '"') {
                    [void]$sb.Append(('\' * ($bsCount * 2 + 1)) + '"')
                    $bsCount = 0
                } else {
                    if ($bsCount -gt 0) {
                        [void]$sb.Append(('\' * $bsCount))
                        $bsCount = 0
                    }
                    [void]$sb.Append($ch)
                }
            }
            if ($bsCount -gt 0) {
                [void]$sb.Append(('\' * ($bsCount * 2)))
            }
            [void]$sb.Append('"')
            [void]$parts.Add($sb.ToString())
        }
    }
    return ($parts -join ' ')
}

function Invoke-SamAttNativeCommand {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [AllowEmptyString()][AllowEmptyCollection()][string[]]$Arguments = @(),
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [string]$LogFilePath = "",
        [switch]$StreamToConsole,
        [string]$FailureCode = "CLI_COMMAND_FAILED",
        [switch]$AllowNonZeroExit,
        [hashtable]$EnvironmentOverrides = $null,
        [AllowEmptyCollection()][string[]]$ClearEnvironmentVariables = @(),
        [switch]$IsolateSamAttEnvironment
    )
    if (-not (Test-Path -LiteralPath $WorkingDirectory)) {
        throw "WORKING_DIR_NOT_FOUND: WorkingDirectory '$WorkingDirectory' does not exist."
    }
    $resolvedWorkDir = [System.IO.Path]::GetFullPath($WorkingDirectory)

    $actualExe = $Executable
    $actualArgs = @($Arguments)
    if ($actualExe -match '(?i)(^|\\)[^\\]+\.(cmd|bat)$') {
        $actualArgs = @("/d", "/c", $Executable) + $Arguments
        $actualExe = if (-not [string]::IsNullOrWhiteSpace($env:ComSpec)) { $env:ComSpec } else { "cmd.exe" }
    }

    $formattedArgs = Format-WindowsArgvString -Arguments $actualArgs
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $actualExe
    $psi.Arguments = $formattedArgs
    $psi.WorkingDirectory = $resolvedWorkDir
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    if ($IsolateSamAttEnvironment -or ($null -ne $ClearEnvironmentVariables -and $ClearEnvironmentVariables.Count -gt 0) -or ($null -ne $EnvironmentOverrides -and $EnvironmentOverrides.Count -gt 0)) {
        $clearPatterns = New-Object 'System.Collections.Generic.List[string]'
        if ($IsolateSamAttEnvironment) {
            foreach ($defaultIsoVar in @(
                "NODE_ENV",
                "SAM_ATT_*",
                "DB_ENGINE",
                "DATABASE_URL",
                "DEMO_MODE_ENABLED",
                "HOSOFFICE_*",
                "SCANNER_*",
                "JWT_SECRET",
                "GITHUB_TOKEN",
                "DOTENV_CONFIG_PATH",
                "npm_config_omit",
                "NPM_CONFIG_OMIT"
            )) {
                [void]$clearPatterns.Add($defaultIsoVar)
            }
        }
        if ($null -ne $ClearEnvironmentVariables) {
            foreach ($clrPat in $ClearEnvironmentVariables) {
                if (-not [string]::IsNullOrWhiteSpace([string]$clrPat)) {
                    [void]$clearPatterns.Add(([string]$clrPat).Trim())
                }
            }
        }

        $overrideKeySet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        if ($null -ne $EnvironmentOverrides) {
            foreach ($ovk in $EnvironmentOverrides.Keys) {
                $ovkStr = ([string]$ovk).Trim()
                if (-not [string]::IsNullOrWhiteSpace($ovkStr)) {
                    [void]$overrideKeySet.Add($ovkStr)
                }
            }
        }

        $existingEnvKeys = @($psi.EnvironmentVariables.Keys)
        foreach ($existingKey in $existingEnvKeys) {
            $ekStr = [string]$existingKey
            $shouldRemove = $overrideKeySet.Contains($ekStr)
            if (-not $shouldRemove) {
                foreach ($pat in $clearPatterns) {
                    if ($pat.EndsWith("*")) {
                        $prefix = $pat.Substring(0, $pat.Length - 1)
                        if ($ekStr.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                            $shouldRemove = $true
                            break
                        }
                    } elseif ([string]::Equals($ekStr, $pat, [System.StringComparison]::OrdinalIgnoreCase)) {
                        $shouldRemove = $true
                        break
                    }
                }
            }
            if ($shouldRemove -and $psi.EnvironmentVariables.ContainsKey($ekStr)) {
                $psi.EnvironmentVariables.Remove($ekStr)
            }
        }

        if ($null -ne $EnvironmentOverrides) {
            foreach ($ovk in $EnvironmentOverrides.Keys) {
                $ovkStr = ([string]$ovk).Trim()
                if ([string]::IsNullOrWhiteSpace($ovkStr)) { continue }
                $ovVal = $EnvironmentOverrides[$ovk]
                if ($null -ne $ovVal) {
                    $psi.EnvironmentVariables[$ovkStr] = [string]$ovVal
                }
            }
        }

        if ($IsolateSamAttEnvironment) {
            $callerClearsTemp = $false
            $callerClearsTmp = $false
            $callerClearsTmpDir = $false
            foreach ($clrPatCheck in $clearPatterns) {
                if ([string]::Equals([string]$clrPatCheck, "TEMP", [System.StringComparison]::OrdinalIgnoreCase)) { $callerClearsTemp = $true }
                if ([string]::Equals([string]$clrPatCheck, "TMP", [System.StringComparison]::OrdinalIgnoreCase)) { $callerClearsTmp = $true }
                if ([string]::Equals([string]$clrPatCheck, "TMPDIR", [System.StringComparison]::OrdinalIgnoreCase)) { $callerClearsTmpDir = $true }
            }
            $hostOsTempRaw = [System.IO.Path]::GetTempPath()
            $hostOsTempCanon = Resolve-SamAttCanonicalLongPath -Path $hostOsTempRaw
            $isWinHost = Test-SamAttIsWindowsPlatform
            if (($isWinHost -and $hostOsTempCanon.Length -gt 3) -or ((-not $isWinHost) -and $hostOsTempCanon.Length -gt 1)) {
                $hostOsTempCanon = $hostOsTempCanon.TrimEnd('\', '/')
            }
            if ((-not $overrideKeySet.Contains("TEMP")) -and (-not $callerClearsTemp)) {
                $psi.EnvironmentVariables["TEMP"] = $hostOsTempCanon
            }
            if ((-not $overrideKeySet.Contains("TMP")) -and (-not $callerClearsTmp)) {
                $psi.EnvironmentVariables["TMP"] = $hostOsTempCanon
            }
            if ((-not $isWinHost) -and (-not $overrideKeySet.Contains("TMPDIR")) -and (-not $callerClearsTmpDir)) {
                $psi.EnvironmentVariables["TMPDIR"] = $hostOsTempCanon
            }
        }
    }

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    if (-not $proc.Start()) {
        throw "${FailureCode}: Failed to start native process '$actualExe'."
    }

    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()
    $stdoutText = $stdoutTask.GetAwaiter().GetResult()
    $stderrText = $stderrTask.GetAwaiter().GetResult()
    $exitCode = $proc.ExitCode
    $proc.Dispose()

    $global:LASTEXITCODE = $exitCode
    $safeStdout = Protect-SamAttLogText -Text $stdoutText
    $safeStderr = Protect-SamAttLogText -Text $stderrText

    if (-not [string]::IsNullOrWhiteSpace($LogFilePath)) {
        $logParent = Split-Path -Parent $LogFilePath
        if (-not [string]::IsNullOrWhiteSpace($logParent) -and -not (Test-Path -LiteralPath $logParent)) {
            New-Item -ItemType Directory -Path $logParent -Force | Out-Null
        }
        $safeCmdLine = Protect-SamAttLogText -Text "$actualExe $formattedArgs"
        $logBlock = New-Object System.Collections.Generic.List[string]
        [void]$logBlock.Add("=== [$([DateTime]::UtcNow.ToString('o'))] CMD: $safeCmdLine (CWD=$resolvedWorkDir, EXIT=$exitCode) ===")
        if (-not [string]::IsNullOrWhiteSpace($safeStdout)) {
            [void]$logBlock.Add("[STDOUT]")
            [void]$logBlock.Add($safeStdout.TrimEnd())
        }
        if (-not [string]::IsNullOrWhiteSpace($safeStderr)) {
            [void]$logBlock.Add("[STDERR]")
            [void]$logBlock.Add($safeStderr.TrimEnd())
        }
        [System.IO.File]::AppendAllText($LogFilePath, (($logBlock -join "`r`n") + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    }

    if ($StreamToConsole -and (-not (Test-SamAttJsonStdoutSuppressed))) {
        if (-not [string]::IsNullOrWhiteSpace($safeStdout)) {
            Write-Host $safeStdout.TrimEnd()
        }
        if (-not [string]::IsNullOrWhiteSpace($safeStderr)) {
            $errColor = if ($exitCode -ne 0) { "Red" } else { "DarkGray" }
            Write-Host $safeStderr.TrimEnd() -ForegroundColor $errColor
        }
    }

    if ($exitCode -ne 0 -and -not $AllowNonZeroExit) {
        if ((-not $StreamToConsole) -and (-not (Test-SamAttJsonStdoutSuppressed))) {
            if (-not [string]::IsNullOrWhiteSpace($safeStdout)) { Write-Host $safeStdout.TrimEnd() -ForegroundColor Red }
            if (-not [string]::IsNullOrWhiteSpace($safeStderr)) { Write-Host $safeStderr.TrimEnd() -ForegroundColor Red }
        }
        $logHint = if (-not [string]::IsNullOrWhiteSpace($LogFilePath)) { " Detailed log: $LogFilePath" } else { "" }
        throw "${FailureCode}: Command exited with code $exitCode.${logHint}`n--- STDOUT ---`n$safeStdout`n--- STDERR ---`n$safeStderr"
    }

    return [PSCustomObject]@{
        ExitCode = $exitCode
        StdOut   = $stdoutText
        StdErr   = $stderrText
        SafeOut  = $safeStdout
        SafeErr  = $safeStderr
    }
}

function ConvertFrom-SamAttStrictJsonOutput {
    param(
        [AllowNull()][object]$ProcessResult = $null,
        [AllowEmptyString()][AllowNull()][string]$Text = "",
        [Nullable[int]]$ExitCode = $null,
        [AllowEmptyCollection()][string[]]$RequiredFields = @(),
        [switch]$RequireObject,
        [switch]$ThrowOnNonZeroExit,
        [string]$Context = "JsonCli",
        [string]$FailureCode = "INVALID_JSON_OUTPUT"
    )
    $rawText = if ($null -ne $ProcessResult -and $null -ne $ProcessResult.PSObject.Properties["StdOut"]) {
        [string]$ProcessResult.StdOut
    } else {
        [string]$Text
    }
    $effExitCode = if ($null -ne $ProcessResult -and $null -ne $ProcessResult.PSObject.Properties["ExitCode"] -and $null -ne $ProcessResult.ExitCode) {
        [int]$ProcessResult.ExitCode
    } elseif ($null -ne $ExitCode) {
        [int]$ExitCode
    } else {
        $null
    }
    $exitDisplay = if ($null -ne $effExitCode) { [string]$effExitCode } else { "unknown" }

    if ([string]::IsNullOrWhiteSpace($rawText)) {
        throw "${FailureCode}_EMPTY (${Context}): Command produced empty stdout (ExitCode=${exitDisplay})."
    }

    $trimmed = $rawText.Trim()
    $looksLikeSingleObject = ($trimmed.StartsWith("{") -and $trimmed.EndsWith("}"))
    $looksLikeSingleArray  = ($trimmed.StartsWith("[") -and $trimmed.EndsWith("]"))
    if (-not ($looksLikeSingleObject -or $looksLikeSingleArray)) {
        $preview = Protect-SamAttLogText -Text $trimmed
        if ($preview.Length -gt 240) { $preview = $preview.Substring(0, 240) + "..." }
        throw "${FailureCode}_MIXED_STDOUT (${Context}): Stdout contains non-JSON text or mixed console output (ExitCode=${exitDisplay}): $preview"
    }
    if ($RequireObject -and (-not $looksLikeSingleObject)) {
        throw "${FailureCode}_NOT_OBJECT (${Context}): Expected a single JSON object on stdout (ExitCode=${exitDisplay})."
    }

    $parsed = $null
    try {
        $parsed = $trimmed | ConvertFrom-Json -ErrorAction Stop
    } catch {
        $preview = Protect-SamAttLogText -Text $trimmed
        if ($preview.Length -gt 240) { $preview = $preview.Substring(0, 240) + "..." }
        throw "${FailureCode}_MALFORMED (${Context}): Failed to parse single valid JSON document from stdout (ExitCode=${exitDisplay}): $($_.Exception.Message) | Preview=$preview"
    }

    if ($null -eq $parsed) {
        throw "${FailureCode}_NULL (${Context}): Parsed JSON payload is null (ExitCode=${exitDisplay})."
    }
    if ($RequireObject -and (($parsed -is [System.Array]) -or (-not ($parsed -is [PSCustomObject] -or $parsed -is [System.Collections.IDictionary])))) {
        throw "${FailureCode}_NOT_OBJECT (${Context}): Parsed JSON root value is not a single object (ExitCode=${exitDisplay})."
    }

    if ($null -ne $RequiredFields -and $RequiredFields.Count -gt 0) {
        foreach ($rf in $RequiredFields) {
            if ([string]::IsNullOrWhiteSpace($rf)) { continue }
            $hasField = $false
            if ($parsed -is [System.Collections.IDictionary]) {
                $hasField = $parsed.Contains($rf)
            } elseif ($null -ne $parsed.PSObject) {
                $hasField = ($null -ne $parsed.PSObject.Properties[$rf])
            }
            if (-not $hasField) {
                throw "${FailureCode}_MISSING_FIELD (${Context}): Parsed JSON payload is missing mandatory field '$rf' (ExitCode=${exitDisplay})."
            }
        }
    }

    $okProp = if ($parsed -is [System.Collections.IDictionary]) {
        if ($parsed.Contains("ok")) { $parsed["ok"] } else { $null }
    } elseif ($null -ne $parsed.PSObject -and $null -ne $parsed.PSObject.Properties["ok"]) {
        $parsed.PSObject.Properties["ok"].Value
    } else {
        $null
    }

    if (($null -ne $effExitCode) -and ($effExitCode -eq 0) -and ($okProp -is [bool]) -and (-not $okProp)) {
        throw "${FailureCode}_EXIT_OK_MISMATCH (${Context}): Process exited 0 while JSON reported ok=false."
    }

    if ($ThrowOnNonZeroExit -and ($null -ne $effExitCode) -and ($effExitCode -ne 0)) {
        throw "${FailureCode}_NONZERO_EXIT (${Context}): Process exited with code ${effExitCode}."
    }

    return $parsed
}

function ConvertTo-SamAttNodeFileUri {
    param(
        [Parameter(Mandatory = $true)][string]$Path
    )
    if ([string]::IsNullOrWhiteSpace($Path)) {
        throw "NODE_IMPORT_PATH_EMPTY: Module path for Node.js --import cannot be empty."
    }
    try {
        $resolvedObj = Resolve-Path -LiteralPath $Path -ErrorAction Stop
        $resolvedPath = $resolvedObj.ProviderPath
    } catch {
        throw "NODE_IMPORT_FILE_NOT_FOUND: Resolved --import module file '$Path' does not exist."
    }
    if ([string]::IsNullOrWhiteSpace($resolvedPath) -or -not [System.IO.File]::Exists($resolvedPath)) {
        throw "NODE_IMPORT_FILE_NOT_FOUND: Resolved --import module file '$resolvedPath' does not exist."
    }

    $normalized = [System.IO.Path]::GetFullPath($resolvedPath)
    $encodedUri = ""
    if ($normalized -match '^\\\\([^\\]+)\\(.+)$') {
        $uncHost = $Matches[1]
        $uncRest = $Matches[2] -replace '\\', '/'
        $segs = @($uncRest.Split('/') | Where-Object { $_ -ne "" }) | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $encodedUri = "file://$uncHost/" + ($segs -join "/")
    } elseif ($normalized -match '^([A-Za-z]:)[\\/](.*)$') {
        $drive = $Matches[1]
        $rest = $Matches[2] -replace '\\', '/'
        $segs = @($rest.Split('/') | Where-Object { $_ -ne "" }) | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $encodedUri = "file:///$drive/" + ($segs -join "/")
    } elseif ($normalized.StartsWith('/')) {
        $segs = @($normalized.TrimStart('/').Split('/') | Where-Object { $_ -ne "" }) | ForEach-Object { [System.Uri]::EscapeDataString($_) }
        $encodedUri = "file:///" + ($segs -join "/")
    } else {
        $encodedUri = ([System.Uri]::new($normalized)).AbsoluteUri
    }

    $uri = [System.Uri]::new($encodedUri)
    if (-not $uri.IsAbsoluteUri -or -not $uri.IsFile -or -not [string]::IsNullOrEmpty($uri.Fragment) -or -not [string]::IsNullOrEmpty($uri.Query)) {
        throw "NODE_IMPORT_INVALID_URI: Failed to build valid file:// URI for '$normalized' (got '$encodedUri')."
    }

    $roundTripLocal = [System.IO.Path]::GetFullPath($uri.LocalPath)
    if (-not [string]::Equals($roundTripLocal, $normalized, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "NODE_IMPORT_URI_ROUNDTRIP_MISMATCH: URI '$($uri.AbsoluteUri)' decoded to '$roundTripLocal' instead of '$normalized'."
    }
    return $uri.AbsoluteUri
}

function Resolve-SamAttCanonicalLongPath {
    param(
        [Parameter(Mandatory = $true)][string]$Path
    )
    if ([string]::IsNullOrWhiteSpace($Path)) {
        throw "CANONICAL_PATH_EMPTY: Cannot canonicalize an empty filesystem path."
    }
    $full = [System.IO.Path]::GetFullPath($Path)
    $isWin = ($PSVersionTable.PSVersion.Major -le 5) -or ($env:OS -eq "Windows_NT") -or ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
    if (-not $isWin) {
        return $full
    }
    if (-not ([System.Management.Automation.PSTypeName]'SamAttWin32PathUtil').Type) {
        $win32Src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SamAttWin32PathUtil {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint GetLongPathNameW(string lpszShortPath, StringBuilder lpszLongPath, uint cchBuffer);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint GetShortPathNameW(string lpszLongPath, StringBuilder lpszShortPath, uint cchBuffer);
}
"@
        Add-Type -TypeDefinition $win32Src -Language CSharp -ErrorAction Stop | Out-Null
    }

    $probePath = $full
    $suffixParts = New-Object System.Collections.Generic.List[string]
    while (-not [string]::IsNullOrWhiteSpace($probePath) -and (-not (Test-Path -LiteralPath $probePath))) {
        $leaf = Split-Path -Leaf $probePath
        $parent = Split-Path -Parent $probePath
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $probePath) {
            break
        }
        [void]$suffixParts.Add($leaf)
        $probePath = $parent
    }

    $expandedBase = $probePath
    if (-not [string]::IsNullOrWhiteSpace($probePath) -and (Test-Path -LiteralPath $probePath)) {
        $cap = [uint32]4096
        $sb = New-Object System.Text.StringBuilder([int]$cap)
        $needed = [SamAttWin32PathUtil]::GetLongPathNameW($probePath, $sb, $cap)
        if ($needed -gt $cap) {
            $sb = New-Object System.Text.StringBuilder([int]($needed + 16))
            $needed = [SamAttWin32PathUtil]::GetLongPathNameW($probePath, $sb, [uint32]($needed + 16))
        }
        if ($needed -gt 0) {
            $expandedBase = $sb.ToString()
        } else {
            try {
                $expandedBase = (Get-Item -LiteralPath $probePath -Force -ErrorAction Stop).FullName
            } catch {
                $expandedBase = $probePath
            }
        }
    }

    $resultPath = $expandedBase
    for ($i = $suffixParts.Count - 1; $i -ge 0; $i--) {
        $resultPath = Join-Path $resultPath $suffixParts[$i]
    }
    return [System.IO.Path]::GetFullPath($resultPath)
}

function Get-SamAttCanonicalRelativePath {
    param(
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [Parameter(Mandatory = $true)][string]$FullPath,
        [string]$FailureCode = "RELATIVE_PATH_BASE_MISMATCH"
    )
    $canonicalBase = (Resolve-SamAttCanonicalLongPath -Path $BaseDir).TrimEnd('\', '/')
    $canonicalFull = (Resolve-SamAttCanonicalLongPath -Path $FullPath).TrimEnd('\', '/')
    $basePrefix = $canonicalBase + [System.IO.Path]::DirectorySeparatorChar
    if (-not $canonicalFull.StartsWith($basePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "${FailureCode}: Path '$canonicalFull' is outside base directory '$canonicalBase'."
    }
    $rel = $canonicalFull.Substring($basePrefix.Length).Replace('\', '/')
    if ([string]::IsNullOrWhiteSpace($rel) -or $rel.StartsWith("/") -or $rel.Contains(":") -or ($rel -split '/' | Where-Object { $_ -eq "" -or $_ -eq "." -or $_ -eq ".." })) {
        throw "${FailureCode}: Normalized relative path '$rel' is invalid (base='$canonicalBase', path='$canonicalFull')."
    }
    return $rel
}

function Write-SamAttNodeRuntimeSummary {
    param(
        [Parameter(Mandatory = $true)]$NodeRuntime,
        [string]$Context = "Runtime",
        [string]$LogFilePath = ""
    )
    $pmVerStr = if (-not [string]::IsNullOrWhiteSpace($NodeRuntime.NpmVersion)) { $NodeRuntime.NpmVersion } else { "unknown" }
    Write-SamAttDeployLog -Message "[$Context] NodeExe='$($NodeRuntime.NodeExe)', NodeVersion='$($NodeRuntime.NodeVersion)', PackageManagerVersion='$pmVerStr'" -LogFilePath $LogFilePath -Level "INFO"
}

function Resolve-SamAttNodeRuntime {
    param(
        [string]$ExplicitPath = "",
        [string]$ExpectedVersion = ""
    )
    $resolvedNode = $null
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath -PathType Leaf)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: -NodeExecutablePath '$ExplicitPath' does not exist."
        }
        $resolvedNode = (Resolve-Path -LiteralPath $ExplicitPath -ErrorAction Stop).ProviderPath
    } elseif (-not [string]::IsNullOrWhiteSpace($env:NODE_EXECUTABLE_PATH)) {
        if (-not (Test-Path -LiteralPath $env:NODE_EXECUTABLE_PATH -PathType Leaf)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: NODE_EXECUTABLE_PATH '$($env:NODE_EXECUTABLE_PATH)' does not exist."
        }
        $resolvedNode = (Resolve-Path -LiteralPath $env:NODE_EXECUTABLE_PATH -ErrorAction Stop).ProviderPath
    } else {
        $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $cmd) {
            $cmd = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
        }
        if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source) -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
            $resolvedNode = (Resolve-Path -LiteralPath $cmd.Source -ErrorAction Stop).ProviderPath
        } else {
            foreach ($cand in @("C:\Program Files\nodejs\node.exe", "D:\Program Files\nodejs\node.exe")) {
                if (Test-Path -LiteralPath $cand -PathType Leaf) {
                    $resolvedNode = $cand
                    break
                }
            }
        }
    }
    if ([string]::IsNullOrWhiteSpace($resolvedNode) -or -not (Test-Path -LiteralPath $resolvedNode -PathType Leaf)) {
        throw "NODE_NOT_FOUND: Node.js executable could not be located."
    }

    $nodeDir = Split-Path -Parent $resolvedNode
    $verRes = Invoke-SamAttNativeCommand -Executable $resolvedNode -Arguments @("-v") -WorkingDirectory $nodeDir -AllowNonZeroExit -FailureCode "NODE_VERSION_QUERY_FAILED"
    $nodeVersion = ($verRes.StdOut | Out-String).Trim()
    if ($verRes.ExitCode -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.(\d+)\.(\d+)$') {
        throw "NODE_VERSION_INVALID: Node.js at '$resolvedNode' returned invalid version '$nodeVersion' (exit $($verRes.ExitCode))."
    }
    $nodeMajor = [int]$Matches[1]
    if ($nodeMajor -lt 22 -or $nodeMajor -gt 26) {
        throw "NODE_VERSION_UNSUPPORTED: Node.js $nodeVersion at '$resolvedNode' is outside supported range (>=22.0.0 <27.0.0)."
    }

    $effectiveExpected = if (-not [string]::IsNullOrWhiteSpace($ExpectedVersion)) {
        $ExpectedVersion.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_EXPECTED_NODE_VERSION)) {
        $env:SAM_ATT_EXPECTED_NODE_VERSION.Trim()
    } else {
        ""
    }
    if (-not [string]::IsNullOrWhiteSpace($effectiveExpected)) {
        if ($effectiveExpected -notmatch '^v') {
            $effectiveExpected = "v$effectiveExpected"
        }
        if ($nodeVersion -ne $effectiveExpected) {
            throw "NODE_VERSION_MISMATCH: Expected Node.js '$effectiveExpected' but resolved '$nodeVersion' at '$resolvedNode'."
        }
    }

    $pmCliJs = ""
    foreach ($pmCliCandidate in @(
        (Join-Path $nodeDir "node_modules\npm\bin\npm-cli.js"),
        (Join-Path (Split-Path -Parent $nodeDir) "lib\node_modules\npm\bin\npm-cli.js")
    )) {
        if (Test-Path -LiteralPath $pmCliCandidate -PathType Leaf) {
            $pmCliJs = $pmCliCandidate
            break
        }
    }

    $pmCmd = Join-Path $nodeDir "npm.cmd"
    if (-not (Test-Path -LiteralPath $pmCmd -PathType Leaf)) {
        $pmCmd = ""
        if ([string]::IsNullOrWhiteSpace($pmCliJs)) {
            $pmCmdLookup = Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -ne $pmCmdLookup -and -not [string]::IsNullOrWhiteSpace($pmCmdLookup.Source)) {
                $pmCmd = $pmCmdLookup.Source
            } else {
                $pmFallback = Get-Command npm -ErrorAction SilentlyContinue | Select-Object -First 1
                $pmCmd = if ($null -ne $pmFallback) { $pmFallback.Source } else { "" }
            }
        }
    }

    $pmVersion = ""
    if (-not [string]::IsNullOrWhiteSpace($pmCliJs)) {
        $pmVerRes = Invoke-SamAttNativeCommand -Executable $resolvedNode -Arguments @($pmCliJs, "-v") -WorkingDirectory $nodeDir -AllowNonZeroExit
        if ($pmVerRes.ExitCode -eq 0) {
            $pmVersion = ($pmVerRes.StdOut | Out-String).Trim()
        }
    } elseif (-not [string]::IsNullOrWhiteSpace($pmCmd)) {
        $pmVerRes = Invoke-SamAttNativeCommand -Executable $pmCmd -Arguments @("-v") -WorkingDirectory $nodeDir -AllowNonZeroExit
        if ($pmVerRes.ExitCode -eq 0) {
            $pmVersion = ($pmVerRes.StdOut | Out-String).Trim()
        }
    }

    return [PSCustomObject]@{
        NodeExe     = $resolvedNode
        NodeDir     = $nodeDir
        NodeVersion = $nodeVersion
        PmCliJs     = $pmCliJs
        PmCmd       = $pmCmd
        NpmVersion  = $pmVersion
    }
}

function Get-SamAttRequiredSourceFiles {
    return @(
        "package.json",
        "package-lock.json",
        "tsconfig.json",
        "vite.config.ts",
        "index.html",
        "server.ts",
        "backend/src/app.ts",
        "backend/src/server.ts",
        "backend/src/config/env.ts",
        "backend/src/config/release.ts",
        "backend/src/database/adapter.ts",
        "backend/src/database/cli-preflight.ts",
        "backend/src/modules/deployment/cli-stage.ts",
        "backend/src/modules/deployment/isolatedStaging.ts",
        "backend/src/modules/deployment/releasePolicy.ts"
    )
}

function Get-SamAttRequiredPrebuiltFiles {
    return @(
        "package.json",
        "server.ts",
        "release-manifest.json",
        "approved-releases.json",
        "build-provenance.json",
        "file-integrity-manifest.json",
        "dist/index.html",
        "backend/src/app.ts",
        "backend/src/server.ts",
        "backend/src/config/env.ts",
        "backend/src/config/release.ts",
        "backend/src/database/adapter.ts",
        "backend/src/database/cli-preflight.ts",
        "backend/src/modules/deployment/cli-stage.ts",
        "backend/src/modules/deployment/isolatedStaging.ts",
        "backend/src/modules/deployment/releasePolicy.ts"
    )
}

function Assert-SamAttDistAssetsComplete {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [string]$FailureCode = "PREBUILT_DIST_ASSET_MISSING"
    )
    $distDir = Join-Path $RootDir "dist"
    $indexHtml = Join-Path $distDir "index.html"
    if (-not (Test-Path -LiteralPath $indexHtml -PathType Leaf)) {
        throw "PREBUILT_DIST_INDEX_MISSING: Missing prebuilt frontend entrypoint 'dist/index.html' in '$RootDir'."
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $indexHtml -FailureCode $FailureCode
    $indexInfo = Get-Item -LiteralPath $indexHtml -Force
    if ($indexInfo.Length -le 0) {
        throw "PREBUILT_DIST_INDEX_MISSING: 'dist/index.html' is empty in '$RootDir'."
    }
    $html = [System.IO.File]::ReadAllText($indexHtml, [System.Text.Encoding]::UTF8)
    if ($html -notmatch '(?i)(<html|<script|<div)') {
        throw "PREBUILT_DIST_INDEX_MISSING: 'dist/index.html' does not contain valid HTML markup in '$RootDir'."
    }
    $canonicalDist = [System.IO.Path]::GetFullPath($distDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $attrMatches = [regex]::Matches($html, '(?i)<(?:script|link)\b[^>]*(?:src|href)\s*=\s*(?:"([^"]+)"|''([^'']+)'')[^>]*>')
    $verifiedAssets = New-Object System.Collections.Generic.List[string]
    foreach ($m in $attrMatches) {
        $rawVal = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
        if ([string]::IsNullOrWhiteSpace($rawVal)) { continue }
        $trimmed = $rawVal.Trim()
        $lower = $trimmed.ToLowerInvariant()
        if (
            $lower.StartsWith("http://") -or
            $lower.StartsWith("https://") -or
            $lower.StartsWith("//") -or
            $lower.StartsWith("data:") -or
            $lower.StartsWith("blob:") -or
            $lower.StartsWith("mailto:") -or
            $trimmed.StartsWith("#")
        ) {
            continue
        }
        $cleanTarget = ($trimmed -split '[?#]')[0].Trim()
        if ([string]::IsNullOrWhiteSpace($cleanTarget)) { continue }
        $rel = $cleanTarget.Replace('\', '/')
        if ($rel.StartsWith("/Sam_Att/", [System.StringComparison]::OrdinalIgnoreCase)) {
            $rel = $rel.Substring(9)
        } elseif ($rel.StartsWith("./")) {
            $rel = $rel.Substring(2)
        } elseif ($rel.StartsWith("/")) {
            $rel = $rel.Substring(1)
        }
        if ([string]::IsNullOrWhiteSpace($rel)) { continue }
        if ($rel -match '^[a-zA-Z]:' -or $rel.Contains("..") -or ($rel.IndexOf([char]0) -ge 0)) {
            throw "${FailureCode}: Unsafe asset reference '$rawVal' in dist/index.html."
        }
        $assetFull = [System.IO.Path]::GetFullPath((Join-Path $distDir ($rel.Replace('/', '\'))))
        if (-not $assetFull.StartsWith($canonicalDist, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "${FailureCode}: Asset reference '$rawVal' escapes dist directory."
        }
        if (-not (Test-Path -LiteralPath $assetFull -PathType Leaf)) {
            throw "${FailureCode}: dist/index.html references missing asset '$rel' in '$distDir'."
        }
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $assetFull -FailureCode $FailureCode
        $assetInfo = Get-Item -LiteralPath $assetFull -Force
        if ($assetInfo.Length -le 0) {
            throw "${FailureCode}: Referenced dist asset '$rel' is empty."
        }
        [void]$verifiedAssets.Add($rel)
    }
    return [PSCustomObject]@{
        Ok             = $true
        IndexHtmlPath  = $indexHtml
        VerifiedAssets = @($verifiedAssets)
    }
}

function Assert-SamAttFileIntegrityManifestValid {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [switch]$RequireSelfContainedEntries,
        [string]$FailureCode = "INVALID_INTEGRITY_MANIFEST"
    )
    $manifestPath = Join-Path $RootDir "file-integrity-manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "${FailureCode}: Missing file-integrity-manifest.json in '$RootDir'."
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $manifestPath -FailureCode $FailureCode
    $rawText = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)
    if ($rawText.Length -gt 0 -and $rawText[0] -eq [char]0xFEFF) {
        $rawText = $rawText.Substring(1)
    }
    $parsed = $null
    try {
        $parsed = $rawText | ConvertFrom-Json
    } catch {
        throw "${FailureCode}: Malformed file-integrity-manifest.json: $($_.Exception.Message)"
    }
    if ($null -eq $parsed -or [int]$parsed.schemaVersion -ne 1 -or [string]$parsed.algorithm -ne "SHA-256" -or $null -eq $parsed.files) {
        throw "${FailureCode}: file-integrity-manifest.json must specify schemaVersion=1, algorithm='SHA-256', and files map."
    }
    $canonicalRootNoSlash = (Resolve-SamAttCanonicalLongPath -Path $RootDir).TrimEnd('\', '/')
    $canonicalRoot = $canonicalRootNoSlash + [System.IO.Path]::DirectorySeparatorChar
    $props = @($parsed.files.PSObject.Properties)
    if ($props.Count -le 0) {
        throw "${FailureCode}: file-integrity-manifest.json contains zero file entries."
    }
    if ($null -ne $parsed.PSObject.Properties["fileCount"]) {
        if ([int]$parsed.fileCount -le 0 -or [int]$parsed.fileCount -ne $props.Count) {
            throw "${FailureCode}: fileCount ($($parsed.fileCount)) does not match actual entries ($($props.Count))."
        }
    }
    $entrySet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
    $entrySetCi = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $verifiedCount = 0
    foreach ($p in $props) {
        $relRaw = [string]$p.Name
        $rel = $relRaw.Replace('\', '/')
        $expectedSha = ([string]$p.Value).Trim().ToLowerInvariant()
        if ([string]::IsNullOrWhiteSpace($rel) -or $rel -ne $rel.Trim() -or $rel.StartsWith("/") -or $rel.EndsWith("/") -or $rel.StartsWith("./") -or $rel.Contains("//") -or $rel -match '^[a-zA-Z]:' -or $rel.Contains("..") -or ($rel.IndexOf([char]0) -ge 0)) {
            throw "${FailureCode}: Invalid relative path '$($p.Name)' in file-integrity-manifest.json."
        }
        if (-not $entrySetCi.Add($rel)) {
            throw "${FailureCode}: Duplicate normalized path '$rel' in file-integrity-manifest.json."
        }
        if ($rel -match '(?i)(^|/)\.env(\.production|\.local)?$|\.(pem|key|pfx|p12)$|(^|/)id_rsa$') {
            throw "UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT: Forbidden secret path '$rel' listed in file-integrity-manifest.json."
        }
        if ($expectedSha -notmatch '^[a-f0-9]{64}$') {
            throw "${FailureCode}: Invalid SHA-256 hex digest for '$rel' in file-integrity-manifest.json."
        }
        $targetFull = Resolve-SamAttCanonicalLongPath -Path (Join-Path $canonicalRootNoSlash ($rel.Replace('/', '\')))
        if (-not $targetFull.StartsWith($canonicalRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "${FailureCode}: Manifest entry '$rel' escapes package root."
        }
        if (-not (Test-Path -LiteralPath $targetFull -PathType Leaf)) {
            throw "PREBUILT_INTEGRITY_HASH_MISMATCH: Listed file '$rel' missing from '$RootDir'."
        }
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $targetFull -FailureCode "PREBUILT_INTEGRITY_HASH_MISMATCH"
        $actualSha = (Get-FileHash -LiteralPath $targetFull -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualSha -ne $expectedSha) {
            throw "PREBUILT_INTEGRITY_HASH_MISMATCH: SHA-256 mismatch for '$rel' (expected $expectedSha, got $actualSha)."
        }
        [void]$entrySet.Add($rel)
        $verifiedCount++
    }
    if ($verifiedCount -le 0 -or $verifiedCount -ne $props.Count) {
        throw "${FailureCode}: Verified entry count ($verifiedCount) does not match manifest count ($($props.Count))."
    }

    $mandatoryEntries = New-Object System.Collections.Generic.List[string]
    foreach ($baseEntry in @(
        "package.json",
        "server.ts",
        "release-manifest.json",
        "approved-releases.json",
        "build-provenance.json",
        "dist/index.html",
        "Config/application.config.example.json",
        "Config/winsw-sam-att.template.xml"
    )) {
        [void]$mandatoryEntries.Add($baseEntry)
    }
    if ($RequireSelfContainedEntries) {
        foreach ($scEntry in @(
            "Runtime/Node/node.exe",
            "Runtime/Node/runtime-manifest.json",
            "Service/WinSW/SamAttV2Standalone.exe",
            "dependency-manifest.json"
        )) {
            [void]$mandatoryEntries.Add($scEntry)
        }
    }
    foreach ($reqEntry in $mandatoryEntries) {
        if (-not $entrySet.Contains($reqEntry)) {
            throw "${FailureCode}: file-integrity-manifest.json missing mandatory entry '$reqEntry'."
        }
    }
    return [PSCustomObject]@{
        Ok                = $true
        FileCount         = $verifiedCount
        VerifiedFileCount = $verifiedCount
    }
}

function Assert-SamAttPrebuiltPackageComplete {
    param(
        [Parameter(Mandatory = $true)][string]$PackageRoot,
        [string]$ExpectedSourceRoot = "",
        [switch]$RequireRuntimeModules,
        [string]$FailureCode = "PREBUILT_PACKAGE_INCOMPLETE"
    )
    if (-not (Test-Path -LiteralPath $PackageRoot -PathType Container)) {
        throw "${FailureCode}: Package root '$PackageRoot' does not exist."
    }

    $requiredBackendFiles = @(
        "package.json",
        "server.ts",
        "backend/src/app.ts",
        "backend/src/server.ts",
        "backend/src/config/env.ts",
        "backend/src/config/release.ts",
        "backend/src/database/adapter.ts",
        "backend/src/database/cli-migrate.ts",
        "backend/src/database/cli-preflight.ts",
        "backend/src/utils/logger.ts",
        "backend/src/modules/deployment/cli-stage.ts",
        "backend/src/modules/deployment/isolatedStaging.ts",
        "backend/src/modules/deployment/releasePolicy.ts"
    )
    $requiredMigrations = @(
        "database/migrations/001_initial_schema.sql",
        "database/migrations/002_attendance_matching_engine.sql",
        "database/migrations/003_historical_import_and_mapping.sql",
        "database/migrations/004_default_shift_templates.sql",
        "database/migrations/005_default_shift_by_personnel_type.sql",
        "database/migrations/006_part_b_governance.sql",
        "database/migrations/007_smart_shift_and_holiday_management.sql",
        "database/migrations/008_department_shift_submissions.sql"
    )
    $requiredMetadataFiles = @(
        "release-manifest.json",
        "build-provenance.json",
        "approved-releases.json",
        "file-integrity-manifest.json",
        "Config/application.config.example.json",
        "Config/winsw-sam-att.template.xml"
    )

    $checkedSourceCount = 0
    foreach ($relPath in ($requiredBackendFiles + $requiredMigrations)) {
        $pkgFile = Join-Path $PackageRoot ($relPath.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $pkgFile -PathType Leaf)) {
            throw "${FailureCode}: Required package file missing: '$relPath'."
        }
        $pkgInfo = Get-Item -LiteralPath $pkgFile -Force
        if ($pkgInfo.Length -le 0) {
            throw "${FailureCode}: Required package file is empty: '$relPath'."
        }
        if (-not [string]::IsNullOrWhiteSpace($ExpectedSourceRoot)) {
            $srcFile = Join-Path $ExpectedSourceRoot ($relPath.Replace('/', '\'))
            if (-not (Test-Path -LiteralPath $srcFile -PathType Leaf)) {
                throw "${FailureCode}: Expected source file missing in workspace: '$relPath'."
            }
            $srcSha = (Get-FileHash -LiteralPath $srcFile -Algorithm SHA256).Hash.ToLowerInvariant()
            $pkgSha = (Get-FileHash -LiteralPath $pkgFile -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($srcSha -ne $pkgSha) {
                throw "${FailureCode}: SHA-256 parity mismatch for '$relPath' (source=$srcSha, package=$pkgSha)."
            }
        }
        $checkedSourceCount++
    }

    foreach ($metaRel in $requiredMetadataFiles) {
        $metaFull = Join-Path $PackageRoot ($metaRel.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $metaFull -PathType Leaf)) {
            throw "${FailureCode}: Required package metadata missing: '$metaRel'."
        }
    }

    Assert-SamAttApprovedConfigTemplatesComplete -RootDir $PackageRoot -ForbidExtraConfigFiles -FailureCode $FailureCode
    [void](Assert-SamAttDistAssetsComplete -RootDir $PackageRoot -FailureCode $FailureCode)
    $intCheck = Assert-SamAttFileIntegrityManifestValid -RootDir $PackageRoot -FailureCode $FailureCode
    if ([int]$intCheck.VerifiedFileCount -le 0) {
        throw "${FailureCode}: file-integrity-manifest.json reported VerifiedFileCount=$($intCheck.VerifiedFileCount) (must be > 0)."
    }

    # Verify manifest explicitly tracks critical backend config & migration entrypoints
    $intRaw = [System.IO.File]::ReadAllText((Join-Path $PackageRoot "file-integrity-manifest.json"), [System.Text.Encoding]::UTF8)
    if ($intRaw.Length -gt 0 -and $intRaw[0] -eq [char]0xFEFF) { $intRaw = $intRaw.Substring(1) }
    $intParsed = $intRaw | ConvertFrom-Json
    foreach ($mustTrack in @(
        "backend/src/config/env.ts",
        "backend/src/config/release.ts",
        "backend/src/database/adapter.ts",
        "backend/src/database/cli-migrate.ts",
        "backend/src/database/cli-preflight.ts",
        "database/migrations/008_department_shift_submissions.sql"
    )) {
        if ($null -eq $intParsed.files.PSObject.Properties[$mustTrack]) {
            throw "${FailureCode}: file-integrity-manifest.json is missing required backend/migration entry '$mustTrack'."
        }
    }

    if ($RequireRuntimeModules) {
        foreach ($rtMod in @(
            "node_modules/tsx/dist/loader.mjs",
            "node_modules/dotenv/package.json",
            "node_modules/mysql2/package.json"
        )) {
            $rtFull = Join-Path $PackageRoot ($rtMod.Replace('/', '\'))
            if (-not (Test-Path -LiteralPath $rtFull -PathType Leaf)) {
                throw "${FailureCode}: Required runtime module missing from package: '$rtMod'."
            }
        }
    }

    return [PSCustomObject]@{
        Ok                  = $true
        VerifiedFileCount   = [int]$intCheck.VerifiedFileCount
        VerifiedSourceFiles = $checkedSourceCount
        VerifiedMigrations  = $requiredMigrations.Count
    }
}

function Assert-SamAttPrivateRuntimeManifestValid {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [string]$FailureCode = "PRIVATE_RUNTIME_HASH_MISMATCH"
    )
    $nodeExePath = Join-Path $RootDir "Runtime\Node\node.exe"
    $rtManPath   = Join-Path $RootDir "Runtime\Node\runtime-manifest.json"
    $rootRtPath  = Join-Path $RootDir "runtime-manifest.json"
    $winswPath   = Join-Path $RootDir "Service\WinSW\SamAttV2Standalone.exe"
    if ((-not (Test-Path -LiteralPath $nodeExePath -PathType Leaf)) -or (-not (Test-Path -LiteralPath $rtManPath -PathType Leaf)) -or (-not (Test-Path -LiteralPath $winswPath -PathType Leaf))) {
        throw "PRIVATE_RUNTIME_MISSING: Self-contained package '$RootDir' missing Runtime\Node\node.exe, Runtime\Node\runtime-manifest.json, or Service\WinSW\SamAttV2Standalone.exe."
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $nodeExePath -FailureCode $FailureCode
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $rtManPath -FailureCode $FailureCode
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $winswPath -FailureCode $FailureCode
    $rawBytes = [System.IO.File]::ReadAllBytes($rtManPath)
    if ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF) {
        throw "${FailureCode}: UTF-8 BOM forbidden in Runtime\Node\runtime-manifest.json."
    }
    $rtObj = ([System.Text.Encoding]::UTF8.GetString($rawBytes)) | ConvertFrom-Json
    $expectedNodeSha = ""
    if ($null -ne $rtObj.PSObject.Properties["nodeExeSha256"]) {
        $expectedNodeSha = ([string]$rtObj.nodeExeSha256).Trim().ToLowerInvariant()
    } elseif ($null -ne $rtObj.PSObject.Properties["nodeBinarySha256"]) {
        $expectedNodeSha = ([string]$rtObj.nodeBinarySha256).Trim().ToLowerInvariant()
    }
    if ($expectedNodeSha -notmatch '^[a-f0-9]{64}$') {
        throw "${FailureCode}: runtime-manifest.json missing valid nodeExeSha256."
    }
    $actualNodeSha = (Get-FileHash -LiteralPath $nodeExePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualNodeSha -ne $expectedNodeSha) {
        throw "${FailureCode}: Runtime\Node\node.exe SHA-256 mismatch (expected $expectedNodeSha, got $actualNodeSha)."
    }
    $actualWinswSha = (Get-FileHash -LiteralPath $winswPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $expWinTop = ""
    if ($null -ne $rtObj.PSObject.Properties["winswSha256"] -and -not [string]::IsNullOrWhiteSpace([string]$rtObj.winswSha256)) {
        $expWinTop = ([string]$rtObj.winswSha256).Trim().ToLowerInvariant()
        if ($expWinTop -notmatch '^[a-f0-9]{64}$') {
            throw "${FailureCode}: runtime-manifest.json winswSha256 is not a valid 64-hex SHA-256 digest."
        }
    }
    $expWinNested = ""
    if ($null -ne $rtObj.PSObject.Properties["winsw"] -and $null -ne $rtObj.winsw) {
        if ($null -eq $rtObj.winsw.PSObject.Properties["sha256"] -or [string]::IsNullOrWhiteSpace([string]$rtObj.winsw.sha256)) {
            throw "${FailureCode}: runtime-manifest.json winsw.sha256 is missing."
        }
        $expWinNested = ([string]$rtObj.winsw.sha256).Trim().ToLowerInvariant()
        if ($expWinNested -notmatch '^[a-f0-9]{64}$') {
            throw "${FailureCode}: runtime-manifest.json winsw.sha256 is not a valid 64-hex SHA-256 digest."
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($expWinTop) -and -not [string]::IsNullOrWhiteSpace($expWinNested) -and $expWinTop -ne $expWinNested) {
        throw "${FailureCode}: runtime-manifest.json winswSha256 '$expWinTop' disagrees with winsw.sha256 '$expWinNested'."
    }
    $expWinSha = if (-not [string]::IsNullOrWhiteSpace($expWinNested)) { $expWinNested } else { $expWinTop }
    if (-not [string]::IsNullOrWhiteSpace($expWinSha) -and $actualWinswSha -ne $expWinSha) {
        throw "${FailureCode}: Service\WinSW\SamAttV2Standalone.exe SHA-256 mismatch (expected $expWinSha, got $actualWinswSha)."
    }
    if (Test-Path -LiteralPath $rootRtPath -PathType Leaf) {
        $rootRtObj = (Get-Content -LiteralPath $rootRtPath -Raw -Encoding UTF8) | ConvertFrom-Json
        $rootNodeSha = if ($null -ne $rootRtObj.PSObject.Properties["nodeExeSha256"]) { ([string]$rootRtObj.nodeExeSha256).Trim().ToLowerInvariant() } else { "" }
        if (-not [string]::IsNullOrWhiteSpace($rootNodeSha) -and $rootNodeSha -ne $actualNodeSha) {
            throw "${FailureCode}: Root runtime-manifest.json nodeExeSha256 '$rootNodeSha' disagrees with actual '$actualNodeSha'."
        }
        $rootWinSha = ""
        if ($null -ne $rootRtObj.PSObject.Properties["winsw"] -and $null -ne $rootRtObj.winsw -and $null -ne $rootRtObj.winsw.PSObject.Properties["sha256"]) {
            $rootWinSha = ([string]$rootRtObj.winsw.sha256).Trim().ToLowerInvariant()
        } elseif ($null -ne $rootRtObj.PSObject.Properties["winswSha256"]) {
            $rootWinSha = ([string]$rootRtObj.winswSha256).Trim().ToLowerInvariant()
        }
        if (-not [string]::IsNullOrWhiteSpace($rootWinSha) -and $rootWinSha -ne $actualWinswSha) {
            throw "${FailureCode}: Root runtime-manifest.json winsw SHA-256 '$rootWinSha' disagrees with actual '$actualWinswSha'."
        }
    }
    return [PSCustomObject]@{
        Ok            = $true
        NodeVersion   = [string]$rtObj.nodeVersion
        NodeArch      = [string]$rtObj.nodeArch
        NodeExeSha256 = $actualNodeSha
        WinswSha256   = $actualWinswSha
    }
}

function Resolve-SamAttPackageDeploymentMode {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [string]$ExpectedCommitSha = "",
        [string]$FailureCode = "REQUIRED_SOURCE_FILE_MISSING"
    )
    if ([string]::IsNullOrWhiteSpace($RootDir) -or (-not (Test-Path -LiteralPath $RootDir -PathType Container))) {
        throw "${FailureCode}: Package root '$RootDir' does not exist."
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $RootDir -FailureCode $FailureCode

    $relManPath = Join-Path $RootDir "release-manifest.json"
    $relMan = $null
    if (Test-Path -LiteralPath $relManPath -PathType Leaf) {
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $relManPath -FailureCode $FailureCode
        try {
            $relText = [System.IO.File]::ReadAllText($relManPath, [System.Text.Encoding]::UTF8)
            if ($relText.Length -gt 0 -and $relText[0] -eq [char]0xFEFF) {
                $relText = $relText.Substring(1)
            }
            $relMan = $relText | ConvertFrom-Json
        } catch {
            throw "INVALID_RELEASE_MANIFEST: Malformed release-manifest.json in '$RootDir': $($_.Exception.Message)"
        }
    }

    $hasViteConfig = Test-Path -LiteralPath (Join-Path $RootDir "vite.config.ts") -PathType Leaf
    $hasRootIndex  = Test-Path -LiteralPath (Join-Path $RootDir "index.html") -PathType Leaf
    $hasSourceMarkers = ($hasViteConfig -and $hasRootIndex)

    $isPrebuiltDeclared = ($null -ne $relMan) -and ($null -ne $relMan.PSObject.Properties["prebuilt"]) -and ($relMan.prebuilt -eq $true)
    if ($isPrebuiltDeclared) {
        if ($null -eq $relMan.PSObject.Properties["autoUpdate"] -or ($relMan.autoUpdate -ne $false)) {
            throw "PREBUILT_AUTO_UPDATE_FORBIDDEN: Prebuilt release-manifest.json must explicitly declare autoUpdate=false."
        }
        $manCommit = if ($null -ne $relMan.PSObject.Properties["commitSha"]) { ([string]$relMan.commitSha).Trim().ToLowerInvariant() } else { "" }
        if ($manCommit -notmatch '^[a-f0-9]{40}$') {
            throw "COMMIT_MISMATCH: Prebuilt release-manifest.json missing valid 40-char commitSha."
        }
        if (-not [string]::IsNullOrWhiteSpace($ExpectedCommitSha) -and $manCommit -ne $ExpectedCommitSha.Trim().ToLowerInvariant()) {
            throw "COMMIT_MISMATCH: Prebuilt release-manifest commitSha '$manCommit' != expected '$ExpectedCommitSha'."
        }

        [void](Assert-SamAttDistAssetsComplete -RootDir $RootDir)

        $hasSelfContained = (
            ($null -ne $relMan.PSObject.Properties["selfContained"] -and ($relMan.selfContained -eq $true)) -or
            (Test-Path -LiteralPath (Join-Path $RootDir "Runtime\Node")) -or
            (Test-Path -LiteralPath (Join-Path $RootDir "Service\WinSW")) -or
            (Test-Path -LiteralPath (Join-Path $RootDir "dependency-manifest.json"))
        )
        [void](Assert-SamAttFileIntegrityManifestValid -RootDir $RootDir -RequireSelfContainedEntries:$hasSelfContained)
        if ($hasSelfContained) {
            [void](Assert-SamAttPrivateRuntimeManifestValid -RootDir $RootDir)
            foreach ($nmPkg in @("dotenv", "express", "mysql2", "tsx")) {
                $pkgLeaf = Join-Path $RootDir ("node_modules\" + $nmPkg + "\package.json")
                if (-not (Test-Path -LiteralPath $pkgLeaf -PathType Leaf)) {
                    throw "PREBUILT_RUNTIME_MODULES_MISSING: Required runtime package '$nmPkg' missing in self-contained node_modules."
                }
            }
        }

        $migDir = Join-Path $RootDir "database\migrations"
        if (-not (Test-Path -LiteralPath $migDir -PathType Container)) {
            throw "PREBUILT_MIGRATIONS_MISSING: Prebuilt package '$RootDir' missing database\migrations directory."
        }
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $migDir -FailureCode "PREBUILT_MIGRATIONS_MISSING"
        $migSqlFiles = @(Get-ChildItem -LiteralPath $migDir -File | Where-Object { $_.Extension -ieq ".sql" })
        if ($migSqlFiles.Count -eq 0) {
            throw "PREBUILT_MIGRATIONS_MISSING: Prebuilt package '$RootDir' contains zero .sql files in database\migrations."
        }

        $modeName = if ($hasSelfContained) { "VERIFIED_SELF_CONTAINED" } else { "VERIFIED_PREBUILT" }
        $assertMode = if ($hasSelfContained) { "SELF_CONTAINED" } else { "PREBUILT" }
        return [PSCustomObject]@{
            Mode            = $modeName
            AssertMode      = $assertMode
            IsPrebuilt      = $true
            IsSelfContained = $hasSelfContained
            CommitSha       = $manCommit
            Version         = if ($null -ne $relMan.PSObject.Properties["version"]) { [string]$relMan.version } else { "" }
        }
    }

    if (-not $hasSourceMarkers) {
        throw "${FailureCode}: Missing required source files (vite.config.ts, index.html) in '$RootDir' and release-manifest.json does not declare verified prebuilt metadata."
    }

    return [PSCustomObject]@{
        Mode            = "SOURCE_BUILD"
        AssertMode      = "SOURCE"
        IsPrebuilt      = $false
        IsSelfContained = $false
        CommitSha       = if ($null -ne $relMan -and $null -ne $relMan.PSObject.Properties["commitSha"]) { ([string]$relMan.commitSha).Trim().ToLowerInvariant() } else { "" }
        Version         = if ($null -ne $relMan -and $null -ne $relMan.PSObject.Properties["version"]) { [string]$relMan.version } else { "" }
    }
}

function Get-SamAttStagingResultDiagnostics {
    param(
        [Parameter(Mandatory = $false)][object]$StageResult = $null,
        [int]$ExitCode = -1,
        [string]$ResultJsonPath = ""
    )
    if ($null -eq $StageResult) {
        return [PSCustomObject]@{
            ExitCode                 = $ExitCode
            ResultJsonPath           = $ResultJsonPath
            IsObject                 = $false
            PropertyNames            = @()
            PackageMode              = "<null>"
            PrebuiltVerified         = "<null>"
            PrebuiltVerifiedType     = "<null>"
            SelfContained            = "<null>"
            SelfContainedType        = "<null>"
            MetadataVerificationMode = "<null>"
            ProvenanceVerified       = "<null>"
            ScannerManifestVerified  = "<null>"
            CommitSha                = "<null>"
            ArtifactSha256           = "<null>"
            FormattedSummary         = ("exitCode={0}; resultJson='{1}'; stageResult=<null>" -f $ExitCode, (Protect-SamAttLogText -Text $ResultJsonPath))
        }
    }

    $propNames = @()
    if ($null -ne $StageResult.PSObject) {
        $propNames = @($StageResult.PSObject.Properties | ForEach-Object { [string]$_.Name })
    }

    $getVal = {
        param([string]$Name)
        if ($null -ne $StageResult.PSObject -and $null -ne $StageResult.PSObject.Properties[$Name]) {
            return $StageResult.PSObject.Properties[$Name].Value
        }
        return $null
    }
    $fmtVal = {
        param([object]$Val, [string]$PropName)
        if ($null -eq $StageResult.PSObject -or $null -eq $StageResult.PSObject.Properties[$PropName]) {
            return "<missing>"
        }
        if ($null -eq $Val) {
            return "<null>"
        }
        return (Protect-SamAttLogText -Text ([string]$Val))
    }
    $fmtType = {
        param([object]$Val, [string]$PropName)
        if ($null -eq $StageResult.PSObject -or $null -eq $StageResult.PSObject.Properties[$PropName]) {
            return "<missing>"
        }
        if ($null -eq $Val) {
            return "<null>"
        }
        return $Val.GetType().FullName
    }

    $pbVal = & $getVal "prebuiltVerified"
    $scVal = & $getVal "selfContained"
    $pvVal = & $getVal "provenanceVerified"
    $smVal = & $getVal "scannerManifestVerified"
    $pmStr = & $fmtVal (& $getVal "packageMode") "packageMode"
    $pbStr = & $fmtVal $pbVal "prebuiltVerified"
    $pbTyp = & $fmtType $pbVal "prebuiltVerified"
    $scStr = & $fmtVal $scVal "selfContained"
    $scTyp = & $fmtType $scVal "selfContained"
    $mvStr = & $fmtVal (& $getVal "metadataVerificationMode") "metadataVerificationMode"
    $pvStr = & $fmtVal $pvVal "provenanceVerified"
    $smStr = & $fmtVal $smVal "scannerManifestVerified"
    $csStr = & $fmtVal (& $getVal "commitSha") "commitSha"
    $asStr = & $fmtVal (& $getVal "artifactSha256") "artifactSha256"

    $summary = ("exitCode={0}; packageMode={1}; prebuiltVerified={2}({3}); selfContained={4}({5}); metadataVerificationMode={6}; provenanceVerified={7}; scannerManifestVerified={8}; commitSha={9}; artifactSha256={10}; properties=[{11}]" -f `
        $ExitCode, $pmStr, $pbStr, $pbTyp, $scStr, $scTyp, $mvStr, $pvStr, $smStr, $csStr, $asStr, ($propNames -join ","))

    return [PSCustomObject]@{
        ExitCode                 = $ExitCode
        ResultJsonPath           = $ResultJsonPath
        IsObject                 = $true
        PropertyNames            = $propNames
        PackageMode              = $pmStr
        PrebuiltVerified         = $pbStr
        PrebuiltVerifiedType     = $pbTyp
        SelfContained            = $scStr
        SelfContainedType        = $scTyp
        MetadataVerificationMode = $mvStr
        ProvenanceVerified       = $pvStr
        ScannerManifestVerified  = $smStr
        CommitSha                = $csStr
        ArtifactSha256           = $asStr
        FormattedSummary         = $summary
    }
}

function Assert-SamAttStagingResultContract {
    param(
        [Parameter(Mandatory = $false)][object]$StageResult,
        [string]$ExpectedPackageMode = "",
        [string]$ExpectedCommitSha = "",
        [string]$ExpectedArtifactSha256 = "",
        [switch]$RequireProvenanceVerified,
        [switch]$RequireScannerManifestVerified,
        [switch]$RequireExistingDirectories,
        [string]$Context = "StagingResultConsumer",
        [string]$FailureCode = "STAGING_RESULT_CONTRACT_INVALID"
    )
    if ($null -eq $StageResult) {
        throw "${FailureCode}: [${Context}] Staging result payload is null (STAGING_CONTRACT_MISSING_FIELD)."
    }
    if (-not ($StageResult -is [PSCustomObject]) -and -not ($StageResult -is [System.Collections.IDictionary])) {
        throw "${FailureCode}: [${Context}] Staging result payload must be a structured JSON object, got '$($StageResult.GetType().FullName)' (STAGING_CONTRACT_INVALID_BOOL_TYPE)."
    }

    $requiredProps = @(
        "ok",
        "stagedReleaseDir",
        "stagedAppDir",
        "approvedRelease",
        "commitSha",
        "artifactSha256",
        "version",
        "builtAsSystem",
        "packageMode",
        "prebuiltVerified",
        "selfContained",
        "metadataVerificationMode",
        "provenanceVerified",
        "scannerManifestVerified",
        "logFilePath"
    )

    $missingProps = New-Object System.Collections.Generic.List[string]
    foreach ($reqProp in $requiredProps) {
        $hasProp = $false
        if ($StageResult -is [System.Collections.IDictionary]) {
            $hasProp = $StageResult.Contains($reqProp)
        } elseif ($null -ne $StageResult.PSObject) {
            $hasProp = ($null -ne $StageResult.PSObject.Properties[$reqProp])
        }
        if (-not $hasProp) {
            [void]$missingProps.Add($reqProp)
        }
    }
    if ($missingProps.Count -gt 0) {
        throw "${FailureCode}: [${Context}] Staging result missing mandatory field(s): $($missingProps -join ', ') (STAGING_CONTRACT_MISSING_FIELD)."
    }

    $readProp = {
        param([string]$Name)
        if ($StageResult -is [System.Collections.IDictionary]) {
            return $StageResult[$Name]
        }
        return $StageResult.PSObject.Properties[$Name].Value
    }

    $boolProps = @("ok", "builtAsSystem", "prebuiltVerified", "selfContained", "provenanceVerified", "scannerManifestVerified")
    foreach ($bp in $boolProps) {
        $bv = & $readProp $bp
        if ($null -eq $bv) {
            throw "${FailureCode}: [${Context}] Field '$bp' must be a strict JSON boolean, got <null> (STAGING_CONTRACT_INVALID_BOOL_TYPE)."
        }
        if (-not ($bv -is [bool])) {
            throw "${FailureCode}: [${Context}] Field '$bp' must be [bool], got '$($bv.GetType().FullName)' (value='$(Protect-SamAttLogText -Text ([string]$bv))') (STAGING_CONTRACT_INVALID_BOOL_TYPE)."
        }
    }

    $okVal = [bool](& $readProp "ok")
    $builtAsSystemVal = [bool](& $readProp "builtAsSystem")
    $prebuiltVal = [bool](& $readProp "prebuiltVerified")
    $selfContainedVal = [bool](& $readProp "selfContained")
    $provVal = [bool](& $readProp "provenanceVerified")
    $scanVal = [bool](& $readProp "scannerManifestVerified")

    if (-not $okVal) {
        throw "${FailureCode}: [${Context}] Field 'ok' must be true (STAGING_CONTRACT_INTEGRITY_FAILED)."
    }
    if ($builtAsSystemVal) {
        throw "${FailureCode}: [${Context}] Field 'builtAsSystem' must be false (STAGING_CONTRACT_INTEGRITY_FAILED)."
    }

    $stringProps = @("stagedReleaseDir", "stagedAppDir", "approvedRelease", "commitSha", "artifactSha256", "version", "packageMode", "metadataVerificationMode", "logFilePath")
    foreach ($sp in $stringProps) {
        $sv = & $readProp $sp
        if ($null -eq $sv -or (-not ($sv -is [string]))) {
            $actualType = if ($null -eq $sv) { "<null>" } else { $sv.GetType().FullName }
            throw "${FailureCode}: [${Context}] Field '$sp' must be a non-empty string, got '$actualType' (STAGING_CONTRACT_MISSING_FIELD)."
        }
        if ([string]::IsNullOrWhiteSpace($sv)) {
            throw "${FailureCode}: [${Context}] Field '$sp' must not be empty or whitespace (STAGING_CONTRACT_MISSING_FIELD)."
        }
    }

    $pkgModeVal = ([string](& $readProp "packageMode")).Trim()
    if ($pkgModeVal -cnotin @("SOURCE_BUILD", "VERIFIED_PREBUILT", "VERIFIED_SELF_CONTAINED")) {
        throw "${FailureCode}: [${Context}] Unknown packageMode '$(Protect-SamAttLogText -Text $pkgModeVal)' (STAGING_CONTRACT_UNKNOWN_PACKAGE_MODE)."
    }

    $metaModeVal = ([string](& $readProp "metadataVerificationMode")).Trim()
    if ($metaModeVal -cnotin @("MODERN_AUTHORITATIVE", "LEGACY_COMPATIBILITY_AUTHORIZED")) {
        throw "${FailureCode}: [${Context}] Unknown metadataVerificationMode '$(Protect-SamAttLogText -Text $metaModeVal)' (STAGING_CONTRACT_PROVENANCE_FAILED)."
    }

    switch ($pkgModeVal) {
        "SOURCE_BUILD" {
            if ($prebuiltVal -or $selfContainedVal) {
                throw "${FailureCode}: [${Context}] Contradictory classification: packageMode=SOURCE_BUILD requires prebuiltVerified=false and selfContained=false (got prebuiltVerified=$prebuiltVal, selfContained=$selfContainedVal) (STAGING_CONTRACT_CONTRADICTION)."
            }
        }
        "VERIFIED_PREBUILT" {
            if ((-not $prebuiltVal) -or $selfContainedVal) {
                throw "${FailureCode}: [${Context}] Contradictory classification: packageMode=VERIFIED_PREBUILT requires prebuiltVerified=true and selfContained=false (got prebuiltVerified=$prebuiltVal, selfContained=$selfContainedVal) (STAGING_CONTRACT_CONTRADICTION)."
            }
        }
        "VERIFIED_SELF_CONTAINED" {
            if ((-not $prebuiltVal) -or (-not $selfContainedVal)) {
                throw "${FailureCode}: [${Context}] Contradictory classification: packageMode=VERIFIED_SELF_CONTAINED requires prebuiltVerified=true and selfContained=true (got prebuiltVerified=$prebuiltVal, selfContained=$selfContainedVal) (STAGING_CONTRACT_CONTRADICTION)."
            }
        }
    }

    $commitVal = ([string](& $readProp "commitSha")).Trim().ToLowerInvariant()
    if ($commitVal -notmatch '^[a-f0-9]{40}$') {
        throw "${FailureCode}: [${Context}] Field 'commitSha' must be 40-hex SHA, got '$(Protect-SamAttLogText -Text $commitVal)' (STAGING_CONTRACT_INTEGRITY_FAILED)."
    }
    $artShaVal = ([string](& $readProp "artifactSha256")).Trim().ToLowerInvariant()
    if ($artShaVal -notmatch '^[a-f0-9]{64}$') {
        throw "${FailureCode}: [${Context}] Field 'artifactSha256' must be 64-hex SHA-256, got '$(Protect-SamAttLogText -Text $artShaVal)' (STAGING_CONTRACT_INTEGRITY_FAILED)."
    }

    if ($RequireProvenanceVerified -and (-not $provVal)) {
        throw "${FailureCode}: [${Context}] Field 'provenanceVerified' must be true (STAGING_CONTRACT_PROVENANCE_FAILED)."
    }
    if ($RequireScannerManifestVerified -and (-not $scanVal)) {
        throw "${FailureCode}: [${Context}] Field 'scannerManifestVerified' must be true (STAGING_CONTRACT_PROVENANCE_FAILED)."
    }

    if (-not [string]::IsNullOrWhiteSpace($ExpectedPackageMode) -and $pkgModeVal -cne $ExpectedPackageMode.Trim()) {
        throw "${FailureCode}: [${Context}] Expected packageMode '$($ExpectedPackageMode.Trim())', got '$pkgModeVal' (STAGING_CONTRACT_STALE_MISMATCH)."
    }
    if (-not [string]::IsNullOrWhiteSpace($ExpectedCommitSha) -and $commitVal -cne $ExpectedCommitSha.Trim().ToLowerInvariant()) {
        throw "${FailureCode}: [${Context}] Stale/mismatched commitSha '$commitVal' != expected '$($ExpectedCommitSha.Trim().ToLowerInvariant())' (STAGING_CONTRACT_STALE_MISMATCH)."
    }
    if (-not [string]::IsNullOrWhiteSpace($ExpectedArtifactSha256) -and $artShaVal -cne $ExpectedArtifactSha256.Trim().ToLowerInvariant()) {
        throw "${FailureCode}: [${Context}] Stale/mismatched artifactSha256 '$artShaVal' != expected '$($ExpectedArtifactSha256.Trim().ToLowerInvariant())' (STAGING_CONTRACT_STALE_MISMATCH)."
    }

    $stagedRelDirVal = [string](& $readProp "stagedReleaseDir")
    $stagedAppDirVal = [string](& $readProp "stagedAppDir")
    if ($RequireExistingDirectories) {
        if (-not (Test-Path -LiteralPath $stagedRelDirVal -PathType Container)) {
            throw "${FailureCode}: [${Context}] stagedReleaseDir '$stagedRelDirVal' does not exist (STAGING_CONTRACT_STALE_MISMATCH)."
        }
        if (-not (Test-Path -LiteralPath $stagedAppDirVal -PathType Container)) {
            throw "${FailureCode}: [${Context}] stagedAppDir '$stagedAppDirVal' does not exist (STAGING_CONTRACT_STALE_MISMATCH)."
        }
        $canonRel = [System.IO.Path]::GetFullPath($stagedRelDirVal).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        $canonApp = [System.IO.Path]::GetFullPath($stagedAppDirVal)
        if (-not $canonApp.StartsWith($canonRel, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "${FailureCode}: [${Context}] stagedAppDir '$canonApp' escapes stagedReleaseDir '$canonRel' (STAGING_CONTRACT_INTEGRITY_FAILED)."
        }
    }

    return [PSCustomObject]@{
        Ok                       = $true
        Context                  = $Context
        PackageMode              = $pkgModeVal
        PrebuiltVerified         = $prebuiltVal
        SelfContained            = $selfContainedVal
        MetadataVerificationMode = $metaModeVal
        ProvenanceVerified       = $provVal
        ScannerManifestVerified  = $scanVal
        CommitSha                = $commitVal
        ArtifactSha256           = $artShaVal
        ApprovedRelease          = ([string](& $readProp "approvedRelease")).Trim()
        StagedReleaseDir         = $stagedRelDirVal
        StagedAppDir             = $stagedAppDirVal
    }
}

function ConvertTo-SamAttUtcIsoString {
    param($RawTimestamp)
    if ($null -eq $RawTimestamp) { return "" }
    try {
        if ($RawTimestamp -is [datetime]) {
            return ([datetime]$RawTimestamp).ToUniversalTime().ToString("o")
        }
        if ($RawTimestamp -is [datetimeoffset]) {
            return ([datetimeoffset]$RawTimestamp).ToUniversalTime().ToString("o")
        }
        $rawStr = [string]$RawTimestamp
        if ([string]::IsNullOrWhiteSpace($rawStr)) { return "" }
        if ($rawStr -match '^\d{14}\.\d{6}[+-]\d{3}$') {
            return [System.Management.ManagementDateTimeConverter]::ToDateTime($rawStr).ToUniversalTime().ToString("o")
        }
        $dto = [datetimeoffset]::MinValue
        if ([datetimeoffset]::TryParse($rawStr, [ref]$dto)) {
            return $dto.ToUniversalTime().ToString("o")
        }
        return $rawStr.Trim()
    } catch {
        return ([string]$RawTimestamp).Trim()
    }
}

function Get-SamAttOptionalFileSha256 {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path) -or (-not (Test-Path -LiteralPath $Path -PathType Leaf))) {
        return ""
    }
    try {
        return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    } catch {
        return ""
    }
}

function Get-SamAttScmServiceTransitions {
    param(
        [Parameter(Mandatory = $true)][string]$ServiceName,
        [long]$SinceRecordId = -1,
        [datetime]$SinceUtc = ([datetime]::MinValue)
    )
    $eventsOut = New-Object System.Collections.Generic.List[object]
    $latestRecordId = [long]-1
    $available = $false
    $diagError = ""

    if (-not (Get-Command -Name "Get-WinEvent" -ErrorAction SilentlyContinue)) {
        return [PSCustomObject]@{
            Available      = $false
            ServiceName    = $ServiceName
            LatestRecordId = [long]-1
            Events         = @()
            Error          = "GET_WINEVENT_UNAVAILABLE"
        }
    }

    try {
        $latestProbe = @(Get-WinEvent -FilterHashtable @{ LogName = "System"; ProviderName = "Service Control Manager" } -MaxEvents 1 -ErrorAction SilentlyContinue)
        if ($latestProbe.Count -gt 0 -and $null -ne $latestProbe[0]) {
            $latestRecordId = [long]$latestProbe[0].RecordId
        } else {
            $latestRecordId = [long]0
        }
        $available = $true

        if ($SinceRecordId -ge 0 -or $SinceUtc -gt [datetime]::MinValue) {
            $filterHash = @{
                LogName      = "System"
                ProviderName = "Service Control Manager"
                Id           = @(7031, 7034, 7035, 7036, 7040)
            }
            if ($SinceUtc -gt [datetime]::MinValue -and $SinceRecordId -lt 0) {
                $filterHash["StartTime"] = $SinceUtc.ToLocalTime()
            }
            $rawEvents = @(Get-WinEvent -FilterHashtable $filterHash -MaxEvents 200 -ErrorAction SilentlyContinue)
            $escapedSvc = [regex]::Escape($ServiceName)
            foreach ($ev in $rawEvents) {
                if ($null -eq $ev) { continue }
                $recId = [long]$ev.RecordId
                if ($recId -gt $latestRecordId) { $latestRecordId = $recId }
                if ($SinceRecordId -ge 0 -and $recId -le $SinceRecordId) { continue }
                $msgText = [string]$ev.Message
                $matchesProp = $false
                if ($null -ne $ev.Properties) {
                    foreach ($pr in $ev.Properties) {
                        $pval = [string]$pr.Value
                        if ($pval -ieq $ServiceName -or $pval -imatch ('\b' + $escapedSvc + '\b')) {
                            $matchesProp = $true
                            break
                        }
                    }
                }
                $matchesMsg = (-not [string]::IsNullOrWhiteSpace($msgText)) -and ($msgText -imatch $escapedSvc)
                if ($matchesProp -or $matchesMsg) {
                    $evTimeIso = ""
                    if ($null -ne $ev.TimeCreated) {
                        $evTimeIso = ([datetime]$ev.TimeCreated).ToUniversalTime().ToString("o")
                    }
                    $safeMsg = Protect-SamAttLogText -Text ($msgText.Replace("`r", " ").Replace("`n", " ").Trim())
                    [void]$eventsOut.Add([PSCustomObject]@{
                        RecordId       = $recId
                        EventId        = [int]$ev.Id
                        TimeCreatedUtc = $evTimeIso
                        Message        = $safeMsg
                    })
                }
            }
        }
    } catch {
        $diagError = Protect-SamAttLogText -Text ([string]$_.Exception.Message)
    }

    return [PSCustomObject]@{
        Available      = $available
        ServiceName    = $ServiceName
        LatestRecordId = $latestRecordId
        Events         = @($eventsOut.ToArray())
        Error          = $diagError
    }
}

function Get-SamAttLiveServiceSnapshot {
    param(
        [Parameter(Mandatory = $true)][string]$ServiceName,
        [string]$ApplicationRoot = "",
        [int]$HttpsPort = 0,
        [string]$NodeExecutablePath = "",
        [string]$TempDir = "",
        [switch]$IncludeHttpsHealthProbe,
        [switch]$IncludeScmEvents
    )

    $capturedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
    $svcExists = $false
    $svcStatus = "UNAVAILABLE"
    $startMode = ""
    $startName = ""
    $serviceExePath = ""
    $winSwPid = 0
    $winSwCreatedUtc = ""
    $nodeChildPids = New-Object System.Collections.Generic.List[int]
    $nodeChildIdentities = New-Object System.Collections.Generic.List[string]
    $nodeChildPrimaryPid = 0
    $nodeChildPrimaryCreated = ""
    $nodeChildExePath = ""
    $nodeChildCmdSafe = ""

    if (Get-Command -Name "Get-Service" -ErrorAction SilentlyContinue) {
        $svcObj = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svcObj) {
            $svcExists = $true
            $svcStatus = [string]$svcObj.Status
        } else {
            $svcStatus = "NOT_INSTALLED"
        }
    }

    $wmiSvc = $null
    try {
        $escapedSvcName = $ServiceName.Replace("'", "''")
        if (Get-Command -Name "Get-CimInstance" -ErrorAction SilentlyContinue) {
            $wmiSvc = Get-CimInstance -ClassName Win32_Service -Filter ("Name='" + $escapedSvcName + "'") -ErrorAction SilentlyContinue
        } elseif (Get-Command -Name "Get-WmiObject" -ErrorAction SilentlyContinue) {
            $wmiSvc = Get-WmiObject -Class Win32_Service -Filter ("Name='" + $escapedSvcName + "'") -ErrorAction SilentlyContinue
        }
    } catch {
        $wmiSvc = $null
    }

    if ($null -ne $wmiSvc) {
        $svcExists = $true
        $startMode = [string]$wmiSvc.StartMode
        $startName = [string]$wmiSvc.StartName
        $serviceExePath = ([string]$wmiSvc.PathName).Trim()
        $winSwPid = [int]$wmiSvc.ProcessId
        if ($svcStatus -in @("UNAVAILABLE", "NOT_INSTALLED") -and -not [string]::IsNullOrWhiteSpace([string]$wmiSvc.State)) {
            $svcStatus = [string]$wmiSvc.State
        }
    }

    if ($winSwPid -gt 0) {
        try {
            $allProcs = $null
            if (Get-Command -Name "Get-CimInstance" -ErrorAction SilentlyContinue) {
                $allProcs = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)
            } elseif (Get-Command -Name "Get-WmiObject" -ErrorAction SilentlyContinue) {
                $allProcs = @(Get-WmiObject -Class Win32_Process -ErrorAction SilentlyContinue)
            }
            if ($null -ne $allProcs) {
                $winSwProc = $allProcs | Where-Object { [int]$_.ProcessId -eq $winSwPid } | Select-Object -First 1
                if ($null -ne $winSwProc) {
                    $winSwCreatedUtc = ConvertTo-SamAttUtcIsoString -RawTimestamp $winSwProc.CreationDate
                }
                $childCandidates = @($allProcs | Where-Object {
                    ([int]$_.ParentProcessId -eq $winSwPid) -and (([string]$_.Name -ieq "node.exe") -or ([string]$_.Name -ieq "node"))
                } | Sort-Object ProcessId)
                foreach ($cp in $childCandidates) {
                    $cpId = [int]$cp.ProcessId
                    $cpCreated = ConvertTo-SamAttUtcIsoString -RawTimestamp $cp.CreationDate
                    $cpExe = ([string]$cp.ExecutablePath).Trim()
                    [void]$nodeChildPids.Add($cpId)
                    [void]$nodeChildIdentities.Add(("{0}@{1}" -f $cpId, $cpCreated))
                    if ($nodeChildPrimaryPid -eq 0) {
                        $nodeChildPrimaryPid = $cpId
                        $nodeChildPrimaryCreated = $cpCreated
                        $nodeChildExePath = $cpExe
                        $nodeChildCmdSafe = Protect-SamAttLogText -Text ([string]$cp.CommandLine)
                    }
                }
            }
        } catch {
            # leave empty if WMI/CIM process query unavailable
        }
    }

    $winswConfigPath = ""
    $activeManifestPath = ""
    $envFilePath = ""
    $tlsCertPath = ""
    $tlsKeyPath = ""
    if (-not [string]::IsNullOrWhiteSpace($ApplicationRoot)) {
        foreach ($xmlCand in @(
            (Join-Path $ApplicationRoot ("Service\WinSW\" + $ServiceName + ".xml")),
            (Join-Path $ApplicationRoot ("Service\" + $ServiceName + ".xml")),
            (Join-Path $ApplicationRoot ("Service\Config\" + $ServiceName + ".xml"))
        )) {
            if (Test-Path -LiteralPath $xmlCand -PathType Leaf) {
                $winswConfigPath = $xmlCand
                break
            }
        }
        $activeManifestPath = Join-Path $ApplicationRoot "App\release-manifest.json"
        $envFilePath = Join-Path $ApplicationRoot "Config\.env"
        $tlsCertPath = Join-Path $ApplicationRoot "Certs\server.crt"
        $tlsKeyPath = Join-Path $ApplicationRoot "Certs\server.key"
    }

    $winswConfigSha = Get-SamAttOptionalFileSha256 -Path $winswConfigPath
    $activeManifestSha = Get-SamAttOptionalFileSha256 -Path $activeManifestPath
    $envFileSha = Get-SamAttOptionalFileSha256 -Path $envFilePath
    $tlsCertSha = Get-SamAttOptionalFileSha256 -Path $tlsCertPath
    $tlsKeySha = Get-SamAttOptionalFileSha256 -Path $tlsKeyPath

    $fpInput = ($serviceExePath + "|" + $startMode + "|" + $startName + "|" + $winswConfigSha + "|" + $envFileSha + "|" + $tlsCertSha + "|" + $tlsKeySha)
    $fpBytes = [System.Text.Encoding]::UTF8.GetBytes($fpInput)
    $sha256Obj = [System.Security.Cryptography.SHA256]::Create()
    try {
        $fpHashBytes = $sha256Obj.ComputeHash($fpBytes)
    } finally {
        $sha256Obj.Dispose()
    }
    $configFingerprint = ([System.BitConverter]::ToString($fpHashBytes)).Replace("-", "").ToLowerInvariant()

    $httpsListenerActive = $false
    if ($HttpsPort -gt 0) {
        try {
            $ipProps = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
            foreach ($ep in $ipProps.GetActiveTcpListeners()) {
                if ($ep.Port -eq $HttpsPort) {
                    $httpsListenerActive = $true
                    break
                }
            }
        } catch {
            $httpsListenerActive = $false
        }
    }

    $healthProbed = $false
    $httpsHealthReady = $false
    $httpsHealthStatus = 0
    $httpsHealthErr = ""
    if ($IncludeHttpsHealthProbe -and $HttpsPort -gt 0 -and (-not [string]::IsNullOrWhiteSpace($tlsCertPath)) -and (Test-Path -LiteralPath $tlsCertPath -PathType Leaf)) {
        $probeNode = $NodeExecutablePath
        if ([string]::IsNullOrWhiteSpace($probeNode) -and (-not [string]::IsNullOrWhiteSpace($ApplicationRoot))) {
            $candPrivNode = Join-Path $ApplicationRoot "Runtime\Node\node.exe"
            if (Test-Path -LiteralPath $candPrivNode -PathType Leaf) {
                $probeNode = $candPrivNode
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($probeNode) -and (Test-Path -LiteralPath $probeNode -PathType Leaf) -and ($null -ne (Get-Command -Name "Test-SamAttHttpsHealthViaPrivateNode" -CommandType Function -ErrorAction SilentlyContinue))) {
            $healthProbed = $true
            $hp = Test-SamAttHttpsHealthViaPrivateNode -NodeExecutablePath $probeNode -TlsCertPath $tlsCertPath -HttpsPort $HttpsPort -TempDir $TempDir
            $httpsHealthReady = ($hp.Ready -eq $true -and $hp.StatusCode -eq 200 -and $hp.StatusField -eq "OK")
            $httpsHealthStatus = [int]$hp.StatusCode
            $httpsHealthErr = [string]$hp.Error
        }
    }

    $scmAvailable = $false
    $latestScmRecordId = [long]-1
    if ($IncludeScmEvents) {
        $scmInfo = Get-SamAttScmServiceTransitions -ServiceName $ServiceName
        $scmAvailable = [bool]$scmInfo.Available
        $latestScmRecordId = [long]$scmInfo.LatestRecordId
    }

    $shortManSha = if ($activeManifestSha.Length -ge 12) { $activeManifestSha.Substring(0, 12) } else { "<none>" }
    $shortCfgFp = $configFingerprint.Substring(0, 12)
    $formattedSummary = ("Service={0} Exists={1} Status={2} WinSWPid={3} WinSWCreated={4} NodePid={5} NodeCreated={6} HttpsPort={7} Listener={8} Health={9}({10}) ManifestSha={11} CfgFp={12} ScmRecId={13}" -f `
        $ServiceName, $svcExists, $svcStatus, $winSwPid, $(if ($winSwCreatedUtc) { $winSwCreatedUtc } else { "<none>" }), `
        $nodeChildPrimaryPid, $(if ($nodeChildPrimaryCreated) { $nodeChildPrimaryCreated } else { "<none>" }), `
        $HttpsPort, $httpsListenerActive, $httpsHealthReady, $httpsHealthStatus, $shortManSha, $shortCfgFp, $latestScmRecordId)

    return [PSCustomObject]@{
        CapturedAtUtc              = $capturedAtUtc
        ServiceName                = $ServiceName
        Exists                     = $svcExists
        ServiceStatus              = $svcStatus
        StartMode                  = $startMode
        StartName                  = $startName
        ServiceExecutablePath      = $serviceExePath
        WinSWProcessId             = $winSwPid
        WinSWProcessCreationUtc    = $winSwCreatedUtc
        NodeChildProcessIds        = @($nodeChildPids.ToArray())
        NodeChildIdentities        = ($nodeChildIdentities.ToArray() -join ";")
        NodeChildProcessId         = $nodeChildPrimaryPid
        NodeChildCreationUtc       = $nodeChildPrimaryCreated
        NodeChildExecutablePath    = $nodeChildExePath
        NodeChildCommandLine       = $nodeChildCmdSafe
        WinSWConfigPath            = $winswConfigPath
        WinSWConfigSha256          = $winswConfigSha
        ActiveAppManifestPath      = $activeManifestPath
        ActiveAppManifestSha256    = $activeManifestSha
        EnvFilePath                = $envFilePath
        EnvFileSha256              = $envFileSha
        TlsCertPath                = $tlsCertPath
        TlsCertSha256              = $tlsCertSha
        TlsKeyPath                 = $tlsKeyPath
        TlsKeySha256               = $tlsKeySha
        ConfigFingerprint          = $configFingerprint
        HttpsPort                  = $HttpsPort
        HttpsListenerActive        = $httpsListenerActive
        HttpsHealthProbed          = $healthProbed
        HttpsHealthReady           = $httpsHealthReady
        HttpsHealthStatusCode      = $httpsHealthStatus
        HttpsHealthError           = $httpsHealthErr
        ScmEventsAvailable         = $scmAvailable
        LatestScmRecordId          = $latestScmRecordId
        FormattedSummary           = $formattedSummary
    }
}

function Wait-SamAttLiveServiceReady {
    param(
        [Parameter(Mandatory = $true)][string]$ServiceName,
        [Parameter(Mandatory = $true)][string]$ApplicationRoot,
        [int]$HttpsPort = 0,
        [string]$ExpectedExecutablePath = "",
        [string]$NodeExecutablePath = "",
        [string]$TempDir = "",
        [int]$TimeoutSeconds = 60,
        [switch]$RequirePrivateNode,
        [switch]$RequireHttpsHealth,
        [string]$FailureCode = "LIVE_SERVICE_PRECONDITION_FAILED"
    )

    $boundedTimeout = [Math]::Max(5, [Math]::Min(300, $TimeoutSeconds))
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $lastSnap = $null
    $lastReason = "Not polled yet"

    $expectedPrivNode = ""
    if ($RequirePrivateNode -and (-not [string]::IsNullOrWhiteSpace($ApplicationRoot))) {
        $expectedPrivNode = [System.IO.Path]::GetFullPath((Join-Path $ApplicationRoot "Runtime\Node\node.exe"))
    }
    $expectedExeNorm = ""
    if (-not [string]::IsNullOrWhiteSpace($ExpectedExecutablePath)) {
        $expectedExeNorm = [System.IO.Path]::GetFullPath($ExpectedExecutablePath.Trim().Trim('"'))
    }

    while ($true) {
        $lastSnap = Get-SamAttLiveServiceSnapshot `
            -ServiceName $ServiceName `
            -ApplicationRoot $ApplicationRoot `
            -HttpsPort $HttpsPort `
            -NodeExecutablePath $NodeExecutablePath `
            -TempDir $TempDir `
            -IncludeHttpsHealthProbe:$RequireHttpsHealth `
            -IncludeScmEvents

        $readyNow = $true
        $lastReason = ""

        if (-not $lastSnap.Exists) {
            $readyNow = $false
            $lastReason = "Service '$ServiceName' is not installed"
        } elseif ($lastSnap.ServiceStatus -cne "Running") {
            $readyNow = $false
            $lastReason = "Service status is '$($lastSnap.ServiceStatus)' instead of Running"
        } elseif ($lastSnap.WinSWProcessId -le 0) {
            $readyNow = $false
            $lastReason = "WinSW ProcessId is $($lastSnap.WinSWProcessId)"
        } elseif ($lastSnap.NodeChildProcessId -le 0) {
            $readyNow = $false
            $lastReason = "Child Node.js process is not running under WinSW PID $($lastSnap.WinSWProcessId)"
        } elseif (-not [string]::IsNullOrWhiteSpace($expectedExeNorm)) {
            $actualExeRaw = ([string]$lastSnap.ServiceExecutablePath).Trim()
            $actualExeCandidate = $actualExeRaw.Trim('"')
            if ($actualExeRaw -match '^"([^"]+)"') { $actualExeCandidate = $Matches[1] }
            try { $actualExeCandidate = [System.IO.Path]::GetFullPath($actualExeCandidate) } catch {}
            if ($actualExeCandidate -ine $expectedExeNorm) {
                $readyNow = $false
                $lastReason = "Service executable '$actualExeCandidate' != expected '$expectedExeNorm'"
            }
        }

        if ($readyNow -and $RequirePrivateNode -and (-not [string]::IsNullOrWhiteSpace($expectedPrivNode))) {
            $childExeNorm = [string]$lastSnap.NodeChildExecutablePath
            try {
                if (-not [string]::IsNullOrWhiteSpace($childExeNorm)) {
                    $childExeNorm = [System.IO.Path]::GetFullPath($childExeNorm)
                }
            } catch {}
            if ($childExeNorm -ine $expectedPrivNode) {
                $readyNow = $false
                $lastReason = "Child Node executable '$childExeNorm' != private runtime '$expectedPrivNode'"
            }
        }

        if ($readyNow -and $HttpsPort -gt 0 -and (-not $lastSnap.HttpsListenerActive)) {
            $readyNow = $false
            $lastReason = "HTTPS listener on port $HttpsPort is not active yet"
        }

        if ($readyNow -and $RequireHttpsHealth) {
            if (-not ($lastSnap.HttpsHealthReady -and $lastSnap.HttpsHealthStatusCode -eq 200)) {
                $readyNow = $false
                $lastReason = "HTTPS health endpoint did not return 200 OK (Code=$($lastSnap.HttpsHealthStatusCode), Err=$($lastSnap.HttpsHealthError))"
            }
        }

        if ($readyNow) {
            return $lastSnap
        }

        if ($sw.Elapsed.TotalSeconds -ge $boundedTimeout) {
            throw "${FailureCode}: Timed out after ${boundedTimeout}s waiting for service '$ServiceName' readiness: $lastReason ($($lastSnap.FormattedSummary))."
        }
        Start-Sleep -Milliseconds 300
    }
}

function Assert-SamAttLiveServiceUnchanged {
    param(
        [Parameter(Mandatory = $true)]$BeforeSnapshot,
        [Parameter(Mandatory = $true)]$AfterSnapshot,
        [string]$ExpectedStatus = "",
        [switch]$CheckScmTransitions,
        [switch]$RequireHealthyIfRunning,
        [string]$Context = "ServiceIsolationCheck",
        [string]$FailureCode = "SERVICE_ISOLATION_VIOLATION"
    )

    if ($null -eq $BeforeSnapshot -or $null -eq $AfterSnapshot) {
        throw "${FailureCode}: [${Context}] BeforeSnapshot and AfterSnapshot must not be null."
    }
    if ($BeforeSnapshot.ServiceName -cne $AfterSnapshot.ServiceName) {
        throw "${FailureCode}: [${Context}] ServiceName mismatch '$($BeforeSnapshot.ServiceName)' vs '$($AfterSnapshot.ServiceName)'."
    }
    $svc = $AfterSnapshot.ServiceName
    $violations = New-Object System.Collections.Generic.List[string]

    if (-not [string]::IsNullOrWhiteSpace($ExpectedStatus)) {
        if ($BeforeSnapshot.ServiceStatus -cne $ExpectedStatus) {
            [void]$violations.Add("BeforeStatus='$($BeforeSnapshot.ServiceStatus)' != ExpectedStatus='$ExpectedStatus'")
        }
        if ($AfterSnapshot.ServiceStatus -cne $ExpectedStatus) {
            [void]$violations.Add("AfterStatus='$($AfterSnapshot.ServiceStatus)' != ExpectedStatus='$ExpectedStatus'")
        }
    }
    if ([bool]$BeforeSnapshot.Exists -ne [bool]$AfterSnapshot.Exists) {
        [void]$violations.Add("ServiceExists changed ($($BeforeSnapshot.Exists) -> $($AfterSnapshot.Exists))")
    }
    if ([string]$BeforeSnapshot.ServiceStatus -cne [string]$AfterSnapshot.ServiceStatus) {
        [void]$violations.Add("ServiceStatus changed ($($BeforeSnapshot.ServiceStatus) -> $($AfterSnapshot.ServiceStatus))")
    }
    if ([string]$BeforeSnapshot.StartMode -cne [string]$AfterSnapshot.StartMode) {
        [void]$violations.Add("StartMode changed ($($BeforeSnapshot.StartMode) -> $($AfterSnapshot.StartMode))")
    }
    if ([string]$BeforeSnapshot.ServiceExecutablePath -cne [string]$AfterSnapshot.ServiceExecutablePath) {
        [void]$violations.Add("ServiceExecutablePath changed ($($BeforeSnapshot.ServiceExecutablePath) -> $($AfterSnapshot.ServiceExecutablePath))")
    }
    if ([int]$BeforeSnapshot.WinSWProcessId -ne [int]$AfterSnapshot.WinSWProcessId) {
        [void]$violations.Add("WinSWProcessId changed ($($BeforeSnapshot.WinSWProcessId) -> $($AfterSnapshot.WinSWProcessId))")
    }
    if ([string]$BeforeSnapshot.WinSWProcessCreationUtc -cne [string]$AfterSnapshot.WinSWProcessCreationUtc) {
        [void]$violations.Add("WinSWProcessCreationUtc changed ($($BeforeSnapshot.WinSWProcessCreationUtc) -> $($AfterSnapshot.WinSWProcessCreationUtc))")
    }
    if ([int]$BeforeSnapshot.NodeChildProcessId -ne [int]$AfterSnapshot.NodeChildProcessId) {
        [void]$violations.Add("NodeChildProcessId changed ($($BeforeSnapshot.NodeChildProcessId) -> $($AfterSnapshot.NodeChildProcessId))")
    }
    if ([string]$BeforeSnapshot.NodeChildIdentities -cne [string]$AfterSnapshot.NodeChildIdentities) {
        [void]$violations.Add("NodeChildIdentities changed ($($BeforeSnapshot.NodeChildIdentities) -> $($AfterSnapshot.NodeChildIdentities))")
    }
    if ([string]$BeforeSnapshot.ConfigFingerprint -cne [string]$AfterSnapshot.ConfigFingerprint) {
        [void]$violations.Add("ConfigFingerprint changed ($($BeforeSnapshot.ConfigFingerprint) -> $($AfterSnapshot.ConfigFingerprint))")
    }
    if ([string]$BeforeSnapshot.ActiveAppManifestSha256 -cne [string]$AfterSnapshot.ActiveAppManifestSha256) {
        [void]$violations.Add("ActiveAppManifestSha256 changed ($($BeforeSnapshot.ActiveAppManifestSha256) -> $($AfterSnapshot.ActiveAppManifestSha256))")
    }
    if ([string]$BeforeSnapshot.EnvFileSha256 -cne [string]$AfterSnapshot.EnvFileSha256) {
        [void]$violations.Add("EnvFileSha256 changed")
    }
    if ([string]$BeforeSnapshot.TlsCertSha256 -cne [string]$AfterSnapshot.TlsCertSha256) {
        [void]$violations.Add("TlsCertSha256 changed")
    }
    if ([string]$BeforeSnapshot.TlsKeySha256 -cne [string]$AfterSnapshot.TlsKeySha256) {
        [void]$violations.Add("TlsKeySha256 changed")
    }

    if ($CheckScmTransitions -and ([long]$BeforeSnapshot.LatestScmRecordId -ge 0)) {
        $scmDelta = Get-SamAttScmServiceTransitions -ServiceName $svc -SinceRecordId ([long]$BeforeSnapshot.LatestScmRecordId)
        if ($scmDelta.Available -and @($scmDelta.Events).Count -gt 0) {
            $evDesc = (@($scmDelta.Events | ForEach-Object { "EventId=$($_.EventId)@RecordId=$($_.RecordId)" })) -join ", "
            [void]$violations.Add("SERVICE_SCM_TRANSITION_DETECTED: $evDesc")
        }
    }

    if ($RequireHealthyIfRunning -and ([string]$AfterSnapshot.ServiceStatus -eq "Running")) {
        if ([int]$AfterSnapshot.WinSWProcessId -le 0) {
            [void]$violations.Add("Running service '$svc' has invalid WinSWProcessId=$($AfterSnapshot.WinSWProcessId)")
        }
        if ([int]$AfterSnapshot.NodeChildProcessId -le 0) {
            [void]$violations.Add("Running service '$svc' has no active child Node process")
        }
        if ([int]$AfterSnapshot.HttpsPort -gt 0 -and (-not [bool]$AfterSnapshot.HttpsListenerActive)) {
            [void]$violations.Add("Running service '$svc' lost HTTPS listener on port $($AfterSnapshot.HttpsPort)")
        }
        if ($AfterSnapshot.HttpsHealthProbed -and (-not ($AfterSnapshot.HttpsHealthReady -and [int]$AfterSnapshot.HttpsHealthStatusCode -eq 200))) {
            [void]$violations.Add("Running service '$svc' failed HTTPS /api/Sam_Att/health probe (HTTP=$($AfterSnapshot.HttpsHealthStatusCode), Err=$($AfterSnapshot.HttpsHealthError))")
        }
    }

    if ($violations.Count -gt 0) {
        throw "${FailureCode}: [${Context}] Service isolation contract violated for '$svc': $($violations -join '; '). Before=[$($BeforeSnapshot.FormattedSummary)] After=[$($AfterSnapshot.FormattedSummary)]"
    }

    return [PSCustomObject]@{
        Ok                 = $true
        Context            = $Context
        ServiceName        = $svc
        ServiceStatus      = $AfterSnapshot.ServiceStatus
        WinSWProcessId     = $AfterSnapshot.WinSWProcessId
        NodeChildProcessId = $AfterSnapshot.NodeChildProcessId
        ConfigFingerprint  = $AfterSnapshot.ConfigFingerprint
    }
}

function Test-SamAttPrebuiltBootSmoke {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$AppRootDir,
        [string]$LogFilePath = "",
        [string]$FailureCode = "PREBUILT_BOOT_SMOKE_FAILED"
    )
    $loaderPath = Join-Path $AppRootDir "node_modules\tsx\dist\loader.mjs"
    if (-not (Test-Path -LiteralPath $loaderPath -PathType Leaf)) {
        throw "${FailureCode}: Missing tsx loader at '$loaderPath'."
    }
    $loaderUri = ConvertTo-SamAttNodeFileUri -Path $loaderPath
    $appTsPath = Join-Path $AppRootDir "backend\src\app.ts"
    if (-not (Test-Path -LiteralPath $appTsPath -PathType Leaf)) {
        throw "${FailureCode}: Missing backend\src\app.ts at '$appTsPath'."
    }
    $appTsUri = ConvertTo-SamAttNodeFileUri -Path $appTsPath
    $smokeCode = "import { createExpressApp } from '" + $appTsUri + "'; const app = createExpressApp({ serveStaticBuild: true }); if (typeof app !== 'function') { process.exit(2); } process.stdout.write('PREBUILT_BOOT_SMOKE_OK');"
    $snap = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "SAM_ATT_TEST_ISOLATION", "SAM_ATT_DB_ENGINE", "JWT_SECRET", "SAM_ATT_ENV_PATH")
    try {
        [System.Environment]::SetEnvironmentVariable("NODE_ENV", "test", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "true", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", "sqlite_sandbox", "Process")
        [System.Environment]::SetEnvironmentVariable("JWT_SECRET", "smoke_probe_ephemeral_secret_value_32b_ok", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $null, "Process")
        $res = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments @("--import", $loaderUri, "--input-type=module", "-e", $smokeCode) -WorkingDirectory $AppRootDir -LogFilePath $LogFilePath -FailureCode $FailureCode
        if (($res.StdOut -as [string]) -notmatch 'PREBUILT_BOOT_SMOKE_OK') {
            throw "${FailureCode}: Offline boot smoke check did not emit PREBUILT_BOOT_SMOKE_OK."
        }
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $snap
    }
}

function Assert-SamAttScannerTimeCliIntegrity {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [string]$FailureCode = "SCANNER_TIME_ARTIFACT_TAMPERED",
        [ValidateSet("AUTO", "SCANNER_TIME_CAPABLE", "LEGACY_PRE_SCANNER_TIME", "UNKNOWN_OR_UNTRUSTED")]
        [string]$ReleaseCapability = "AUTO",
        [string]$ExpectedCommitSha = "",
        [switch]$RequireAuthoritativeRole
    )
    if ($ReleaseCapability -eq "UNKNOWN_OR_UNTRUSTED") {
        throw "ROLLBACK_RELEASE_CAPABILITY_UNTRUSTED: Release capability classification is UNKNOWN_OR_UNTRUSTED for '$RootDir'."
    }
    $scannerReaderDir = Join-Path $RootDir "ScannerReader"
    if (-not (Test-Path -LiteralPath $scannerReaderDir -PathType Container)) {
        if ($ReleaseCapability -eq "SCANNER_TIME_CAPABLE") {
            throw "${FailureCode}: Missing ScannerReader directory in SCANNER_TIME_CAPABLE release '$RootDir'."
        }
        return
    }
    if ($ReleaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
        # For verified pre-HF24 legacy releases (e.g. HOTFIX #20..#23), verify preserved ScannerSyncCli.exe and FK623Attend.dll
        $syncCliPath = Join-Path $scannerReaderDir "ScannerSyncCli.exe"
        if (-not (Test-Path -LiteralPath $syncCliPath -PathType Leaf)) {
            throw "${FailureCode}: Missing ScannerSyncCli.exe in legacy snapshot '$scannerReaderDir'."
        }
        $syncHash = (Get-FileHash -LiteralPath $syncCliPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($syncHash -ne "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2") {
            throw "${FailureCode}: ScannerSyncCli.exe SHA-256 mismatch in legacy snapshot '$scannerReaderDir' (got $syncHash)."
        }
        $fk623Path = Join-Path $scannerReaderDir "FK623Attend.dll"
        if (-not (Test-Path -LiteralPath $fk623Path -PathType Leaf)) {
            throw "${FailureCode}: Missing FK623Attend.dll in legacy snapshot '$scannerReaderDir'."
        }
        return
    }
    $manifestPath = Join-Path $scannerReaderDir "ScannerTimeCli.manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "${FailureCode}: Missing ScannerTimeCli.manifest.json in '$scannerReaderDir'."
    }
    $manifestRawBytes = [System.IO.File]::ReadAllBytes($manifestPath)
    if ($manifestRawBytes.Length -ge 3 -and $manifestRawBytes[0] -eq 0xEF -and $manifestRawBytes[1] -eq 0xBB -and $manifestRawBytes[2] -eq 0xBF) {
        throw "${FailureCode}: UTF-8 BOM forbidden in 'ScannerTimeCli.manifest.json'."
    }
    if ($manifestRawBytes -contains 13) {
        throw "${FailureCode}: CR (0x0D) byte detected in 'ScannerTimeCli.manifest.json'; canonical LF required."
    }
    $manifestRaw = [System.Text.Encoding]::UTF8.GetString($manifestRawBytes)
    $manifest = $manifestRaw | ConvertFrom-Json
    if ($null -eq $manifest -or $null -eq $manifest.runtimeArtifacts) {
        throw "${FailureCode}: Invalid or corrupt ScannerTimeCli.manifest.json in '$scannerReaderDir'."
    }

    if ($RequireAuthoritativeRole) {
        $topRole = if ($null -ne $manifest.PSObject.Properties["artifactRole"]) { [string]$manifest.artifactRole } else { "" }
        $provRole = if ($null -ne $manifest.buildProvenance -and $null -ne $manifest.buildProvenance.PSObject.Properties["artifactRole"]) { [string]$manifest.buildProvenance.artifactRole } else { $topRole }
        if ($topRole.Trim() -ne "CI_AUTHORITATIVE_RELEASE_ARTIFACT" -or $provRole.Trim() -ne "CI_AUTHORITATIVE_RELEASE_ARTIFACT") {
            throw "${FailureCode}: ScannerTimeCli.manifest.json artifactRole must be 'CI_AUTHORITATIVE_RELEASE_ARTIFACT' (got top='$topRole', provenance='$provRole')."
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($ExpectedCommitSha)) {
        $normExpectedCommit = $ExpectedCommitSha.Trim().ToLowerInvariant()
        if ($normExpectedCommit -notmatch '^[a-f0-9]{40}$') {
            throw "${FailureCode}: ExpectedCommitSha '$ExpectedCommitSha' is not a valid 40-hex commit SHA."
        }
        $manifestCommit = ""
        if ($null -ne $manifest.buildProvenance -and $null -ne $manifest.buildProvenance.PSObject.Properties["sourceCommitSha"]) {
            $manifestCommit = ([string]$manifest.buildProvenance.sourceCommitSha).Trim().ToLowerInvariant()
        } elseif ($null -ne $manifest.PSObject.Properties["sourceCommitSha"]) {
            $manifestCommit = ([string]$manifest.sourceCommitSha).Trim().ToLowerInvariant()
        } elseif ($null -ne $manifest.PSObject.Properties["commitSha"]) {
            $manifestCommit = ([string]$manifest.commitSha).Trim().ToLowerInvariant()
        }
        if ([string]::IsNullOrWhiteSpace($manifestCommit) -or $manifestCommit -ne $normExpectedCommit) {
            throw "${FailureCode}: ScannerTimeCli.manifest.json commit provenance '$manifestCommit' does not match expected commit '$normExpectedCommit'."
        }
    }

    $allEntries = New-Object System.Collections.Generic.List[object]
    $runtimeNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)

    if ($manifest.runtimeArtifacts -is [System.Array]) {
        foreach ($item in $manifest.runtimeArtifacts) {
            if ($null -ne $item -and -not [string]::IsNullOrWhiteSpace([string]$item.fileName)) {
                [void]$runtimeNames.Add([string]$item.fileName)
                [void]$allEntries.Add([PSCustomObject]@{
                    fileName  = [string]$item.fileName
                    sha256    = [string]$item.sha256
                    sizeBytes = [int64]$item.sizeBytes
                })
            }
        }
    } else {
        foreach ($prop in $manifest.runtimeArtifacts.PSObject.Properties) {
            $fName = [string]$prop.Name
            $val   = $prop.Value
            [void]$runtimeNames.Add($fName)
            [void]$allEntries.Add([PSCustomObject]@{
                fileName  = $fName
                sha256    = [string]$val.sha256
                sizeBytes = [int64]$val.sizeBytes
            })
        }
    }

    foreach ($reqName in @(
        "ScannerTimeCli.exe",
        "ScannerTimeCli.dll",
        "ScannerTimeCli.deps.json",
        "ScannerTimeCli.runtimeconfig.json"
    )) {
        if (-not $runtimeNames.Contains($reqName)) {
            throw "${FailureCode}: Missing required manifest entry '$reqName' in '$manifestPath'."
        }
    }

    if ($null -ne $manifest.nativeSdkDependencies) {
        if ($manifest.nativeSdkDependencies -is [System.Array]) {
            foreach ($item in $manifest.nativeSdkDependencies) {
                if ($null -ne $item -and -not [string]::IsNullOrWhiteSpace([string]$item.fileName)) {
                    [void]$allEntries.Add([PSCustomObject]@{
                        fileName  = [string]$item.fileName
                        sha256    = [string]$item.sha256
                        sizeBytes = [int64]$item.sizeBytes
                    })
                }
            }
        } else {
            foreach ($prop in $manifest.nativeSdkDependencies.PSObject.Properties) {
                $val = $prop.Value
                [void]$allEntries.Add([PSCustomObject]@{
                    fileName  = [string]$prop.Name
                    sha256    = [string]$val.sha256
                    sizeBytes = [int64]$val.sizeBytes
                })
            }
        }
    }

    foreach ($entry in $allEntries) {
        $fileName = [string]$entry.fileName
        if ([string]::IsNullOrWhiteSpace($fileName) -or $fileName.Contains("..") -or $fileName.Contains("/") -or $fileName.Contains("\")) {
            throw "${FailureCode}: Invalid manifest fileName '$fileName' in '$manifestPath'."
        }
        $artifactPath = Join-Path $scannerReaderDir $fileName
        if (-not (Test-Path -LiteralPath $artifactPath -PathType Leaf)) {
            throw "${FailureCode}: Missing scanner artifact '$fileName' at '$artifactPath'."
        }
        $item = Get-Item -LiteralPath $artifactPath -Force
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "${FailureCode}: Reparse point forbidden on scanner artifact '$artifactPath'."
        }
        if ($item.Length -ne [int64]$entry.sizeBytes) {
            throw "${FailureCode}: Size mismatch for '$fileName' in '$scannerReaderDir' (expected $($entry.sizeBytes), got $($item.Length))."
        }
        $actualHash = (Get-FileHash -LiteralPath $artifactPath -Algorithm SHA256).Hash.ToLowerInvariant()
        $expectedHash = ([string]$entry.sha256).ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {
            throw "${FailureCode}: SHA-256 mismatch for '$fileName' in '$scannerReaderDir' (expected $expectedHash, got $actualHash)."
        }
        if ($fileName.EndsWith(".deps.json") -or $fileName.EndsWith(".runtimeconfig.json")) {
            $rawBytes = [System.IO.File]::ReadAllBytes($artifactPath)
            if ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF) {
                throw "${FailureCode}: UTF-8 BOM forbidden in '$fileName'."
            }
            if ($rawBytes -contains 13) {
                throw "${FailureCode}: CR (0x0D) byte detected in '$fileName'; canonical LF required."
            }
        }
    }
}

function Assert-SamAttRequiredFilesComplete {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [switch]$RequireDist,
        [string]$FailureCode = "REQUIRED_SOURCE_FILE_MISSING",
        [ValidateSet("AUTO", "SCANNER_TIME_CAPABLE", "LEGACY_PRE_SCANNER_TIME", "UNKNOWN_OR_UNTRUSTED")]
        [string]$ReleaseCapability = "AUTO",
        [ValidateSet("AUTO", "SOURCE", "PREBUILT", "SELF_CONTAINED")]
        [string]$PackageMode = "AUTO"
    )
    if ($ReleaseCapability -eq "UNKNOWN_OR_UNTRUSTED") {
        throw "ROLLBACK_RELEASE_CAPABILITY_UNTRUSTED: Cannot verify files for UNKNOWN_OR_UNTRUSTED release in '$RootDir'."
    }
    if (-not (Test-Path -LiteralPath $RootDir)) {
        throw "${FailureCode}: Target root '$RootDir' does not exist."
    }

    $effectivePackageMode = $PackageMode
    if ($effectivePackageMode -eq "AUTO") {
        $relManCandidate = Join-Path $RootDir "release-manifest.json"
        if (Test-Path -LiteralPath $relManCandidate -PathType Leaf) {
            try {
                $relRaw = [System.IO.File]::ReadAllText($relManCandidate, [System.Text.Encoding]::UTF8)
                if ($relRaw.Length -gt 0 -and $relRaw[0] -eq [char]0xFEFF) {
                    $relRaw = $relRaw.Substring(1)
                }
                $relObj = $relRaw | ConvertFrom-Json
                if ($null -ne $relObj -and $null -ne $relObj.PSObject.Properties["prebuilt"] -and ($relObj.prebuilt -eq $true)) {
                    $hasScDirs = (
                        ($null -ne $relObj.PSObject.Properties["selfContained"] -and ($relObj.selfContained -eq $true)) -or
                        (Test-Path -LiteralPath (Join-Path $RootDir "Runtime\Node")) -or
                        (Test-Path -LiteralPath (Join-Path $RootDir "Service\WinSW"))
                    )
                    $effectivePackageMode = if ($hasScDirs) { "SELF_CONTAINED" } else { "PREBUILT" }
                }
            } catch {
                $effectivePackageMode = "SOURCE"
            }
        }
        if ($effectivePackageMode -eq "AUTO") {
            $effectivePackageMode = "SOURCE"
        }
    }

    $required = New-Object System.Collections.Generic.List[string]
    if ($effectivePackageMode -eq "PREBUILT" -or $effectivePackageMode -eq "SELF_CONTAINED") {
        foreach ($item in (Get-SamAttRequiredPrebuiltFiles)) {
            [void]$required.Add($item)
        }
        if ($effectivePackageMode -eq "SELF_CONTAINED") {
            foreach ($scItem in @(
                "Runtime/Node/node.exe",
                "Runtime/Node/runtime-manifest.json",
                "Service/WinSW/SamAttV2Standalone.exe",
                "dependency-manifest.json"
            )) {
                [void]$required.Add($scItem)
            }
        }
    } else {
        foreach ($item in (Get-SamAttRequiredSourceFiles)) {
            [void]$required.Add($item)
        }
        if ($RequireDist) {
            [void]$required.Add("dist/index.html")
            [void]$required.Add("release-manifest.json")
        }
    }

    if (Test-Path -LiteralPath (Join-Path $RootDir "ScannerReader") -PathType Container) {
        if ($ReleaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
            foreach ($legacyScannerFile in @(
                "ScannerReader/ScannerSyncCli.exe",
                "ScannerReader/ScannerSyncCli.dll",
                "ScannerReader/FK623Attend.dll"
            )) {
                [void]$required.Add($legacyScannerFile)
            }
        } else {
            foreach ($scannerFile in @(
                "ScannerReader/ScannerSyncCli.exe",
                "ScannerReader/ScannerSyncCli.dll",
                "ScannerReader/ScannerTimeCli.exe",
                "ScannerReader/ScannerTimeCli.dll",
                "ScannerReader/ScannerTimeCli.deps.json",
                "ScannerReader/ScannerTimeCli.runtimeconfig.json",
                "ScannerReader/ScannerTimeCli.manifest.json",
                "ScannerReader/FK623Attend.dll"
            )) {
                [void]$required.Add($scannerFile)
            }
        }
    }

    $missing = New-Object System.Collections.Generic.List[string]
    foreach ($rel in $required) {
        $fullPath = Join-Path $RootDir ($rel.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            [void]$missing.Add($rel)
        }
    }
    if ($missing.Count -gt 0) {
        throw "${FailureCode}: Missing required file(s) in '$RootDir': $($missing -join ', ')"
    }

    if ($effectivePackageMode -eq "PREBUILT" -or $effectivePackageMode -eq "SELF_CONTAINED") {
        [void](Assert-SamAttDistAssetsComplete -RootDir $RootDir -FailureCode $FailureCode)
        if ($effectivePackageMode -eq "SELF_CONTAINED") {
            [void](Assert-SamAttPrivateRuntimeManifestValid -RootDir $RootDir -FailureCode $FailureCode)
        }
    }

    Assert-SamAttScannerTimeCliIntegrity -RootDir $RootDir -FailureCode $FailureCode -ReleaseCapability $ReleaseCapability
}

function Assert-SamAttSnapshotParity {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$TargetDir,
        [switch]$IncludeApprovedConfigTemplates,
        [string]$FailureCode = "SNAPSHOT_SOURCE_PARITY_FAILED"
    )
    $checkPaths = New-Object System.Collections.Generic.List[string]
    foreach ($p in @(
        "package.json",
        "server.ts",
        "tsconfig.json",
        "backend/src/app.ts",
        "backend/src/server.ts",
        "backend/src/config/env.ts",
        "backend/src/config/release.ts",
        "backend/src/database/adapter.ts",
        "backend/src/database/cli-preflight.ts",
        "backend/src/modules/deployment/cli-stage.ts",
        "backend/src/modules/deployment/isolatedStaging.ts",
        "backend/src/modules/deployment/releasePolicy.ts",
        "ScannerReader/ScannerSyncCli.exe",
        "ScannerReader/ScannerSyncCli.dll",
        "ScannerReader/ScannerTimeCli.exe",
        "ScannerReader/ScannerTimeCli.dll",
        "ScannerReader/ScannerTimeCli.deps.json",
        "ScannerReader/ScannerTimeCli.runtimeconfig.json",
        "ScannerReader/ScannerTimeCli.manifest.json",
        "dist/index.html"
    )) {
        [void]$checkPaths.Add($p)
    }
    if ($IncludeApprovedConfigTemplates) {
        foreach ($tplRel in (Get-SamAttApprovedConfigTemplateFiles)) {
            [void]$checkPaths.Add($tplRel)
        }
    }
    $missing = New-Object System.Collections.Generic.List[string]
    foreach ($rel in $checkPaths) {
        $srcFile = Join-Path $SourceDir ($rel.Replace('/', '\'))
        if (Test-Path -LiteralPath $srcFile -PathType Leaf) {
            $dstFile = Join-Path $TargetDir ($rel.Replace('/', '\'))
            if (-not (Test-Path -LiteralPath $dstFile -PathType Leaf)) {
                [void]$missing.Add($rel)
            }
        }
    }
    if ($missing.Count -gt 0) {
        throw "${FailureCode}: File(s) present in '$SourceDir' were missing after copy to '$TargetDir': $($missing -join ', ')"
    }
}

function Assert-SamAttNoForbiddenRepoArtifacts {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [string]$FailureCode = "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
    )
    if ([string]::IsNullOrWhiteSpace($RootDir) -or -not (Test-Path -LiteralPath $RootDir)) {
        throw "${FailureCode}: Target root '$RootDir' does not exist."
    }
    $forbiddenPaths = @(
        "tests",
        "tests\ci\Test_Reconcile_Recovery_CI.ps1",
        "tests\ci\repository-ci-compliance.test.ts",
        ".github",
        ".github\workflows\ci.yml",
        ".git",
        "Tools"
    )
    $found = New-Object System.Collections.Generic.List[string]
    foreach ($rel in $forbiddenPaths) {
        $fullPath = Join-Path $RootDir $rel
        if (Test-Path -LiteralPath $fullPath) {
            [void]$found.Add($rel)
        }
    }
    if ($found.Count -gt 0) {
        throw "${FailureCode}: Repository-only or CI-only artifact(s) found inside production/staged directory '$RootDir': $($found -join ', ')"
    }
}

function Get-SamAttApprovedConfigTemplateFiles {
    return @(
        "Config/application.config.example.json",
        "Config/winsw-sam-att.template.xml"
    )
}

function Test-SamAttApprovedConfigTemplateContentSafe {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string]$TemplateRelPath,
        [string]$FailureCode = "CONFIG_TEMPLATE_UNSAFE"
    )
    $normRel = $TemplateRelPath.Replace('\', '/').TrimStart('/')
    $approved = @(Get-SamAttApprovedConfigTemplateFiles)
    if ($approved -notcontains $normRel) {
        throw "${FailureCode}: '$TemplateRelPath' is not an approved SAM-DEV V1.4 distribution Config template."
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $FilePath -FailureCode $FailureCode
    if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
        throw "${FailureCode}: Approved Config template '$normRel' not found at '$FilePath'."
    }
    $fileInfo = Get-Item -LiteralPath $FilePath -Force
    if ($fileInfo.Length -le 0 -or $fileInfo.Length -gt 1048576) {
        throw "${FailureCode}: Approved Config template '$normRel' has invalid size ($($fileInfo.Length) bytes)."
    }
    $rawText = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    if ($rawText.IndexOf([char]0) -ge 0) {
        throw "${FailureCode}: Approved Config template '$normRel' contains forbidden NUL byte."
    }
    if ($rawText.Length -gt 0 -and $rawText[0] -eq [char]0xFEFF) {
        $rawText = $rawText.Substring(1)
    }

    $secretPatterns = @(
        '-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----',
        '\bghp_[A-Za-z0-9]{20,}\b',
        '\bgithub_pat_[A-Za-z0-9_]{20,}\b',
        '\bgho_[A-Za-z0-9]{20,}\b',
        '(?im)^\s*(?:SAM_ATT_DB_PASSWORD|DB_PASSWORD|JWT_SECRET|GITHUB_TOKEN|HOSOFFICE_PASSWORD|BACKUP_ENCRYPTION_KEY)\s*=\s*\S+'
    )
    foreach ($pat in $secretPatterns) {
        if ($rawText -match $pat) {
            throw "${FailureCode}: Approved Config template '$normRel' failed secret-safety scan."
        }
    }

    if ($normRel -eq "Config/application.config.example.json") {
        $parsed = $null
        try {
            $parsed = $rawText | ConvertFrom-Json
        } catch {
            throw "${FailureCode}: Approved Config template '$normRel' is not valid JSON: $($_.Exception.Message)"
        }
        if ($null -eq $parsed -or $parsed -isnot [PSCustomObject]) {
            throw "${FailureCode}: Approved Config template '$normRel' must be a JSON object."
        }
        $archProp = $parsed.PSObject.Properties["architectureStandard"]
        if ($null -eq $archProp -or -not ($archProp.Value -is [string]) -or ($archProp.Value -cne "SAM-DEV V1.4")) {
            throw "${FailureCode}: Approved Config template '$normRel' must declare exact string architectureStandard='SAM-DEV V1.4'."
        }
        $updateProp = $parsed.PSObject.Properties["update"]
        if ($null -eq $updateProp -or $null -eq $updateProp.Value -or $updateProp.Value -isnot [PSCustomObject]) {
            throw "${FailureCode}: Approved Config template '$normRel' must define an update object."
        }
        $autoUpdateProp = $updateProp.Value.PSObject.Properties["autoUpdate"]
        if ($null -eq $autoUpdateProp -or -not ($autoUpdateProp.Value -is [bool]) -or ($autoUpdateProp.Value -ne $false)) {
            throw "${FailureCode}: Approved Config template '$normRel' must keep strict boolean update.autoUpdate=false."
        }
        if ($rawText -match '(?i)"(?:dbPassword|password|jwtSecret|githubToken|privateKey|hosofficePassword|backupEncryptionKey|sam_att_db_password|db_password|jwt_secret|github_token|hosoffice_password|backup_encryption_key)"\s*:\s*"[^"]+"') {
            throw "${FailureCode}: Approved Config template '$normRel' must not embed credential fields."
        }
        # Walk parsed JSON object tree to catch non-string or unicode-escaped forbidden credential keys
        $forbiddenJsonKeys = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        foreach ($fk in @("dbPassword", "password", "jwtSecret", "githubToken", "privateKey", "hosofficePassword", "backupEncryptionKey", "SAM_ATT_DB_PASSWORD", "DB_PASSWORD", "JWT_SECRET", "GITHUB_TOKEN", "HOSOFFICE_PASSWORD", "BACKUP_ENCRYPTION_KEY")) {
            [void]$forbiddenJsonKeys.Add($fk)
        }
        $jsonStack = New-Object System.Collections.Stack
        $jsonStack.Push($parsed)
        while ($jsonStack.Count -gt 0) {
            $curr = $jsonStack.Pop()
            if ($null -eq $curr) { continue }
            if ($curr -is [PSCustomObject]) {
                foreach ($prop in $curr.PSObject.Properties) {
                    $propName = [string]$prop.Name
                    $propVal = $prop.Value
                    if ($forbiddenJsonKeys.Contains($propName)) {
                        $hasNonEmptyVal = ($null -ne $propVal) -and (-not (($propVal -is [string]) -and [string]::IsNullOrEmpty($propVal)))
                        if ($hasNonEmptyVal) {
                            throw "${FailureCode}: Approved Config template '$normRel' must not embed credential field '$propName'."
                        }
                    }
                    if ($null -ne $propVal -and ($propVal -is [PSCustomObject] -or ($propVal -is [System.Collections.IEnumerable] -and -not ($propVal -is [string])))) {
                        $jsonStack.Push($propVal)
                    }
                }
            } elseif ($curr -is [System.Collections.IEnumerable] -and -not ($curr -is [string])) {
                foreach ($item in $curr) {
                    if ($null -ne $item -and ($item -is [PSCustomObject] -or ($item -is [System.Collections.IEnumerable] -and -not ($item -is [string])))) {
                        $jsonStack.Push($item)
                    }
                }
            }
        }
    } elseif ($normRel -eq "Config/winsw-sam-att.template.xml") {
        if ($rawText -match '(?i)<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)\b') {
            throw "${FailureCode}: Approved Config template '$normRel' must not contain DTD or XML entity declarations."
        }
        $xmlDoc = New-Object System.Xml.XmlDocument
        $xmlDoc.XmlResolver = $null
        $xmlSettings = New-Object System.Xml.XmlReaderSettings
        $xmlSettings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
        $xmlSettings.XmlResolver = $null
        $xmlSettings.MaxCharactersInDocument = 1048576
        $xmlSettings.MaxCharactersFromEntities = 0
        $xmlSettings.IgnoreComments = $false
        $xmlSettings.IgnoreProcessingInstructions = $false
        $stringReader = $null
        $xmlReader = $null
        try {
            $stringReader = New-Object System.IO.StringReader($rawText)
            $xmlReader = [System.Xml.XmlReader]::Create($stringReader, $xmlSettings)
            $xmlDoc.Load($xmlReader)
        } catch {
            throw "${FailureCode}: Approved Config template '$normRel' failed secure XML parsing: $($_.Exception.Message)"
        } finally {
            if ($null -ne $xmlReader) { $xmlReader.Dispose() }
            if ($null -ne $stringReader) { $stringReader.Dispose() }
        }

        # Access underlying System.Xml.XmlElement CLR members via .psbase so child elements
        # like <name>Sam_Att V2 Standalone</name> cannot collide with PowerShell XML Property Adapter.
        $rootEl = $xmlDoc.DocumentElement
        if ($null -eq $rootEl) {
            throw "${FailureCode}: Approved Config template '$normRel' has no XML root element."
        }
        $rootLocalName = [string]$rootEl.psbase.LocalName
        $rootQualifiedName = [string]$rootEl.psbase.Name
        $rootNamespaceUri = [string]$rootEl.psbase.NamespaceURI
        $rootPrefix = [string]$rootEl.psbase.Prefix
        if (-not [string]::IsNullOrEmpty($rootNamespaceUri) -or -not [string]::IsNullOrEmpty($rootPrefix)) {
            throw "${FailureCode}: Approved Config template '$normRel' must not declare an XML namespace or prefix on root element (found '$rootQualifiedName', xmlns='$rootNamespaceUri')."
        }
        if ($rootLocalName -cne "service" -or $rootQualifiedName -cne "service") {
            throw "${FailureCode}: Approved Config template '$normRel' must have exact root element <service> (found '<$rootQualifiedName>')."
        }

        $forbiddenEnvNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        foreach ($envKey in @("SAM_ATT_DB_PASSWORD", "DB_PASSWORD", "JWT_SECRET", "GITHUB_TOKEN", "HOSOFFICE_PASSWORD", "BACKUP_ENCRYPTION_KEY")) {
            [void]$forbiddenEnvNames.Add($envKey)
        }

        $xmlStack = New-Object System.Collections.Stack
        $xmlStack.Push($xmlDoc)
        while ($xmlStack.Count -gt 0) {
            $currNode = $xmlStack.Pop()
            if ($null -eq $currNode) { continue }
            $currType = $currNode.psbase.NodeType
            if ($currType -eq [System.Xml.XmlNodeType]::DocumentType -or $currType -eq [System.Xml.XmlNodeType]::Entity -or $currType -eq [System.Xml.XmlNodeType]::EntityReference) {
                throw "${FailureCode}: Approved Config template '$normRel' contains forbidden XML DTD/entity node ($currType)."
            }
            if ($currType -eq [System.Xml.XmlNodeType]::ProcessingInstruction) {
                throw "${FailureCode}: Approved Config template '$normRel' contains forbidden XML processing instruction."
            }
            if ($currType -eq [System.Xml.XmlNodeType]::Element) {
                $elLocalName = [string]$currNode.psbase.LocalName
                $elQualName = [string]$currNode.psbase.Name
                $elNsUri = [string]$currNode.psbase.NamespaceURI
                $elPrefix = [string]$currNode.psbase.Prefix
                if (-not [string]::IsNullOrEmpty($elNsUri) -or -not [string]::IsNullOrEmpty($elPrefix)) {
                    throw "${FailureCode}: Approved Config template '$normRel' contains unexpected XML namespace on element '<$elQualName>' (xmlns='$elNsUri')."
                }
                $attrs = $currNode.psbase.Attributes
                if ($null -ne $attrs) {
                    foreach ($attr in $attrs) {
                        $attrName = [string]$attr.psbase.Name
                        $attrNs = [string]$attr.psbase.NamespaceURI
                        $attrPrefix = [string]$attr.psbase.Prefix
                        if ($attrName -ieq "xmlns" -or $attrName.StartsWith("xmlns:", [System.StringComparison]::OrdinalIgnoreCase) -or -not [string]::IsNullOrEmpty($attrNs) -or -not [string]::IsNullOrEmpty($attrPrefix)) {
                            throw "${FailureCode}: Approved Config template '$normRel' contains unexpected XML namespace attribute '$attrName' on element '<$elQualName>'."
                        }
                        if ($elLocalName -ieq "env" -and [string]$attr.psbase.LocalName -ieq "name") {
                            $envNameVal = ([string]$attr.psbase.Value).Trim()
                            if ($forbiddenEnvNames.Contains($envNameVal)) {
                                throw "${FailureCode}: Approved Config template '$normRel' must not embed secret environment variable '$envNameVal'."
                            }
                        }
                    }
                }
            }
            $children = $currNode.psbase.ChildNodes
            if ($null -ne $children) {
                foreach ($child in $children) {
                    $xmlStack.Push($child)
                }
            }
        }

        foreach ($reqToken in @("{{SERVICE_ID}}", "{{APPLICATION_ROOT}}", "{{NODE_EXECUTABLE}}")) {
            if (-not $rawText.Contains($reqToken)) {
                throw "${FailureCode}: Approved Config template '$normRel' is missing required placeholder '$reqToken'."
            }
        }
        if ($rawText -match '(?i)<env\b[^>]*\bname\s*=\s*["''](?:SAM_ATT_DB_PASSWORD|DB_PASSWORD|JWT_SECRET|GITHUB_TOKEN|HOSOFFICE_PASSWORD|BACKUP_ENCRYPTION_KEY)["'']') {
            throw "${FailureCode}: Approved Config template '$normRel' must not embed secret environment variables."
        }
    }
}

function Copy-SamAttApprovedConfigTemplates {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir,
        [switch]$RequireAll,
        [string]$LogFilePath = "",
        [string]$FailureCode = "CONFIG_TEMPLATE_COPY_FAILED"
    )
    if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
        throw "${FailureCode}: SourceDir '$SourceDir' does not exist."
    }
    if (-not (Test-Path -LiteralPath $DestDir -PathType Container)) {
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    }

    $srcCanonical = [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\', '/')
    $dstCanonical = [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\', '/')
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $srcCanonical -FailureCode $FailureCode
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $dstCanonical -FailureCode $FailureCode

    $srcConfigDir = [System.IO.Path]::GetFullPath((Join-Path $srcCanonical "Config"))
    $dstConfigDir = [System.IO.Path]::GetFullPath((Join-Path $dstCanonical "Config"))
    $srcConfigPrefix = $srcConfigDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $dstConfigPrefix = $dstConfigDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar

    if (Test-Path -LiteralPath $srcConfigDir) {
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $srcConfigDir -FailureCode $FailureCode
    }
    if (Test-Path -LiteralPath $dstConfigDir) {
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $dstConfigDir -FailureCode $FailureCode
    }

    $copied = New-Object System.Collections.Generic.List[string]
    foreach ($tplRel in (Get-SamAttApprovedConfigTemplateFiles)) {
        $winRel = $tplRel.Replace('/', '\')
        $srcFile = [System.IO.Path]::GetFullPath((Join-Path $srcCanonical $winRel))
        $dstFile = [System.IO.Path]::GetFullPath((Join-Path $dstCanonical $winRel))
        if (-not $srcFile.StartsWith($srcConfigPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "${FailureCode}: Template source path '$srcFile' escaped '$srcConfigDir'."
        }
        if (-not $dstFile.StartsWith($dstConfigPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "${FailureCode}: Template destination path '$dstFile' escaped '$dstConfigDir'."
        }
        if (-not (Test-Path -LiteralPath $srcFile -PathType Leaf)) {
            if ($RequireAll) {
                throw "${FailureCode}: Missing mandatory approved Config template '$tplRel' in '$srcCanonical'."
            }
            continue
        }
        Test-SamAttApprovedConfigTemplateContentSafe -FilePath $srcFile -TemplateRelPath $tplRel -FailureCode $FailureCode
        if (-not (Test-Path -LiteralPath $dstConfigDir -PathType Container)) {
            New-Item -ItemType Directory -Path $dstConfigDir -Force | Out-Null
            Assert-SamAttPathNoReparsePointHierarchy -TargetPath $dstConfigDir -FailureCode $FailureCode
        }
        if (Test-Path -LiteralPath $dstFile) {
            Assert-SamAttPathNoReparsePointHierarchy -TargetPath $dstFile -FailureCode $FailureCode
        }
        Copy-Item -LiteralPath $srcFile -Destination $dstFile -Force
        $srcSha = (Get-FileHash -LiteralPath $srcFile -Algorithm SHA256).Hash.ToLowerInvariant()
        $dstSha = (Get-FileHash -LiteralPath $dstFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($srcSha -ne $dstSha) {
            throw "${FailureCode}: Post-copy SHA-256 mismatch for approved Config template '$tplRel' (src=$srcSha, dst=$dstSha)."
        }
        [void]$copied.Add($tplRel)
    }
    return @($copied)
}

function Assert-SamAttApprovedConfigTemplatesComplete {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [switch]$ForbidExtraConfigFiles,
        [string]$FailureCode = "REQUIRED_CONFIG_TEMPLATE_MISSING"
    )
    if ([string]::IsNullOrWhiteSpace($RootDir) -or -not (Test-Path -LiteralPath $RootDir -PathType Container)) {
        throw "${FailureCode}: Target root '$RootDir' does not exist."
    }
    $rootCanonical = [System.IO.Path]::GetFullPath($RootDir).TrimEnd('\', '/')
    $configDir = [System.IO.Path]::GetFullPath((Join-Path $rootCanonical "Config"))
    $configPrefix = $configDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    if (-not (Test-Path -LiteralPath $configDir -PathType Container)) {
        throw "${FailureCode}: Missing Config template directory at '$configDir'."
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $configDir -FailureCode $FailureCode

    $allowedLeafNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($tplRel in (Get-SamAttApprovedConfigTemplateFiles)) {
        $leafName = Split-Path -Leaf $tplRel
        [void]$allowedLeafNames.Add($leafName)
        $fullPath = [System.IO.Path]::GetFullPath((Join-Path $rootCanonical ($tplRel.Replace('/', '\'))))
        if (-not $fullPath.StartsWith($configPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "${FailureCode}: Approved Config template path '$fullPath' escaped '$configDir'."
        }
        if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            throw "${FailureCode}: Missing required approved Config template '$tplRel' in '$rootCanonical'."
        }
        Test-SamAttApprovedConfigTemplateContentSafe -FilePath $fullPath -TemplateRelPath $tplRel -FailureCode $FailureCode
    }

    if ($ForbidExtraConfigFiles) {
        $extraEntries = New-Object System.Collections.Generic.List[string]
        foreach ($entry in @(Get-ChildItem -LiteralPath $configDir -Force)) {
            if ($entry.PSIsContainer -or (-not $allowedLeafNames.Contains($entry.Name))) {
                [void]$extraEntries.Add($entry.Name)
            }
        }
        if ($extraEntries.Count -gt 0) {
            throw "FORBIDDEN_CONFIG_FILE_IN_STAGING: Unexpected or protected file(s) found under '$configDir': $($extraEntries -join ', ')"
        }
    }
}

function Invoke-SamAttRobocopyMirror {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir,
        [ValidateSet("AppRoot", "SourceSubtree")]
        [string]$CopyScope = "AppRoot",
        [switch]$Mirror,
        [switch]$ExcludeNodeModules,
        [switch]$IncludeApprovedConfigTemplates,
        [switch]$RequireApprovedConfigTemplates,
        [string[]]$ExtraExcludeRootDirs = @(),
        [string[]]$ExcludeFilePatterns = @(".env", ".env.local", ".env.production", "*.key", "*.crt", "*.pem", "*.pfx", "*.p12", "id_rsa", "*.sqlite", "*.sqlite-wal", "*.sqlite-shm"),
        [string]$LogFilePath = "",
        [string]$FailureCode = "ROBOCOPY_FAILED"
    )
    if (-not (Test-Path -LiteralPath $SourceDir)) {
        throw "${FailureCode}: SourceDir '$SourceDir' does not exist."
    }
    if ($CopyScope -eq "SourceSubtree" -and ($IncludeApprovedConfigTemplates -or $RequireApprovedConfigTemplates)) {
        throw "${FailureCode}: -IncludeApprovedConfigTemplates/-RequireApprovedConfigTemplates is only permitted when -CopyScope is AppRoot."
    }
    if (-not (Test-Path -LiteralPath $DestDir)) {
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    }

    $srcCanonical = [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\', '/')
    $dstCanonical = [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\', '/')

    # Scoped root-anchored directory exclusions:
    # - AppRoot (default): excludes root Config, Certs, Logs, State, Tools, tests, .git, .github from Robocopy.
    #   Root Config remains unconditionally excluded from Robocopy; approved templates are copied ONLY via explicit opt-in allowlist.
    # - SourceSubtree: for copying nested subtrees (e.g. backend\src, database\migrations, scripts, node_modules\<pkg>),
    #   avoids treating nested source directories like backend\src\config as App Root Config while still excluding .git/.github
    #   and all secret/DB file patterns via /XF.
    $rootExcludedNames = New-Object System.Collections.Generic.List[string]
    if ($CopyScope -eq "AppRoot") {
        foreach ($name in @(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests")) {
            [void]$rootExcludedNames.Add($name)
        }
        [void]$rootExcludedNames.Add("State")
    } else {
        foreach ($name in @(".git", ".github")) {
            [void]$rootExcludedNames.Add($name)
        }
    }
    if ($ExcludeNodeModules) {
        [void]$rootExcludedNames.Add("node_modules")
    }
    foreach ($extra in $ExtraExcludeRootDirs) {
        if (-not [string]::IsNullOrWhiteSpace($extra)) {
            [void]$rootExcludedNames.Add($extra)
        }
    }

    $xdArgs = New-Object System.Collections.Generic.List[string]
    $seenXd = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($dirName in $rootExcludedNames) {
        foreach ($rootBase in @($srcCanonical, $dstCanonical)) {
            $fullExcl = Join-Path $rootBase $dirName
            if ($seenXd.Add($fullExcl)) {
                [void]$xdArgs.Add($fullExcl)
            }
        }
    }

    $roboArgs = New-Object System.Collections.Generic.List[string]
    [void]$roboArgs.Add($srcCanonical)
    [void]$roboArgs.Add($dstCanonical)
    [void]$roboArgs.Add($(if ($Mirror) { "/MIR" } else { "/E" }))
    [void]$roboArgs.Add("/XJ")
    [void]$roboArgs.Add("/R:2")
    [void]$roboArgs.Add("/W:1")
    if ($xdArgs.Count -gt 0) {
        [void]$roboArgs.Add("/XD")
        foreach ($x in $xdArgs) { [void]$roboArgs.Add($x) }
    }
    if ($null -ne $ExcludeFilePatterns -and $ExcludeFilePatterns.Count -gt 0) {
        [void]$roboArgs.Add("/XF")
        foreach ($xf in $ExcludeFilePatterns) { [void]$roboArgs.Add($xf) }
    }
    [void]$roboArgs.Add("/NFL")
    [void]$roboArgs.Add("/NDL")
    [void]$roboArgs.Add("/NJH")
    [void]$roboArgs.Add("/NJS")
    [void]$roboArgs.Add("/NC")
    [void]$roboArgs.Add("/NS")

    $roboRes = Invoke-SamAttNativeCommand -Executable "robocopy.exe" -Arguments $roboArgs.ToArray() -WorkingDirectory $srcCanonical -LogFilePath $LogFilePath -AllowNonZeroExit -FailureCode $FailureCode
    if ($roboRes.ExitCode -ge 8) {
        throw "${FailureCode}: Robocopy failed with exit code $($roboRes.ExitCode).`n$($roboRes.SafeOut)`n$($roboRes.SafeErr)"
    }
    if ($CopyScope -eq "AppRoot" -and $IncludeApprovedConfigTemplates) {
        [void](Copy-SamAttApprovedConfigTemplates -SourceDir $srcCanonical -DestDir $dstCanonical -RequireAll:$RequireApprovedConfigTemplates -LogFilePath $LogFilePath -FailureCode $FailureCode)
    }
    $global:LASTEXITCODE = 0
}

function Test-SamAttNodeModuleIsolation {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$ExpectedAppDir,
        [string[]]$PackagesToCheck = @("tsx", "dotenv"),
        [string]$LogFilePath = ""
    )
    $canonicalApp = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $ExpectedAppDir -Force).FullName).TrimEnd('\', '/')
    $expectedNmPrefix = (Join-Path $canonicalApp "node_modules") + [System.IO.Path]::DirectorySeparatorChar

    $probeScript = @'
const path = require('path');
const { createRequire } = require('module');
const appDir = process.argv[1];
const req = createRequire(path.join(appDir, 'package.json'));
const out = {};
for (const pkg of process.argv.slice(2)) {
  const probeTarget = (pkg === 'tsx' || pkg === 'dotenv' || pkg === 'typescript' || pkg === 'vite' || pkg === 'esbuild')
    ? `${pkg}/package.json`
    : pkg;
  out[pkg] = req.resolve(probeTarget);
}
process.stdout.write(JSON.stringify(out));
'@

    Push-Location $canonicalApp
    try {
        $probeArgs = @("-e", $probeScript, $canonicalApp) + $PackagesToCheck
        $res = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments $probeArgs -WorkingDirectory $canonicalApp -LogFilePath $LogFilePath -FailureCode "MODULE_ISOLATION_PROBE_FAILED"
        $resolvedMap = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $res -RequireObject -ThrowOnNonZeroExit -Context "ModuleIsolationProbe" -FailureCode "MODULE_ISOLATION_JSON"
        foreach ($pkg in $PackagesToCheck) {
            $resolvedPath = [string]$resolvedMap.$pkg
            if ([string]::IsNullOrWhiteSpace($resolvedPath)) {
                throw "MODULE_MISSING: Package '$pkg' could not be resolved inside '$canonicalApp'."
            }
            $canonicalResolved = [System.IO.Path]::GetFullPath($resolvedPath)
            if (-not $canonicalResolved.StartsWith($expectedNmPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "MODULE_RESOLUTION_ESCAPE: Package '$pkg' resolved to '$canonicalResolved' instead of '$expectedNmPrefix'."
            }
        }
    } finally {
        Pop-Location
    }
}

function Test-SamAttRuntimeComplete {
    param([string]$CandidateDir)
    if ([string]::IsNullOrWhiteSpace($CandidateDir) -or -not (Test-Path -LiteralPath $CandidateDir)) {
        return $false
    }
    $cliPath    = Join-Path $CandidateDir "backend\src\modules\deployment\cli-stage.ts"
    $tsxLoader  = Join-Path $CandidateDir "node_modules\tsx\dist\loader.mjs"
    $dotenvPkg  = Join-Path $CandidateDir "node_modules\dotenv\package.json"
    $envTs      = Join-Path $CandidateDir "backend\src\config\env.ts"
    $releaseTs  = Join-Path $CandidateDir "backend\src\config\release.ts"
    return (
        (Test-Path -LiteralPath $cliPath -PathType Leaf) -and
        (Test-Path -LiteralPath $tsxLoader -PathType Leaf) -and
        (Test-Path -LiteralPath $dotenvPkg -PathType Leaf) -and
        (Test-Path -LiteralPath $envTs -PathType Leaf) -and
        (Test-Path -LiteralPath $releaseTs -PathType Leaf)
    )
}

function Resolve-SamAttTrustedVerifierRuntime {
    param(
        [Parameter(Mandatory = $true)][string]$SamAttRoot,
        [Parameter(Mandatory = $true)][string]$DeploymentsDir,
        [string]$ToolkitRoot = "",
        [switch]$PreferWorkerFirst
    )
    $appDir           = Join-Path $SamAttRoot "App"
    $workerVerifier   = Join-Path $DeploymentsDir "worker\verifier"
    $bootstrapRuntime = Join-Path $DeploymentsDir "bootstrap\runtime"

    [string[]]$orderedCandidates = @()
    if ($PreferWorkerFirst) {
        $orderedCandidates = @($workerVerifier, $bootstrapRuntime, $ToolkitRoot, $appDir)
    } else {
        $orderedCandidates = @($ToolkitRoot, $bootstrapRuntime, $workerVerifier, $appDir)
    }

    foreach ($cand in $orderedCandidates) {
        if ([string]::IsNullOrWhiteSpace($cand)) { continue }
        if (Test-SamAttRuntimeComplete -CandidateDir $cand) {
            $canonical = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $cand -Force).FullName).TrimEnd('\', '/')
            return [PSCustomObject]@{
                RuntimeDir    = $canonical
                CliStagePath  = Join-Path $canonical "backend\src\modules\deployment\cli-stage.ts"
                TsxLoaderPath = Join-Path $canonical "node_modules\tsx\dist\loader.mjs"
            }
        }
    }
    return $null
}

function Invoke-SamAttCliStage {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)]$VerifierRuntime,
        [Parameter(Mandatory = $true)][string[]]$CliArgs,
        [string]$LogFilePath = "",
        [string]$FailureCode = "STAGE_CLI_FAILED"
    )
    $runtimeDir = [string]$VerifierRuntime.RuntimeDir
    $cliPath    = [string]$VerifierRuntime.CliStagePath
    $tsxLoader  = [string]$VerifierRuntime.TsxLoaderPath
    $canonicalLoader = [System.IO.Path]::GetFullPath($tsxLoader)
    $nmPrefix = (Join-Path $runtimeDir "node_modules") + [System.IO.Path]::DirectorySeparatorChar
    if (-not $canonicalLoader.StartsWith($nmPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "MODULE_RESOLUTION_ESCAPE: tsx loader '$canonicalLoader' escapes trusted runtime '$runtimeDir'."
    }
    $tsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path $canonicalLoader

    Push-Location $runtimeDir
    try {
        $allArgs = @("--import", $tsxLoaderUri, $cliPath) + $CliArgs
        $res = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments $allArgs -WorkingDirectory $runtimeDir -LogFilePath $LogFilePath -FailureCode $FailureCode
        return ($res.StdOut | Out-String).Trim()
    } finally {
        Pop-Location
    }
}

function Invoke-SamAttForwardAncestryCheck {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)]$VerifierRuntime,
        [Parameter(Mandatory = $true)][string]$ApprovedReleasesPath,
        [Parameter(Mandatory = $true)][string]$AppDir,
        [Parameter(Mandatory = $true)][string]$TargetCommit,
        [AllowEmptyString()][AllowNull()][string]$ApprovedReleaseId = "",
        [AllowEmptyString()][AllowNull()][string]$EnvFilePath = "",
        [AllowEmptyString()][AllowNull()][string]$ProofFilePath = "",
        [AllowEmptyString()][AllowNull()][string]$RequestFilePath = "",
        [AllowEmptyString()][AllowNull()][string]$StagedDirPath = "",
        [AllowEmptyString()][AllowNull()][string]$OutProofPath = "",
        [AllowEmptyString()][AllowNull()][string]$GitRepoDir = "",
        [switch]$NoGitHubCompare,
        [AllowEmptyString()][AllowNull()][string]$LogFilePath = ""
    )
    if ($null -eq $VerifierRuntime -or [string]::IsNullOrWhiteSpace([string]$VerifierRuntime.RuntimeDir)) {
        throw "ORDERING_UNPROVABLE: Trusted verifier runtime is unavailable for forward-only ancestry verification."
    }
    $runtimeDir = [string]$VerifierRuntime.RuntimeDir
    $cliPath    = [string]$VerifierRuntime.CliStagePath
    $tsxLoader  = [string]$VerifierRuntime.TsxLoaderPath
    $canonicalLoader = [System.IO.Path]::GetFullPath($tsxLoader)
    $nmPrefix = (Join-Path $runtimeDir "node_modules") + [System.IO.Path]::DirectorySeparatorChar
    if (-not $canonicalLoader.StartsWith($nmPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "MODULE_RESOLUTION_ESCAPE: tsx loader '$canonicalLoader' escapes trusted runtime '$runtimeDir'."
    }
    $tsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path $canonicalLoader

    $cliArgs = @(
        "--import", $tsxLoaderUri,
        $cliPath,
        "verify-ancestry",
        "--policy", $ApprovedReleasesPath,
        "--app-dir", $AppDir,
        "--target-commit", $TargetCommit
    )
    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
        $cliArgs += @("--release-id", $ApprovedReleaseId)
    }
    if (-not [string]::IsNullOrWhiteSpace($EnvFilePath) -and (Test-Path -LiteralPath $EnvFilePath -PathType Leaf)) {
        $cliArgs += @("--env-file", $EnvFilePath)
    }
    if (-not [string]::IsNullOrWhiteSpace($ProofFilePath)) {
        $cliArgs += @("--proof-file", $ProofFilePath)
    }
    if (-not [string]::IsNullOrWhiteSpace($RequestFilePath)) {
        $cliArgs += @("--request-file", $RequestFilePath)
    }
    if (-not [string]::IsNullOrWhiteSpace($StagedDirPath)) {
        $cliArgs += @("--staged-dir", $StagedDirPath)
    }
    if (-not [string]::IsNullOrWhiteSpace($OutProofPath)) {
        $cliArgs += @("--out-proof", $OutProofPath)
    }
    if (-not [string]::IsNullOrWhiteSpace($GitRepoDir)) {
        $cliArgs += @("--git-repo-dir", $GitRepoDir)
    }
    if ($NoGitHubCompare) {
        $cliArgs += "--no-github-compare"
    }

    Push-Location $runtimeDir
    try {
        $res = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments $cliArgs -WorkingDirectory $runtimeDir -LogFilePath $LogFilePath -AllowNonZeroExit -FailureCode "ORDERING_UNPROVABLE"
        $stdOutText = ($res.StdOut | Out-String).Trim()
        $stdErrText = ($res.StdErr | Out-String).Trim()
        $parsed = $null
        foreach ($candidateText in @($stdOutText, $stdErrText)) {
            if (-not [string]::IsNullOrWhiteSpace($candidateText)) {
                try {
                    $parsed = $candidateText | ConvertFrom-Json
                    if ($null -ne $parsed) { break }
                } catch {}
                $candLines = @($candidateText -split "`r?`n")
                for ($li = $candLines.Count - 1; $li -ge 0; $li--) {
                    $ln = [string]$candLines[$li]
                    if ($null -ne $ln) { $ln = $ln.Trim() }
                    if ($ln.StartsWith("{") -and $ln.EndsWith("}")) {
                        try {
                            $parsed = $ln | ConvertFrom-Json
                            if ($null -ne $parsed) { break }
                        } catch {}
                    }
                }
                if ($null -ne $parsed) { break }
            }
        }
        $verRtSource = ""
        if ($null -ne $VerifierRuntime.PSObject.Properties["Source"]) {
            $verRtSource = [string]$VerifierRuntime.Source
        }
        $diagSuffix = ""
        if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties["diagnostics"] -and $null -ne $parsed.diagnostics) {
            $d = $parsed.diagnostics
            $diagParts = New-Object System.Collections.Generic.List[string]
            if (-not [string]::IsNullOrWhiteSpace($verRtSource)) { [void]$diagParts.Add("verifierRuntimeSource=$verRtSource") }
            [void]$diagParts.Add("verifierExitCode=$($res.ExitCode)")
            foreach ($propName in @("signingContextSource", "explicitEnvFileSupplied", "envOverridePresent", "proofFileSha256", "proofDigest", "canonicalPayloadDigest", "installedCommitSha", "targetCommitSha", "approvedReleaseId")) {
                if ($null -ne $d.PSObject.Properties[$propName] -and $null -ne $d.$propName -and -not [string]::IsNullOrWhiteSpace([string]$d.$propName)) {
                    [void]$diagParts.Add("${propName}=$($d.$propName)")
                }
            }
            if ($diagParts.Count -gt 0) {
                $diagSuffix = " [" + ($diagParts -join "; ") + "]"
            }
        } elseif (-not [string]::IsNullOrWhiteSpace($verRtSource)) {
            $diagSuffix = " [verifierRuntimeSource=$verRtSource; verifierExitCode=$($res.ExitCode)]"
        }

        if ($res.ExitCode -ne 0 -or $null -eq $parsed -or -not $parsed.ok) {
            $errCode = "ORDERING_UNPROVABLE"
            if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties["errorCode"] -and -not [string]::IsNullOrWhiteSpace([string]$parsed.errorCode)) {
                $errCode = ([string]$parsed.errorCode).Trim()
            } else {
                $combinedErr = "$stdOutText $stdErrText"
                foreach ($known in @("INVALID_RELEASE_PROVENANCE", "INVALID_INSTALLATION_IDENTITY", "NO_UPDATE_AVAILABLE", "DOWNGRADE_NOT_ALLOWED", "HISTORY_DIVERGED", "INVALID_ANCESTRY_PROOF", "ORDERING_UNPROVABLE")) {
                    if ($combinedErr -match $known) {
                        $errCode = $known
                        break
                    }
                }
            }
            $errMsg = ""
            if ($null -ne $parsed -and $null -ne $parsed.PSObject.Properties["message"] -and -not [string]::IsNullOrWhiteSpace([string]$parsed.message)) {
                $errMsg = ([string]$parsed.message).Trim()
            } elseif (-not [string]::IsNullOrWhiteSpace($stdErrText)) {
                $errMsg = $stdErrText
            } else {
                $errMsg = "Forward-only ancestry verification failed (ExitCode=$($res.ExitCode))."
            }
            throw "${errCode}: ${errMsg}${diagSuffix}"
        }
        $parsed | Add-Member -NotePropertyName "verifierRuntimeDir" -NotePropertyValue $runtimeDir -Force
        $parsed | Add-Member -NotePropertyName "verifierRuntimeSource" -NotePropertyValue $verRtSource -Force
        $parsed | Add-Member -NotePropertyName "verifierExitCode" -NotePropertyValue ([int]$res.ExitCode) -Force
        return $parsed
    } finally {
        Pop-Location
    }
}

function Get-SamAttNodeTempRoot {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or -not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) {
        throw "NODE_NOT_FOUND: Cannot query os.tmpdir() because Node.js executable '$NodeExe' does not exist."
    }
    $nodeDir = Split-Path -Parent $NodeExe
    $tmpRes = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments @("-e", "process.stdout.write(require('path').resolve(require('os').tmpdir()))") -WorkingDirectory $nodeDir -FailureCode "NODE_TMPDIR_QUERY_FAILED"
    $rawTmp = ($tmpRes.StdOut | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($rawTmp)) {
        throw "NODE_TMPDIR_EMPTY: Node.js os.tmpdir() returned an empty path."
    }
    $resolvedTmp = [System.IO.Path]::GetFullPath($rawTmp).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $resolvedTmp -PathType Container)) {
        New-Item -ItemType Directory -Path $resolvedTmp -Force | Out-Null
    }
    return $resolvedTmp
}

function Test-SamAttPathWithinBaseDir {
    param(
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [Parameter(Mandatory = $true)][string]$CandidatePath
    )
    if ([string]::IsNullOrWhiteSpace($BaseDir) -or [string]::IsNullOrWhiteSpace($CandidatePath)) {
        return $false
    }
    $isWin = Test-SamAttIsWindowsPlatform
    $cmp = if ($isWin) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    $canonBase = Resolve-SamAttCanonicalLongPath -Path $BaseDir
    $canonCandidate = Resolve-SamAttCanonicalLongPath -Path $CandidatePath
    if (($isWin -and $canonBase.Length -gt 3) -or ((-not $isWin) -and $canonBase.Length -gt 1)) {
        $canonBase = $canonBase.TrimEnd('\', '/')
    }
    if (($isWin -and $canonCandidate.Length -gt 3) -or ((-not $isWin) -and $canonCandidate.Length -gt 1)) {
        $canonCandidate = $canonCandidate.TrimEnd('\', '/')
    }
    if ([string]::Equals($canonCandidate, $canonBase, $cmp)) {
        return $true
    }
    $sep = [System.IO.Path]::DirectorySeparatorChar
    $basePrefix = if ($canonBase.EndsWith([string]$sep)) { $canonBase } else { $canonBase + $sep }
    return $canonCandidate.StartsWith($basePrefix, $cmp)
}

function Get-SamAttTempContractDiagnostics {
    param(
        [string]$NodeExe = "",
        [string]$RequestedTempDir = "",
        [string]$SandboxRoot = "",
        [string]$EnvFilePath = "",
        [string]$SqlitePath = "",
        [string]$NodeEnvValue = ""
    )
    $isWin = Test-SamAttIsWindowsPlatform
    $cmp = if ($isWin) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }

    $rawDotNetTemp = [System.IO.Path]::GetTempPath()
    $canonDotNetTemp = Resolve-SamAttCanonicalLongPath -Path $rawDotNetTemp
    if (($isWin -and $canonDotNetTemp.Length -gt 3) -or ((-not $isWin) -and $canonDotNetTemp.Length -gt 1)) {
        $canonDotNetTemp = $canonDotNetTemp.TrimEnd('\', '/')
    }

    $envTempRaw = if ($null -ne $env:TEMP) { [string]$env:TEMP } else { "" }
    $envTmpRaw = if ($null -ne $env:TMP) { [string]$env:TMP } else { "" }
    $canonEnvTemp = ""
    $canonEnvTmp = ""
    if (-not [string]::IsNullOrWhiteSpace($envTempRaw)) {
        try {
            $canonEnvTemp = Resolve-SamAttCanonicalLongPath -Path $envTempRaw
            if (($isWin -and $canonEnvTemp.Length -gt 3) -or ((-not $isWin) -and $canonEnvTemp.Length -gt 1)) {
                $canonEnvTemp = $canonEnvTemp.TrimEnd('\', '/')
            }
        } catch {}
    }
    if (-not [string]::IsNullOrWhiteSpace($envTmpRaw)) {
        try {
            $canonEnvTmp = Resolve-SamAttCanonicalLongPath -Path $envTmpRaw
            if (($isWin -and $canonEnvTmp.Length -gt 3) -or ((-not $isWin) -and $canonEnvTmp.Length -gt 1)) {
                $canonEnvTmp = $canonEnvTmp.TrimEnd('\', '/')
            }
        } catch {}
    }
    $tempTmpAligned = $true
    if (-not [string]::IsNullOrWhiteSpace($canonEnvTemp) -and (-not [string]::IsNullOrWhiteSpace($canonEnvTmp))) {
        $tempTmpAligned = [string]::Equals($canonEnvTemp, $canonEnvTmp, $cmp)
    }

    $runnerTempRaw = if ($null -ne $env:RUNNER_TEMP) { [string]$env:RUNNER_TEMP } else { "" }
    $ghaRunnerTempRaw = if ($null -ne $env:SAM_ATT_GHA_RUNNER_TEMP) { [string]$env:SAM_ATT_GHA_RUNNER_TEMP } else { "" }

    $nodeOsTmpdir = ""
    if (-not [string]::IsNullOrWhiteSpace($NodeExe) -and (Test-Path -LiteralPath $NodeExe -PathType Leaf)) {
        $rawNodeTmp = Get-SamAttNodeTempRoot -NodeExe $NodeExe
        $nodeOsTmpdir = Resolve-SamAttCanonicalLongPath -Path $rawNodeTmp
        if (($isWin -and $nodeOsTmpdir.Length -gt 3) -or ((-not $isWin) -and $nodeOsTmpdir.Length -gt 1)) {
            $nodeOsTmpdir = $nodeOsTmpdir.TrimEnd('\', '/')
        }
    }

    $authoritativeOsTempRoot = if (-not [string]::IsNullOrWhiteSpace($nodeOsTmpdir)) { $nodeOsTmpdir } else { $canonDotNetTemp }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $authoritativeOsTempRoot -FailureCode "UNSAFE_AUTHORITATIVE_TEMP_ROOT"
    $osTempMismatch = $false
    if (-not [string]::IsNullOrWhiteSpace($nodeOsTmpdir)) {
        $osTempMismatch = -not [string]::Equals($nodeOsTmpdir, $canonDotNetTemp, $cmp)
    }

    $canonReqTemp = ""
    $reqWithinAuth = $false
    if (-not [string]::IsNullOrWhiteSpace($RequestedTempDir)) {
        try {
            $canonReqTemp = Resolve-SamAttCanonicalLongPath -Path $RequestedTempDir
            if (($isWin -and $canonReqTemp.Length -gt 3) -or ((-not $isWin) -and $canonReqTemp.Length -gt 1)) {
                $canonReqTemp = $canonReqTemp.TrimEnd('\', '/')
            }
            $reqWithinAuth = Test-SamAttPathWithinBaseDir -BaseDir $authoritativeOsTempRoot -CandidatePath $canonReqTemp
        } catch {}
    }

    $canonSandbox = ""
    $sandboxWithinAuth = $false
    if (-not [string]::IsNullOrWhiteSpace($SandboxRoot)) {
        try {
            $canonSandbox = Resolve-SamAttCanonicalLongPath -Path $SandboxRoot
            if (($isWin -and $canonSandbox.Length -gt 3) -or ((-not $isWin) -and $canonSandbox.Length -gt 1)) {
                $canonSandbox = $canonSandbox.TrimEnd('\', '/')
            }
            $sandboxWithinAuth = Test-SamAttPathWithinBaseDir -BaseDir $authoritativeOsTempRoot -CandidatePath $canonSandbox
        } catch {}
    }

    $canonEnvFile = ""
    $envFileWithinAuth = $false
    if (-not [string]::IsNullOrWhiteSpace($EnvFilePath)) {
        try {
            $canonEnvFile = Resolve-SamAttCanonicalLongPath -Path $EnvFilePath
            $envFileWithinAuth = Test-SamAttPathWithinBaseDir -BaseDir $authoritativeOsTempRoot -CandidatePath $canonEnvFile
        } catch {}
    }

    $canonSqlite = ""
    $sqliteWithinAuth = $false
    if (-not [string]::IsNullOrWhiteSpace($SqlitePath)) {
        try {
            $canonSqlite = Resolve-SamAttCanonicalLongPath -Path $SqlitePath
            $sqliteWithinAuth = Test-SamAttPathWithinBaseDir -BaseDir $authoritativeOsTempRoot -CandidatePath $canonSqlite
        } catch {}
    }

    $summaryParts = New-Object 'System.Collections.Generic.List[string]'
    [void]$summaryParts.Add(("AuthoritativeOsTempRoot='{0}'" -f $authoritativeOsTempRoot))
    [void]$summaryParts.Add(("DotNetGetTempPath='{0}'" -f $canonDotNetTemp))
    if (-not [string]::IsNullOrWhiteSpace($nodeOsTmpdir)) {
        [void]$summaryParts.Add(("NodeOsTmpdir='{0}'" -f $nodeOsTmpdir))
    }
    [void]$summaryParts.Add(("EnvTemp='{0}'" -f $envTempRaw))
    [void]$summaryParts.Add(("EnvTmp='{0}'" -f $envTmpRaw))
    [void]$summaryParts.Add(("TempTmpAligned={0}" -f $tempTmpAligned))
    if (-not [string]::IsNullOrWhiteSpace($runnerTempRaw)) {
        [void]$summaryParts.Add(("RunnerTemp='{0}'" -f $runnerTempRaw))
    }
    if (-not [string]::IsNullOrWhiteSpace($ghaRunnerTempRaw)) {
        [void]$summaryParts.Add(("GhaRunnerTemp='{0}'" -f $ghaRunnerTempRaw))
    }
    if (-not [string]::IsNullOrWhiteSpace($RequestedTempDir)) {
        [void]$summaryParts.Add(("RequestedTempDir='{0}'(WithinOsTemp={1})" -f $canonReqTemp, $reqWithinAuth))
    }
    if (-not [string]::IsNullOrWhiteSpace($SandboxRoot)) {
        [void]$summaryParts.Add(("SandboxRoot='{0}'(WithinOsTemp={1})" -f $canonSandbox, $sandboxWithinAuth))
    }
    if (-not [string]::IsNullOrWhiteSpace($EnvFilePath)) {
        [void]$summaryParts.Add(("ResolvedSamAttEnvPath='{0}'(WithinOsTemp={1})" -f $canonEnvFile, $envFileWithinAuth))
    }
    if (-not [string]::IsNullOrWhiteSpace($SqlitePath)) {
        [void]$summaryParts.Add(("ResolvedSamAttSqlitePath='{0}'(WithinOsTemp={1})" -f $canonSqlite, $sqliteWithinAuth))
    }
    if (-not [string]::IsNullOrWhiteSpace($NodeEnvValue)) {
        [void]$summaryParts.Add(("NODE_ENV='{0}'" -f $NodeEnvValue))
    }

    return [PSCustomObject]@{
        RawDotNetTempPath                     = $rawDotNetTemp
        CanonicalDotNetTempRoot               = $canonDotNetTemp
        EnvTemp                               = $envTempRaw
        CanonicalEnvTemp                      = $canonEnvTemp
        EnvTmp                                = $envTmpRaw
        CanonicalEnvTmp                       = $canonEnvTmp
        TempTmpAligned                        = $tempTmpAligned
        RunnerTemp                            = $runnerTempRaw
        GhaRunnerTemp                         = $ghaRunnerTempRaw
        NodeOsTmpdir                          = $nodeOsTmpdir
        AuthoritativeOsTempRoot               = $authoritativeOsTempRoot
        OsTempMismatch                        = $osTempMismatch
        RequestedTempDir                      = $RequestedTempDir
        CanonicalRequestedTempDir             = $canonReqTemp
        RequestedTempWithinAuthoritativeOsTemp = $reqWithinAuth
        SandboxRoot                           = $SandboxRoot
        CanonicalSandboxRoot                  = $canonSandbox
        SandboxWithinAuthoritativeOsTemp      = $sandboxWithinAuth
        EnvFilePath                           = $EnvFilePath
        CanonicalEnvFilePath                  = $canonEnvFile
        EnvFileWithinAuthoritativeOsTemp      = $envFileWithinAuth
        SqlitePath                            = $SqlitePath
        CanonicalSqlitePath                   = $canonSqlite
        SqliteWithinAuthoritativeOsTemp       = $sqliteWithinAuth
        NodeEnvValue                          = $NodeEnvValue
        FormattedSummary                      = ($summaryParts -join "; ")
    }
}

function Write-SamAttTempContractDiagnostics {
    param(
        [Parameter(Mandatory = $true)]$Diagnostics,
        [string]$Context = "TempContract"
    )
    if (-not (Test-SamAttJsonStdoutSuppressed)) {
        $safeLine = Protect-SamAttDryRunDiagnosticText -Text ([string]$Diagnostics.FormattedSummary) -MaxLength 0
        Write-Host ("[TEMP-CONTRACT-DIAG][{0}] {1}" -f $Context, $safeLine) -ForegroundColor DarkCyan
    }
}

function Resolve-SamAttAuthoritativeSandboxRoot {
    param(
        [string]$RequestedTempDir = "",
        [string]$NodeExe = "",
        [string]$SandboxPrefix = "",
        [switch]$RequireRequestedWithinOsTemp,
        [string]$FailureCode = "TEMP_SANDBOX_CONTRACT_FAILED"
    )
    $isWin = Test-SamAttIsWindowsPlatform
    $diag = Get-SamAttTempContractDiagnostics -NodeExe $NodeExe -RequestedTempDir $RequestedTempDir
    $authOsTemp = $diag.AuthoritativeOsTempRoot
    if (-not (Test-Path -LiteralPath $authOsTemp -PathType Container)) {
        New-Item -ItemType Directory -Path $authOsTemp -Force | Out-Null
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $authOsTemp -FailureCode "${FailureCode}_REPARSE_POINT"

    $sandboxBaseRoot = $authOsTemp
    $canonReq = ""
    $reqWithinAuth = $true
    $redirected = $false
    $resolutionMode = "AUTHORITATIVE_OS_TEMP"

    if (-not [string]::IsNullOrWhiteSpace($RequestedTempDir)) {
        if ($RequestedTempDir -match '(?:^|[\\/])\.\.(?:$|[\\/])') {
            throw "${FailureCode}_TRAVERSAL: RequestedTempDir '$RequestedTempDir' must not contain relative '..' traversal segments."
        }
        $reqFull = [System.IO.Path]::GetFullPath($RequestedTempDir)
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $reqFull -FailureCode "${FailureCode}_REPARSE_POINT"
        $canonReq = Resolve-SamAttCanonicalLongPath -Path $reqFull
        if (($isWin -and $canonReq.Length -gt 3) -or ((-not $isWin) -and $canonReq.Length -gt 1)) {
            $canonReq = $canonReq.TrimEnd('\', '/')
        }
        $reqWithinAuth = Test-SamAttPathWithinBaseDir -BaseDir $authOsTemp -CandidatePath $canonReq
        if ($reqWithinAuth) {
            $sandboxBaseRoot = $canonReq
            $resolutionMode = "REQUESTED_WITHIN_OS_TEMP"
        } else {
            if ($RequireRequestedWithinOsTemp) {
                throw "${FailureCode}_OUTSIDE_OS_TEMP: RequestedTempDir '$canonReq' must reside inside authoritative OS temp root '$authOsTemp'."
            }
            $redirected = $true
            $sandboxBaseRoot = $authOsTemp
            $resolutionMode = "REDIRECTED_TO_AUTHORITATIVE_OS_TEMP"
            if (-not (Test-SamAttJsonStdoutSuppressed)) {
                Write-Host ("[TEMP-CONTRACT-WARN] RequestedTempDir '{0}' resides outside authoritative OS temp root '{1}'; anchoring isolated Node/SQLite sandbox inside '{1}'." -f $canonReq, $authOsTemp) -ForegroundColor Yellow
            }
        }
    }

    if (-not (Test-Path -LiteralPath $sandboxBaseRoot -PathType Container)) {
        New-Item -ItemType Directory -Path $sandboxBaseRoot -Force | Out-Null
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $sandboxBaseRoot -FailureCode "${FailureCode}_REPARSE_POINT"
    if (-not (Test-SamAttPathWithinBaseDir -BaseDir $authOsTemp -CandidatePath $sandboxBaseRoot)) {
        throw "${FailureCode}_UNSAFE_SANDBOX_BASE: Resolved sandbox base '$sandboxBaseRoot' escaped authoritative OS temp root '$authOsTemp'."
    }

    $sandboxDir = $sandboxBaseRoot
    if (-not [string]::IsNullOrWhiteSpace($SandboxPrefix)) {
        $safePrefix = ($SandboxPrefix -replace '[^a-zA-Z0-9._-]', '_')
        if ([string]::IsNullOrWhiteSpace($safePrefix)) { $safePrefix = "sam_att_sandbox" }
        $rawSandboxDir = Join-Path $sandboxBaseRoot ($safePrefix + "_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
        New-Item -ItemType Directory -Path $rawSandboxDir -Force | Out-Null
        Assert-SamAttPathNoReparsePointHierarchy -TargetPath $rawSandboxDir -FailureCode "${FailureCode}_REPARSE_POINT"
        $sandboxDir = Resolve-SamAttCanonicalLongPath -Path $rawSandboxDir
        if (($isWin -and $sandboxDir.Length -gt 3) -or ((-not $isWin) -and $sandboxDir.Length -gt 1)) {
            $sandboxDir = $sandboxDir.TrimEnd('\', '/')
        }
        if (-not (Test-SamAttPathWithinBaseDir -BaseDir $authOsTemp -CandidatePath $sandboxDir)) {
            throw "${FailureCode}_UNSAFE_SANDBOX_DIR: Created sandbox directory '$sandboxDir' escaped authoritative OS temp root '$authOsTemp'."
        }
    }

    return [PSCustomObject]@{
        AuthoritativeOsTempRoot              = $authOsTemp
        DotNetTempRoot                       = $diag.CanonicalDotNetTempRoot
        NodeTempRoot                         = $diag.NodeOsTmpdir
        RequestedTempDir                     = $RequestedTempDir
        CanonicalRequestedTempDir            = $canonReq
        RequestedWithinAuthoritativeOsTemp   = $reqWithinAuth
        RedirectedFromOutsideTemp            = $redirected
        ResolutionMode                       = $resolutionMode
        SandboxBaseRoot                      = $sandboxBaseRoot
        SandboxDir                           = $sandboxDir
    }
}

function Test-SamAttIsWindowsPlatform {
    if ($PSVersionTable.PSVersion.Major -le 5) { return $true }
    if ($env:OS -eq "Windows_NT") { return $true }
    return ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
}

function Resolve-SamAttDistinctEnvVarNames {
    param(
        [Parameter(Mandatory = $true)][string[]]$Names
    )
    $comparer = if (Test-SamAttIsWindowsPlatform) {
        [System.StringComparer]::OrdinalIgnoreCase
    } else {
        [System.StringComparer]::Ordinal
    }
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ($comparer)
    $distinct = New-Object 'System.Collections.Generic.List[string]'
    foreach ($rawName in $Names) {
        if ([string]::IsNullOrWhiteSpace($rawName)) { continue }
        $trimmed = $rawName.Trim()
        if ($seen.Add($trimmed)) {
            [void]$distinct.Add($trimmed)
        }
    }
    return $distinct.ToArray()
}

function Save-SamAttProcessEnvSnapshot {
    param(
        [Parameter(Mandatory = $true)][string[]]$Names
    )
    $comparer = if (Test-SamAttIsWindowsPlatform) {
        [System.StringComparer]::OrdinalIgnoreCase
    } else {
        [System.StringComparer]::Ordinal
    }
    $rawEnvDict = [System.Environment]::GetEnvironmentVariables("Process")
    $existingKeys = New-Object 'System.Collections.Generic.Dictionary[string,string]' ($comparer)
    foreach ($entryKey in $rawEnvDict.Keys) {
        $kStr = [string]$entryKey
        if (-not $existingKeys.ContainsKey($kStr)) {
            $existingKeys[$kStr] = $kStr
        }
    }

    $distinctNames = Resolve-SamAttDistinctEnvVarNames -Names $Names
    $items = New-Object 'System.Collections.Generic.List[object]'
    foreach ($varName in $distinctNames) {
        $actualName = if ($existingKeys.ContainsKey($varName)) { $existingKeys[$varName] } else { $varName }
        $curVal = [System.Environment]::GetEnvironmentVariable($actualName, "Process")
        $wasPresent = ($null -ne $curVal) -or ($existingKeys.ContainsKey($varName))
        [void]$items.Add([PSCustomObject]@{
            Name       = $actualName
            WasPresent = $wasPresent
            Value      = $curVal
        })
    }

    return [PSCustomObject]@{
        Items    = $items.ToArray()
        Restored = $false
    }
}

function Restore-SamAttProcessEnvSnapshot {
    param(
        $Snapshot
    )
    if ($null -eq $Snapshot) { return }
    if ($Snapshot.Restored) { return }
    if ($null -ne $Snapshot.Items) {
        foreach ($entry in $Snapshot.Items) {
            if ($null -eq $entry -or [string]::IsNullOrWhiteSpace([string]$entry.Name)) { continue }
            $targetName = [string]$entry.Name
            if ($entry.WasPresent) {
                [System.Environment]::SetEnvironmentVariable($targetName, $null, "Process")
                [System.Environment]::SetEnvironmentVariable($targetName, [string]$entry.Value, "Process")
            } else {
                [System.Environment]::SetEnvironmentVariable($targetName, $null, "Process")
            }
        }
    }
    $Snapshot.Restored = $true
}

function Get-SamAttTestSandboxEnvVarNames {
    $rawVars = @(
        "NODE_ENV",
        "SAM_ATT_TEST_ISOLATION",
        "SAM_ATT_DB_ENGINE",
        "SAM_ATT_DATA_MODE",
        "SAM_ATT_DB_HOST",
        "SAM_ATT_DB_PORT",
        "SAM_ATT_DB_NAME",
        "SAM_ATT_DB_USER",
        "SAM_ATT_DB_PASSWORD",
        "SAM_ATT_SQLITE_PATH",
        "SAM_ATT_ENV_PATH",
        "JWT_SECRET",
        "SAM_ATT_ANCESTRY_PROOF_SECRET",
        "SCANNER_INGEST_SHARED_TOKEN",
        "SAM_ATT_ROOT",
        "SAM_ATT_APP_DIR",
        "SAM_ATT_CONFIG_DIR",
        "SAM_ATT_LOGS_DIR",
        "SAM_ATT_SERVICE_DIR",
        "SAM_ATT_CERTS_DIR",
        "SAM_ATT_TOOLS_DIR",
        "SAM_ATT_BACKUP_DIR",
        "SAM_ATT_DEPLOYMENTS_DIR",
        "SAM_ATT_DEPLOY_ROOT_DIR",
        "TLS_CERT_PATH",
        "TLS_KEY_PATH",
        "HOSOFFICE_DB_HOST",
        "HOSOFFICE_DB_PORT",
        "HOSOFFICE_DB_NAME",
        "HOSOFFICE_DB_USER",
        "HOSOFFICE_DB_PASSWORD",
        "HOSOFFICE_HR_PERSON_TABLE",
        "HOSOFFICE_PUSH_WRITE_USER",
        "HOSOFFICE_PUSH_WRITE_PASSWORD",
        "HOSOFFICE_LIVE_PUSH_ENABLED",
        "HOSOFFICE_PUSH_TARGET_TABLE",
        "SCANNER_MYSQL_CONNECTION_STRING",
        "SCANNER_SYNC_ENABLED",
        "SCANNER_AUTO_SCHEDULER_ENABLED",
        "SAM_ATT_AUTO_MIGRATE",
        "SAM_ATT_WEB_UPDATE_ENABLED",
        "SAM_ATT_APPROVED_RELEASES_FILE",
        "SAM_ATT_RELEASE_MANIFEST_PATH",
        "SAM_ATT_DEPLOY_REQUESTS_DIR",
        "SAM_ATT_DEPLOY_JOBS_DIR",
        "SAM_ATT_DEPLOY_LOCK_FILE",
        "SAM_ATT_DEPLOY_SNAPSHOT_DIR",
        "SAM_ATT_COMMIT_SHA",
        "SAM_ATT_INSTALLED_COMMIT",
        "GITHUB_TOKEN",
        "npm_config_omit"
    )
    if (-not (Test-SamAttIsWindowsPlatform)) {
        $rawVars += "NPM_CONFIG_OMIT"
    }
    return (Resolve-SamAttDistinctEnvVarNames -Names $rawVars)
}

function Remove-SamAttSandboxTempDirectorySafe {
    param(
        [string]$SandboxDir,
        [string]$NodeTempRoot,
        [string]$MarkerFile
    )
    if ([string]::IsNullOrWhiteSpace($SandboxDir) -or [string]::IsNullOrWhiteSpace($NodeTempRoot) -or [string]::IsNullOrWhiteSpace($MarkerFile)) {
        return
    }
    $tmpPrefix = $NodeTempRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $resolvedDir = [System.IO.Path]::GetFullPath($SandboxDir)
    if ($resolvedDir.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $MarkerFile -PathType Leaf)) {
        Remove-Item -LiteralPath $resolvedDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function New-SamAttIsolatedTestSandbox {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [string]$Prefix = "sam_att_test_sandbox",
        [scriptblock]$PreReturnValidationHook = $null
    )
    # Phase 1: Capture ALL original environment variable values BEFORE any filesystem or environment mutation
    $managedVarNames = Get-SamAttTestSandboxEnvVarNames
    $envSnapshot = Save-SamAttProcessEnvSnapshot -Names $managedVarNames

    $nodeTmpRoot = Get-SamAttNodeTempRoot -NodeExe $NodeExe
    $tmpPrefix   = $nodeTmpRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $safePrefix  = ($Prefix -replace '[^a-zA-Z0-9._-]', '_')
    if ([string]::IsNullOrWhiteSpace($safePrefix)) { $safePrefix = "sam_att_test_sandbox" }
    $runId       = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmssfff") + "_" + $PID + "_" + ([Guid]::NewGuid().ToString("N").Substring(0, 8))
    $sandboxDir  = [System.IO.Path]::GetFullPath((Join-Path $nodeTmpRoot ("{0}_{1}" -f $safePrefix, $runId)))
    if (-not $sandboxDir.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "UNSAFE_TEST_SANDBOX_PATH: Resolved test sandbox dir '$sandboxDir' escapes os.tmpdir() '$nodeTmpRoot'."
    }

    $markerFile    = Join-Path $sandboxDir ".sam-att-test-sandbox"
    $sandboxSqlite = [System.IO.Path]::GetFullPath((Join-Path $sandboxDir "sandbox.sqlite"))
    $sandboxEnv    = [System.IO.Path]::GetFullPath((Join-Path $sandboxDir ".env"))
    $dirCreated    = $false

    try {
        # Phase 2: Create confined temporary sandbox directory, marker & ephemeral .env inside os.tmpdir()
        New-Item -ItemType Directory -Path $sandboxDir -Force | Out-Null
        $dirCreated = $true

        if (-not $sandboxEnv.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or -not $sandboxSqlite.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "UNSAFE_TEST_ENV_PATH: Sandbox files must reside inside os.tmpdir() '$nodeTmpRoot'."
        }

        [System.IO.File]::WriteAllText($markerFile, "SAM_ATT_TEST_SANDBOX=$runId`r`n", [System.Text.UTF8Encoding]::new($false))

        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $jwtBytes = New-Object byte[] 32
            $rng.GetBytes($jwtBytes)
            $ephemeralJwt = ([System.BitConverter]::ToString($jwtBytes)).Replace("-", "").ToLowerInvariant()
            $scanBytes = New-Object byte[] 24
            $rng.GetBytes($scanBytes)
            $ephemeralScanner = ([System.BitConverter]::ToString($scanBytes)).Replace("-", "").ToLowerInvariant()
        } finally {
            $rng.Dispose()
        }

        $envBody = @(
            "NODE_ENV=test",
            "SAM_ATT_TEST_ISOLATION=true",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_DB_HOST=127.0.0.1",
            "SAM_ATT_SQLITE_PATH=$sandboxSqlite",
            "JWT_SECRET=$ephemeralJwt",
            "SCANNER_INGEST_SHARED_TOKEN=$ephemeralScanner",
            "SAM_ATT_WEB_UPDATE_ENABLED=false",
            "SAM_ATT_AUTO_MIGRATE=false"
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($sandboxEnv, ($envBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))

        # Phase 3: Scrub managed variables & apply strict sandbox configuration (after snapshot is finalized)
        foreach ($entry in $envSnapshot.Items) {
            [System.Environment]::SetEnvironmentVariable([string]$entry.Name, $null, "Process")
        }

        [System.Environment]::SetEnvironmentVariable("NODE_ENV", "test", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_TEST_ISOLATION", "true", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_ENGINE", "sqlite_sandbox", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_DATA_MODE", "REAL", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_DB_HOST", "127.0.0.1", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_SQLITE_PATH", $sandboxSqlite, "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_ENV_PATH", $sandboxEnv, "Process")
        [System.Environment]::SetEnvironmentVariable("JWT_SECRET", $ephemeralJwt, "Process")
        [System.Environment]::SetEnvironmentVariable("SCANNER_INGEST_SHARED_TOKEN", $ephemeralScanner, "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_WEB_UPDATE_ENABLED", "false", "Process")
        [System.Environment]::SetEnvironmentVariable("SAM_ATT_AUTO_MIGRATE", "false", "Process")

        if ($null -ne $PreReturnValidationHook) {
            & $PreReturnValidationHook
        }

        return [PSCustomObject]@{
            NodeTempRoot  = $nodeTmpRoot
            SandboxDir    = $sandboxDir
            MarkerFile    = $markerFile
            SandboxEnv    = $sandboxEnv
            SandboxSqlite = $sandboxSqlite
            EnvSnapshot   = $envSnapshot
            Closed        = $false
        }
    } catch {
        try {
            Restore-SamAttProcessEnvSnapshot -Snapshot $envSnapshot
        } finally {
            if ($dirCreated) {
                Remove-SamAttSandboxTempDirectorySafe -SandboxDir $sandboxDir -NodeTempRoot $nodeTmpRoot -MarkerFile $markerFile
            }
        }
        throw
    }
}

function Close-SamAttIsolatedTestSandbox {
    param(
        $Sandbox
    )
    if ($null -eq $Sandbox) { return }
    if ($Sandbox.Closed) { return }
    try {
        Restore-SamAttProcessEnvSnapshot -Snapshot $Sandbox.EnvSnapshot
    } finally {
        try {
            Remove-SamAttSandboxTempDirectorySafe -SandboxDir ([string]$Sandbox.SandboxDir) -NodeTempRoot ([string]$Sandbox.NodeTempRoot) -MarkerFile ([string]$Sandbox.MarkerFile)
        } finally {
            $Sandbox.Closed = $true
        }
    }
}

function Resolve-SamAttPrincipalSecurityIdentifier {
    param(
        [Parameter(Mandatory = $true)][string]$AccountName,
        [hashtable]$CustomSidMap = $null
    )
    if ([string]::IsNullOrWhiteSpace($AccountName)) {
        throw "INVALID_PRINCIPAL_ACCOUNT: AccountName cannot be empty."
    }
    $trimmed = $AccountName.Trim()

    if ($trimmed -match '^S-1-\d+(?:-\d+)*$') {
        $sidObj = New-Object System.Security.Principal.SecurityIdentifier($trimmed)
        $ntName = $trimmed
        if (Test-SamAttIsWindowsPlatform) {
            try {
                $ntName = [string]($sidObj.Translate([System.Security.Principal.NTAccount])).Value
            } catch {}
        }
        return [PSCustomObject]@{
            AccountName        = $trimmed
            SidValue           = $sidObj.Value
            SecurityIdentifier = $sidObj
            CanonicalNtAccount = $ntName
            WellKnownRole      = "SID"
            ResolutionSource   = "DirectSid"
        }
    }

    if ($null -ne $CustomSidMap) {
        foreach ($mapKey in $CustomSidMap.Keys) {
            if ([string]::Equals(([string]$mapKey).Trim(), $trimmed, [System.StringComparison]::OrdinalIgnoreCase)) {
                $mappedSidStr = ([string]$CustomSidMap[$mapKey]).Trim()
                $sidObj = New-Object System.Security.Principal.SecurityIdentifier($mappedSidStr)
                return [PSCustomObject]@{
                    AccountName        = $trimmed
                    SidValue           = $sidObj.Value
                    SecurityIdentifier = $sidObj
                    CanonicalNtAccount = $trimmed
                    WellKnownRole      = "CustomMap"
                    ResolutionSource   = "CustomSidMap"
                }
            }
        }
    }

    $wellKnownSpec = $null
    if ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?(?:SYSTEM|LocalSystem)$') {
        $wellKnownSpec = @{ Sid = "S-1-5-18"; Role = "LocalSystem" }
    } elseif ($trimmed -match '^(?i)(?:BUILTIN\\)?Administrators$') {
        $wellKnownSpec = @{ Sid = "S-1-5-32-544"; Role = "Administrators" }
    } elseif ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?(?:NetworkService|Network Service)$') {
        $wellKnownSpec = @{ Sid = "S-1-5-20"; Role = "NetworkService" }
    } elseif ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?(?:LocalService|Local Service)$') {
        $wellKnownSpec = @{ Sid = "S-1-5-19"; Role = "LocalService" }
    } elseif ($trimmed -match '^(?i)Everyone$') {
        $wellKnownSpec = @{ Sid = "S-1-1-0"; Role = "Everyone" }
    } elseif ($trimmed -match '^(?i)(?:BUILTIN\\)?Users$') {
        $wellKnownSpec = @{ Sid = "S-1-5-32-545"; Role = "Users" }
    } elseif ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?Authenticated Users$') {
        $wellKnownSpec = @{ Sid = "S-1-5-11"; Role = "AuthenticatedUsers" }
    }

    if ($null -ne $wellKnownSpec) {
        $sidObj = New-Object System.Security.Principal.SecurityIdentifier($wellKnownSpec.Sid)
        $ntName = $trimmed
        if (Test-SamAttIsWindowsPlatform) {
            try {
                $ntName = [string]($sidObj.Translate([System.Security.Principal.NTAccount])).Value
            } catch {}
        }
        return [PSCustomObject]@{
            AccountName        = $trimmed
            SidValue           = $sidObj.Value
            SecurityIdentifier = $sidObj
            CanonicalNtAccount = $ntName
            WellKnownRole      = $wellKnownSpec.Role
            ResolutionSource   = "WellKnownSid"
        }
    }

    if (Test-SamAttIsWindowsPlatform) {
        $candidateNtName = $trimmed
        if ($candidateNtName -match '^\.\\(.+)$' -and -not [string]::IsNullOrWhiteSpace($env:COMPUTERNAME)) {
            $candidateNtName = "$($env:COMPUTERNAME)\$($Matches[1])"
        }
        try {
            $ntAcct = New-Object System.Security.Principal.NTAccount($candidateNtName)
            $sidObj = $ntAcct.Translate([System.Security.Principal.SecurityIdentifier])
            return [PSCustomObject]@{
                AccountName        = $trimmed
                SidValue           = $sidObj.Value
                SecurityIdentifier = $sidObj
                CanonicalNtAccount = $candidateNtName
                WellKnownRole      = "Custom"
                ResolutionSource   = "WindowsLsaTranslate"
            }
        } catch {
            throw "SERVICE_ACCOUNT_SID_RESOLUTION_FAILED: Cannot translate Windows principal '$trimmed' to a SecurityIdentifier: $($_.Exception.Message)"
        }
    }

    throw "SERVICE_ACCOUNT_SID_RESOLUTION_FAILED: Non-well-known account '$trimmed' cannot be translated to a Windows SecurityIdentifier outside Windows without CustomSidMap."
}

function Test-SamAttDirectoryAccessRulesCompliant {
    param(
        [string]$DirectoryPath = "",
        $DirectorySecurity = $null,
        $AccessRules = $null,
        [Parameter(Mandatory = $true)][string]$ServiceSid,
        [ValidateSet("ReadExecute", "Modify")]
        [string]$RequiredServiceAccess = "Modify",
        [bool]$RequireInheritanceToChildren = $true,
        [hashtable]$CustomSidMap = $null,
        [string]$FailureCode = "STATE_DIR_ACL_VERIFICATION_FAILED"
    )
    $resolvedServiceSid = (Resolve-SamAttPrincipalSecurityIdentifier -AccountName $ServiceSid -CustomSidMap $CustomSidMap).SidValue
    $targetLabel = if (-not [string]::IsNullOrWhiteSpace($DirectoryPath)) { $DirectoryPath } else { "DirectorySecurity" }

    $rulesToInspect = @()
    if ($null -ne $AccessRules) {
        $rulesToInspect = @($AccessRules)
    } elseif ($null -ne $DirectorySecurity) {
        $rulesToInspect = @($DirectorySecurity.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    } elseif (-not [string]::IsNullOrWhiteSpace($DirectoryPath)) {
        $dirSec = [System.IO.Directory]::GetAccessControl($DirectoryPath, [System.Security.AccessControl.AccessControlSections]::Access)
        $rulesToInspect = @($dirSec.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    } else {
        throw "${FailureCode}: Test-SamAttDirectoryAccessRulesCompliant requires DirectoryPath, DirectorySecurity, or AccessRules."
    }

    $requiredAdminMask = [int][System.Security.AccessControl.FileSystemRights]::FullControl
    $requiredServiceMask = if ($RequiredServiceAccess -eq "Modify") {
        [int](
            [System.Security.AccessControl.FileSystemRights]::ReadData -bor
            [System.Security.AccessControl.FileSystemRights]::WriteData -bor
            [System.Security.AccessControl.FileSystemRights]::AppendData -bor
            [System.Security.AccessControl.FileSystemRights]::ExecuteFile -bor
            [System.Security.AccessControl.FileSystemRights]::Delete -bor
            [System.Security.AccessControl.FileSystemRights]::ReadAttributes -bor
            [System.Security.AccessControl.FileSystemRights]::WriteAttributes -bor
            [System.Security.AccessControl.FileSystemRights]::ReadExtendedAttributes -bor
            [System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
            [System.Security.AccessControl.FileSystemRights]::ReadPermissions
        )
    } else {
        [int](
            [System.Security.AccessControl.FileSystemRights]::ReadData -bor
            [System.Security.AccessControl.FileSystemRights]::ExecuteFile -bor
            [System.Security.AccessControl.FileSystemRights]::ReadAttributes -bor
            [System.Security.AccessControl.FileSystemRights]::ReadPermissions
        )
    }
    $broadForbiddenWriteMask = [int](
        [System.Security.AccessControl.FileSystemRights]::WriteData -bor
        [System.Security.AccessControl.FileSystemRights]::AppendData -bor
        [System.Security.AccessControl.FileSystemRights]::WriteAttributes -bor
        [System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
        [System.Security.AccessControl.FileSystemRights]::Delete -bor
        [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
        [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
        [System.Security.AccessControl.FileSystemRights]::TakeOwnership
    )

    $allowDir = @{ "SYSTEM" = 0; "ADMINS" = 0; "SERVICE" = 0 }
    $allowChild = @{ "SYSTEM" = 0; "ADMINS" = 0; "SERVICE" = 0 }
    $denyDir = @{ "SYSTEM" = 0; "ADMINS" = 0; "SERVICE" = 0 }
    $denyChild = @{ "SYSTEM" = 0; "ADMINS" = 0; "SERVICE" = 0 }

    foreach ($rule in $rulesToInspect) {
        if ($null -eq $rule) { continue }
        $ruleSid = ""
        if ($rule.IdentityReference -is [System.Security.Principal.SecurityIdentifier]) {
            $ruleSid = [string]$rule.IdentityReference.Value
        } else {
            $rawId = ([string]$rule.IdentityReference.Value).Trim()
            $ruleSid = (Resolve-SamAttPrincipalSecurityIdentifier -AccountName $rawId -CustomSidMap $CustomSidMap).SidValue
        }

        $rightsMask = [int]$rule.FileSystemRights
        $propFlags = $rule.PropagationFlags
        $inhFlags = $rule.InheritanceFlags
        $appliesToDir = (($propFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0)
        $propagatesToChildren = (
            (($inhFlags -band [System.Security.AccessControl.InheritanceFlags]::ObjectInherit) -ne 0) -and
            (($inhFlags -band [System.Security.AccessControl.InheritanceFlags]::ContainerInherit) -ne 0)
        )

        if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
            if ($ruleSid -in @("S-1-1-0", "S-1-5-32-545", "S-1-5-11", "S-1-5-7") -and (($rightsMask -band $broadForbiddenWriteMask) -ne 0)) {
                throw "${FailureCode}: Broad write permission granted to SID '$ruleSid' ($($rule.FileSystemRights)) on '$targetLabel'."
            }
            $allowTargets = New-Object System.Collections.Generic.List[string]
            if ($ruleSid -eq "S-1-5-18") { [void]$allowTargets.Add("SYSTEM") }
            if ($ruleSid -eq "S-1-5-32-544") { [void]$allowTargets.Add("ADMINS") }
            if ($ruleSid -eq $resolvedServiceSid) { [void]$allowTargets.Add("SERVICE") }
            foreach ($tk in $allowTargets) {
                if ($appliesToDir) { $allowDir[$tk] = ($allowDir[$tk] -bor $rightsMask) }
                if ($propagatesToChildren) { $allowChild[$tk] = ($allowChild[$tk] -bor $rightsMask) }
            }
        } elseif ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Deny) {
            $denyTargets = New-Object System.Collections.Generic.List[string]
            if ($ruleSid -in @("S-1-5-18", "S-1-1-0")) { [void]$denyTargets.Add("SYSTEM") }
            if ($ruleSid -in @("S-1-5-32-544", "S-1-1-0")) { [void]$denyTargets.Add("ADMINS") }
            $serviceBroadDenySids = @($resolvedServiceSid, "S-1-1-0")
            if ($resolvedServiceSid -ne "S-1-5-18") { $serviceBroadDenySids += "S-1-5-11" }
            if ($resolvedServiceSid -match '^S-1-5-21-') { $serviceBroadDenySids += "S-1-5-32-545" }
            if ($ruleSid -in $serviceBroadDenySids) { [void]$denyTargets.Add("SERVICE") }

            foreach ($tk in $denyTargets) {
                if ($appliesToDir) { $denyDir[$tk] = ($denyDir[$tk] -bor $rightsMask) }
                if (($inhFlags -band ([System.Security.AccessControl.InheritanceFlags]::ObjectInherit -bor [System.Security.AccessControl.InheritanceFlags]::ContainerInherit)) -ne 0) {
                    $denyChild[$tk] = ($denyChild[$tk] -bor $rightsMask)
                }
            }
        }
    }

    $denyReasons = New-Object System.Collections.Generic.List[string]
    if ((($denyDir["SYSTEM"] -band $requiredAdminMask) -ne 0) -or ($RequireInheritanceToChildren -and (($denyChild["SYSTEM"] -band $requiredAdminMask) -ne 0))) {
        [void]$denyReasons.Add("SYSTEM(S-1-5-18)")
    }
    if ((($denyDir["ADMINS"] -band $requiredAdminMask) -ne 0) -or ($RequireInheritanceToChildren -and (($denyChild["ADMINS"] -band $requiredAdminMask) -ne 0))) {
        [void]$denyReasons.Add("Administrators(S-1-5-32-544)")
    }
    if ((($denyDir["SERVICE"] -band $requiredServiceMask) -ne 0) -or ($RequireInheritanceToChildren -and (($denyChild["SERVICE"] -band $requiredServiceMask) -ne 0))) {
        [void]$denyReasons.Add("Service($resolvedServiceSid)")
    }
    if ($denyReasons.Count -gt 0) {
        throw "${FailureCode}: Conflicting Deny ACL rule blocks required permissions for $($denyReasons -join ', ') on '$targetLabel'."
    }

    $effDirSystem = ($allowDir["SYSTEM"] -band (-bnot $denyDir["SYSTEM"]))
    $effDirAdmins = ($allowDir["ADMINS"] -band (-bnot $denyDir["ADMINS"]))
    $effDirService = ($allowDir["SERVICE"] -band (-bnot $denyDir["SERVICE"]))

    $effChildSystem = ($allowChild["SYSTEM"] -band (-bnot $denyChild["SYSTEM"]))
    $effChildAdmins = ($allowChild["ADMINS"] -band (-bnot $denyChild["ADMINS"]))
    $effChildService = ($allowChild["SERVICE"] -band (-bnot $denyChild["SERVICE"]))

    $hasSystem = (($effDirSystem -band $requiredAdminMask) -eq $requiredAdminMask) -and ((-not $RequireInheritanceToChildren) -or (($effChildSystem -band $requiredAdminMask) -eq $requiredAdminMask))
    $hasAdmins = (($effDirAdmins -band $requiredAdminMask) -eq $requiredAdminMask) -and ((-not $RequireInheritanceToChildren) -or (($effChildAdmins -band $requiredAdminMask) -eq $requiredAdminMask))
    $hasService = (($effDirService -band $requiredServiceMask) -eq $requiredServiceMask) -and ((-not $RequireInheritanceToChildren) -or (($effChildService -band $requiredServiceMask) -eq $requiredServiceMask))

    if (-not ($hasSystem -and $hasAdmins -and $hasService)) {
        throw "${FailureCode}: Required principals missing or insufficient on '$targetLabel' (System=$hasSystem, Admins=$hasAdmins, Service=$hasService for SID '$resolvedServiceSid')."
    }

    return [PSCustomObject]@{
        Ok                   = $true
        Target               = $targetLabel
        SystemVerified       = $hasSystem
        AdminsVerified       = $hasAdmins
        ServiceVerified      = $hasService
        ServiceSid           = $resolvedServiceSid
        RequiredServiceAccess = $RequiredServiceAccess
        RuleCount            = $rulesToInspect.Count
    }
}

function Resolve-SamAttWindowsServiceAccount {
    param(
        [string]$ServiceName = "SamAttV2Standalone",
        [string]$ExplicitServiceAccount = "",
        [string]$SamAttRoot = ""
    )
    if (-not [string]::IsNullOrWhiteSpace($ExplicitServiceAccount)) {
        return $ExplicitServiceAccount.Trim()
    }
    if (Test-SamAttIsWindowsPlatform) {
        try {
            $svcCim = Get-CimInstance -ClassName Win32_Service -Filter ("Name='{0}'" -f $ServiceName.Replace("'", "''")) -ErrorAction SilentlyContinue
            if ($null -ne $svcCim -and -not [string]::IsNullOrWhiteSpace([string]$svcCim.StartName)) {
                $rawName = ([string]$svcCim.StartName).Trim()
                if ($rawName -ieq "LocalSystem") { return "NT AUTHORITY\SYSTEM" }
                return $rawName
            }
        } catch {}
    }
    if (-not [string]::IsNullOrWhiteSpace($SamAttRoot) -and -not [string]::IsNullOrWhiteSpace($ServiceName)) {
        $winswXmlPath = Join-Path (Join-Path $SamAttRoot "Service") ($ServiceName + ".xml")
        if (Test-Path -LiteralPath $winswXmlPath -PathType Leaf) {
            try {
                [xml]$svcXml = Get-Content -LiteralPath $winswXmlPath -Raw -Encoding UTF8
                $saNode = $svcXml.SelectSingleNode("//service/serviceaccount")
                if ($null -ne $saNode) {
                    $xmlUserNode = $saNode.SelectSingleNode("user")
                    if ($null -eq $xmlUserNode) { $xmlUserNode = $saNode.SelectSingleNode("username") }
                    $xmlDomainNode = $saNode.SelectSingleNode("domain")
                    $xmlUser = if ($null -ne $xmlUserNode) { ([string]$xmlUserNode.InnerText).Trim() } else { "" }
                    $xmlDomain = if ($null -ne $xmlDomainNode) { ([string]$xmlDomainNode.InnerText).Trim() } else { "" }
                    if (-not [string]::IsNullOrWhiteSpace($xmlUser)) {
                        if (-not [string]::IsNullOrWhiteSpace($xmlDomain) -and ($xmlUser -notmatch '[\\@]')) {
                            return ($xmlDomain + "\" + $xmlUser)
                        }
                        return $xmlUser
                    }
                }
            } catch {}
        }
    }
    return "NT AUTHORITY\NetworkService"
}

function Assert-SamAttPathNoReparsePointHierarchy {
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [string]$FailureCode = "SYMLINK_OR_JUNCTION_FORBIDDEN"
    )
    if ([string]::IsNullOrWhiteSpace($TargetPath)) { return }
    $current = [System.IO.Path]::GetFullPath($TargetPath)
    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "${FailureCode}: Reparse point, symlink, or junction is forbidden on path '$current'."
            }
        }
        $parent = Split-Path -Parent $current
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $current) { break }
        $current = $parent
    }
}

function Test-SamAttServiceIdentityIsolation {
    param(
        [string]$ServiceName = "SamAttV2Standalone",
        [string]$ServiceAccount = ""
    )
    $resolvedAccount = Resolve-SamAttWindowsServiceAccount -ServiceName $ServiceName -ExplicitServiceAccount $ServiceAccount
    $normalized = $resolvedAccount.Trim()
    $resolvedSidValue = ""
    try {
        $resolvedSidValue = (Resolve-SamAttPrincipalSecurityIdentifier -AccountName $normalized).SidValue
    } catch {}
    $isSharedNetworkService = ($resolvedSidValue -eq "S-1-5-20") -or ($normalized -match '(?i)^(NT AUTHORITY\\(NetworkService|Network Service)|NetworkService|Network Service|S-1-5-20)$')
    $isDedicatedServiceSid = $normalized -match ('(?i)^NT SERVICE\\' + [regex]::Escape($ServiceName) + '$')

    $procurementUsesNetworkService = $false
    if (Test-SamAttIsWindowsPlatform) {
        try {
            $procCim = Get-CimInstance -ClassName Win32_Service -Filter "Name='ProcurementStandalone'" -ErrorAction SilentlyContinue
            if ($null -ne $procCim -and -not [string]::IsNullOrWhiteSpace($procCim.StartName)) {
                $procSid = ""
                try { $procSid = (Resolve-SamAttPrincipalSecurityIdentifier -AccountName $procCim.StartName).SidValue } catch {}
                if ($procSid -eq "S-1-5-20" -or $procCim.StartName.Trim() -match '(?i)(NetworkService|Network Service|S-1-5-20)') {
                    $procurementUsesNetworkService = $true
                }
            }
        } catch {}
    }

    if ($isSharedNetworkService -and -not $isDedicatedServiceSid) {
        return [PSCustomObject]@{
            ServiceName                   = $ServiceName
            ServiceAccount                = $resolvedAccount
            ServiceSid                    = $resolvedSidValue
            SharedIdentityRisk            = $true
            ProcurementSharesIdentity     = $procurementUsesNetworkService
            CrossAppIsolationStatus       = "NOT_VERIFIED"
            RiskCode                      = "SHARED_NETWORK_SERVICE_IDENTITY_RISK"
            RiskAdvisory                  = "Service '$ServiceName' uses shared built-in identity '$resolvedAccount'. Processes running under the same shared NetworkService token are not isolated by DACLs granting '$resolvedAccount'. Use per-service SID 'NT SERVICE\$ServiceName' or a dedicated low-privilege local account for strict cross-service isolation."
        }
    }

    $isPrivilegedAccount = ($resolvedSidValue -in @("S-1-5-18", "S-1-5-32-544")) -or ($normalized -match '(?i)(SYSTEM|LocalSystem|Administrators)')
    return [PSCustomObject]@{
        ServiceName                   = $ServiceName
        ServiceAccount                = $resolvedAccount
        ServiceSid                    = $resolvedSidValue
        SharedIdentityRisk            = $false
        ProcurementSharesIdentity     = $false
        CrossAppIsolationStatus       = if ($isDedicatedServiceSid -or (-not $isPrivilegedAccount)) { "VERIFIED" } else { "NOT_VERIFIED" }
        RiskCode                      = "NONE"
        RiskAdvisory                  = $null
    }
}

function Test-SamAttServiceIdentityLockProbe {
    param(
        [Parameter(Mandatory = $true)][string]$LockDir,
        [string]$ServiceName = "SamAttV2Standalone",
        [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
        [switch]$ExecutedUnderServiceIdentity,
        [switch]$RequireActualServiceIdentityToken
    )
    if (-not (Test-Path -LiteralPath $LockDir -PathType Container)) {
        throw "SCANNER_STATE_DIR_WRITABILITY_CHECK_FAILED: Lock directory '$LockDir' does not exist."
    }
    [void](Assert-SamAttPathNoReparsePointHierarchy -TargetPath $LockDir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN")

    $probeId = [Guid]::NewGuid().ToString("N")
    $probeLockFile = Join-Path $LockDir ("scanner-device-probe-" + $probeId + ".lock")
    $probeTempFile = $probeLockFile + ".tmp"
    $probeTicketFile = Join-Path $LockDir ("synctime-ticket-probe-" + $probeId + ".json")
    $probeClaimedFile = $probeTicketFile + ".claimed." + $PID
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    $lockCreateVerified = $false
    $lockReadVerified = $false
    $lockUpdateVerified = $false
    $lockRemoveVerified = $false
    $ticketCreateVerified = $false
    $ticketConsumeVerified = $false

    try {
        # 1. Create lock file
        $initialLockJson = '{"schemaVersion":2,"probe":true,"step":"create"}'
        [System.IO.File]::WriteAllText($probeLockFile, $initialLockJson, $utf8NoBom)
        if (-not (Test-Path -LiteralPath $probeLockFile -PathType Leaf)) {
            throw "Failed to create probe lock file."
        }
        $lockCreateVerified = $true

        # 2. Read lock file
        $readBack = [System.IO.File]::ReadAllText($probeLockFile, $utf8NoBom)
        if ($readBack -ne $initialLockJson) {
            throw "Probe lock file read-back content mismatch."
        }
        $lockReadVerified = $true

        # 3. Update lock file atomically
        $updatedLockJson = '{"schemaVersion":2,"probe":true,"step":"update","childPid":1234}'
        [System.IO.File]::WriteAllText($probeTempFile, $updatedLockJson, $utf8NoBom)
        Move-Item -LiteralPath $probeTempFile -Destination $probeLockFile -Force
        $updatedReadBack = [System.IO.File]::ReadAllText($probeLockFile, $utf8NoBom)
        if ($updatedReadBack -ne $updatedLockJson) {
            throw "Probe lock file update read-back content mismatch."
        }
        $lockUpdateVerified = $true

        # 4. Remove lock file
        Remove-Item -LiteralPath $probeLockFile -Force -ErrorAction Stop
        if (Test-Path -LiteralPath $probeLockFile) {
            throw "Probe lock file still exists after removal."
        }
        $lockRemoveVerified = $true

        # 5. Create single-use ticket file
        $ticketJson = '{"ticketId":"probe","singleUse":true}'
        [System.IO.File]::WriteAllText($probeTicketFile, $ticketJson, $utf8NoBom)
        if (-not (Test-Path -LiteralPath $probeTicketFile -PathType Leaf)) {
            throw "Failed to create probe single-use ticket."
        }
        $ticketCreateVerified = $true

        # 6. Consume (atomic rename + delete) single-use ticket
        Move-Item -LiteralPath $probeTicketFile -Destination $probeClaimedFile -Force
        $claimedReadBack = [System.IO.File]::ReadAllText($probeClaimedFile, $utf8NoBom)
        if ($claimedReadBack -ne $ticketJson) {
            throw "Probe ticket consumption read-back mismatch."
        }
        Remove-Item -LiteralPath $probeClaimedFile -Force -ErrorAction Stop
        $ticketConsumeVerified = $true
    } catch {
        foreach ($cleanupPath in @($probeLockFile, $probeTempFile, $probeTicketFile, $probeClaimedFile)) {
            if (Test-Path -LiteralPath $cleanupPath) {
                Remove-Item -LiteralPath $cleanupPath -Force -ErrorAction SilentlyContinue
            }
        }
        throw "SCANNER_STATE_DIR_WRITABILITY_CHECK_FAILED: Lock/ticket probe failed on '$LockDir': $($_.Exception.Message)"
    }

    $currentProcessIdentity = ""
    $currentProcessUserSid = ""
    $expectedServiceSid = ""
    $serviceIdentityTokenMatched = $false

    $normalizedExpectedAccount = if ([string]::IsNullOrWhiteSpace($ServiceAccount)) { "NT AUTHORITY\NetworkService" } else { $ServiceAccount.Trim() }
    try {
        $expectedServiceSid = (Resolve-SamAttPrincipalSecurityIdentifier -AccountName $normalizedExpectedAccount).SidValue
    } catch {
        $expectedServiceSid = ""
    }

    try {
        if (Test-SamAttIsWindowsPlatform) {
            $winIdent = [System.Security.Principal.WindowsIdentity]::GetCurrent()
            if ($null -ne $winIdent) {
                $currentProcessIdentity = [string]$winIdent.Name
                if ($null -ne $winIdent.User) {
                    $currentProcessUserSid = [string]$winIdent.User.Value
                }
            }

            $serviceShort = ($normalizedExpectedAccount -split '\\')[-1]
            $sidMatches = (
                (-not [string]::IsNullOrWhiteSpace($expectedServiceSid)) -and
                (-not [string]::IsNullOrWhiteSpace($currentProcessUserSid)) -and
                ($currentProcessUserSid.Equals($expectedServiceSid, [System.StringComparison]::OrdinalIgnoreCase))
            )
            $nameMatches = (
                (-not [string]::IsNullOrWhiteSpace($currentProcessIdentity)) -and
                (
                    ($currentProcessIdentity -ieq $normalizedExpectedAccount) -or
                    ($expectedServiceSid -eq "S-1-5-20" -and $currentProcessIdentity -match "(?i)^NT AUTHORITY\\NETWORK SERVICE$") -or
                    ($expectedServiceSid -eq "S-1-5-19" -and $currentProcessIdentity -match "(?i)^NT AUTHORITY\\LOCAL SERVICE$") -or
                    ($normalizedExpectedAccount -match "(?i)^NT SERVICE\\" -and $currentProcessIdentity -ieq ("NT SERVICE\" + $serviceShort))
                )
            )

            # P1-03: NEVER allow -ExecutedUnderServiceIdentity switch alone to claim ServiceIdentityWriteVerified = $true!
            # The current Windows process token/SID MUST actually match the configured service identity.
            if (-not [string]::IsNullOrWhiteSpace($expectedServiceSid)) {
                $serviceIdentityTokenMatched = [bool]$sidMatches
            } else {
                $serviceIdentityTokenMatched = [bool]$nameMatches
            }
        } else {
            $currentProcessIdentity = [Environment]::UserName
            $serviceIdentityTokenMatched = $false
        }
    } catch {
        $currentProcessIdentity = [Environment]::UserName
        $serviceIdentityTokenMatched = $false
    }

    if ($RequireActualServiceIdentityToken.IsPresent -and (-not $serviceIdentityTokenMatched)) {
        throw "SERVICE_IDENTITY_TOKEN_MISMATCH: Current process identity '$currentProcessIdentity' (SID='$currentProcessUserSid') does not match expected service account '$normalizedExpectedAccount' (ExpectedSID='$expectedServiceSid')."
    }

    $isolationReport = Test-SamAttServiceIdentityIsolation -ServiceName $ServiceName -ServiceAccount $normalizedExpectedAccount

    return [PSCustomObject]@{
        Ok                             = $true
        LockDir                        = $LockDir
        ExecutedIdentity               = $currentProcessIdentity
        CurrentProcessSid              = $currentProcessUserSid
        ExpectedServiceAccount         = $normalizedExpectedAccount
        ExpectedServiceSid             = $expectedServiceSid
        RequestedServiceIdentitySwitch = [bool]$ExecutedUnderServiceIdentity.IsPresent
        ServiceIdentityTokenMatched    = [bool]$serviceIdentityTokenMatched
        AdminWriteProbeVerified        = $true
        AdminProbeStatus               = "VERIFIED"
        ServiceIdentityWriteVerified   = [bool]$serviceIdentityTokenMatched
        ServiceWriteProbeStatus        = if ($serviceIdentityTokenMatched) { "VERIFIED" } else { "NOT_VERIFIED" }
        CrossAppIsolationStatus        = [string]$isolationReport.CrossAppIsolationStatus
        SharedIdentityRisk             = [bool]$isolationReport.SharedIdentityRisk
        LockCreateVerified             = $lockCreateVerified
        LockReadVerified               = $lockReadVerified
        LockUpdateVerified             = $lockUpdateVerified
        LockRemoveVerified             = $lockRemoveVerified
        TicketCreateVerified           = $ticketCreateVerified
        TicketConsumeVerified          = $ticketConsumeVerified
    }
}

function Assert-SamAttMandatoryFunctionsLoaded {
    param(
        [Parameter(Mandatory = $true)][string[]]$FunctionNames,
        [string]$Context = "Sam_Att Lifecycle",
        [string]$FailureCode = "MANDATORY_DEPENDENCY_MISSING"
    )
    if ($null -eq $FunctionNames -or $FunctionNames.Count -eq 0) {
        throw "${FailureCode}: FunctionNames list cannot be empty in ${Context}."
    }
    $missing = New-Object System.Collections.Generic.List[string]
    foreach ($fnName in $FunctionNames) {
        if ([string]::IsNullOrWhiteSpace($fnName)) { continue }
        $cmd = Get-Command -Name $fnName -CommandType Function -ErrorAction SilentlyContinue
        if ($null -eq $cmd) {
            [void]$missing.Add($fnName)
        }
    }
    if ($missing.Count -gt 0) {
        throw "${FailureCode}: Missing mandatory function dependency(ies) in ${Context}: $($missing -join ', ')"
    }
    return [PSCustomObject]@{
        Ok            = $true
        Context       = $Context
        VerifiedCount = $FunctionNames.Count
        VerifiedNames = $FunctionNames
    }
}

function Assert-SamAttCoHostedIsolation {
    param(
        [string]$CandidatePath = "",
        [string]$ServiceName = "",
        [int]$HttpsPort = 0,
        [string]$FailureCode = "CO_HOSTED_ISOLATION_VIOLATION"
    )
    if ([string]::IsNullOrWhiteSpace($CandidatePath) -and [string]::IsNullOrWhiteSpace($ServiceName) -and $HttpsPort -le 0) {
        throw "${FailureCode}: Co-hosted isolation guard requires at least one non-empty target (CandidatePath, ServiceName, or HttpsPort)."
    }

    $resolvedCandidatePath = ""
    if (-not [string]::IsNullOrWhiteSpace($CandidatePath)) {
        $resolvedCandidatePath = [System.IO.Path]::GetFullPath($CandidatePath).TrimEnd('\', '/')
        $segments = @($resolvedCandidatePath -split '[\\/]' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        foreach ($seg in $segments) {
            if ($seg -match '^(?i)(Procurement(Standalone)?|Procurement[-_ ]?App|Central[-_ ]?Api[-_ ]?Gateway|CentralApiGateway|inetpub|W3SVC)$') {
                throw "${FailureCode}: Candidate path '$resolvedCandidatePath' intersects forbidden co-hosted application or IIS boundary segment '$seg'."
            }
        }
        if ($resolvedCandidatePath -match '(?i)^([A-Za-z]:)?\\Windows($|\\)' -or $resolvedCandidatePath -match '(?i)\\System32($|\\)') {
            throw "${FailureCode}: Candidate path '$resolvedCandidatePath' targets protected OS directory."
        }
        if ((Test-SamAttIsWindowsPlatform) -and ($null -ne (Get-Command -Name "Get-CimInstance" -ErrorAction SilentlyContinue))) {
            $procSvc = $null
            try {
                $procSvc = Get-CimInstance -ClassName Win32_Service -Filter "Name='ProcurementStandalone'" -ErrorAction SilentlyContinue
            } catch {
                $procSvc = $null
            }
            if ($null -ne $procSvc -and -not [string]::IsNullOrWhiteSpace([string]$procSvc.PathName)) {
                $rawCmd = ([string]$procSvc.PathName).Trim()
                $exePath = ""
                if ($rawCmd.StartsWith('"')) {
                    $endQ = $rawCmd.IndexOf('"', 1)
                    if ($endQ -gt 1) { $exePath = $rawCmd.Substring(1, $endQ - 1) }
                } else {
                    $exePath = ($rawCmd -split '\s+')[0]
                }
                if (-not [string]::IsNullOrWhiteSpace($exePath)) {
                    $procSvcDir = Split-Path -Parent $exePath
                    if (-not [string]::IsNullOrWhiteSpace($procSvcDir)) {
                        $procSvcRoot = [System.IO.Path]::GetFullPath($procSvcDir).TrimEnd('\', '/')
                        $candPrefix = $resolvedCandidatePath + [System.IO.Path]::DirectorySeparatorChar
                        $procPrefix = $procSvcRoot + [System.IO.Path]::DirectorySeparatorChar
                        if ([string]::Equals($resolvedCandidatePath, $procSvcRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
                            $resolvedCandidatePath.StartsWith($procPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or
                            $procSvcRoot.StartsWith($candPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                            throw "${FailureCode}: Candidate path '$resolvedCandidatePath' overlaps live ProcurementStandalone service directory '$procSvcRoot'."
                        }
                    }
                }
            }
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($ServiceName)) {
        $trimmedService = $ServiceName.Trim()
        if ($trimmedService -match '^(?i)(Procurement(Standalone)?|Central[-_ ]?Api[-_ ]?Gateway|CentralApiGateway|W3SVC|WAS|IISADMIN|MSSQLSERVER|MySQL.*|MariaDB.*)$') {
            throw "${FailureCode}: Candidate service name '$trimmedService' targets co-hosted application or shared host service."
        }
    }

    if ($HttpsPort -gt 0) {
        if ($HttpsPort -eq 4102 -or $HttpsPort -eq 80 -or $HttpsPort -eq 443 -or $HttpsPort -eq 3306) {
            throw "${FailureCode}: Candidate port $HttpsPort collides with co-hosted ProcurementStandalone (4102) or reserved system/database port."
        }
    }

    return [PSCustomObject]@{
        Ok            = $true
        CandidatePath = $resolvedCandidatePath
        ServiceName   = $ServiceName
        HttpsPort     = $HttpsPort
        Isolated      = $true
    }
}

function Initialize-SamAttScannerStateDirectory {
    param(
        [Parameter(Mandatory = $true)][string]$SamAttRoot,
        [string]$ServiceName = "SamAttV2Standalone",
        [string]$ServiceAccount = "",
        [switch]$DryRun,
        [switch]$SimulateAclVerificationFailure,
        [switch]$VerifyServiceIdentityProbe,
        [string]$FailureCode = "STATE_DIR_PROVISIONING_FAILED",
        [string]$LogFilePath = ""
    )
    if ([string]::IsNullOrWhiteSpace($SamAttRoot)) {
        throw "${FailureCode}: SamAttRoot cannot be empty."
    }
    if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
        throw "MANDATORY_DEPENDENCY_MISSING: Missing mandatory function dependency(ies) in Initialize-SamAttScannerStateDirectory: Assert-SamAttMandatoryFunctionsLoaded"
    }
    [void](Assert-SamAttMandatoryFunctionsLoaded -Context "Initialize-SamAttScannerStateDirectory" -FailureCode "MANDATORY_DEPENDENCY_MISSING" -FunctionNames @(
        "Assert-SamAttCoHostedIsolation",
        "Assert-SamAttPathNoReparsePointHierarchy",
        "Resolve-SamAttWindowsServiceAccount",
        "Resolve-SamAttPrincipalSecurityIdentifier",
        "Test-SamAttServiceIdentityIsolation",
        "Test-SamAttDirectoryAccessRulesCompliant",
        "Test-SamAttServiceIdentityLockProbe",
        "Assert-SamAttStateDirectoryResultContract"
    ))

    $canonicalRoot = [System.IO.Path]::GetFullPath($SamAttRoot).TrimEnd('\', '/')
    $stateDir = Join-Path $canonicalRoot "State"
    $lockDir  = Join-Path $stateDir "scanner_locks"

    [void](Assert-SamAttCoHostedIsolation -CandidatePath $canonicalRoot)
    [void](Assert-SamAttCoHostedIsolation -CandidatePath $stateDir)
    if (-not [string]::IsNullOrWhiteSpace($ServiceName)) {
        [void](Assert-SamAttCoHostedIsolation -ServiceName $ServiceName)
    }
    [void](Assert-SamAttPathNoReparsePointHierarchy -TargetPath $canonicalRoot -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN")
    [void](Assert-SamAttPathNoReparsePointHierarchy -TargetPath $stateDir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN")
    [void](Assert-SamAttPathNoReparsePointHierarchy -TargetPath $lockDir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN")

    $resolvedAccount = Resolve-SamAttWindowsServiceAccount -ServiceName $ServiceName -ExplicitServiceAccount $ServiceAccount -SamAttRoot $canonicalRoot
    $servicePrincipal = Resolve-SamAttPrincipalSecurityIdentifier -AccountName $resolvedAccount
    $serviceSidValue = $servicePrincipal.SidValue
    $isolationReport = Test-SamAttServiceIdentityIsolation -ServiceName $ServiceName -ServiceAccount $resolvedAccount

    # Module 04 (HF243-R04): DryRun must NEVER claim AclVerified = $true or WriteVerified = $true!
    if ($DryRun) {
        return [PSCustomObject]@{
            Ok                           = $true
            DryRun                       = $true
            Status                       = "PLANNED"
            DirectoryStatus              = "PLANNED"
            AclStatus                    = "NOT_VERIFIED"
            AdminProbeStatus             = "PLANNED"
            ServiceWriteProbeStatus      = "NOT_VERIFIED"
            SamAttRoot                   = $canonicalRoot
            StateDir                     = $stateDir
            LockDir                      = $lockDir
            ServiceAccount               = $resolvedAccount
            ServiceSid                   = $serviceSidValue
            AclApplied                   = $false
            AclVerified                  = $false
            WriteVerified                = $false
            AdminWriteProbeVerified      = $false
            ServiceIdentityTokenMatched  = $false
            ServiceIdentityWriteVerified = $false
            SharedIdentityRisk           = [bool]$isolationReport.SharedIdentityRisk
            CrossAppIsolationStatus      = [string]$isolationReport.CrossAppIsolationStatus
            LogFilePath                  = $LogFilePath
        }
    }

    $preExisted = (Test-Path -LiteralPath $stateDir -PathType Container) -and (Test-Path -LiteralPath $lockDir -PathType Container)
    if (-not (Test-Path -LiteralPath $stateDir -PathType Container)) {
        New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    }
    if (-not (Test-Path -LiteralPath $lockDir -PathType Container)) {
        New-Item -ItemType Directory -Path $lockDir -Force | Out-Null
    }
    $directoryStatus = if ($preExisted) { "ALREADY_EXISTS" } else { "CREATED" }

    [void](Assert-SamAttPathNoReparsePointHierarchy -TargetPath $stateDir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN")
    [void](Assert-SamAttPathNoReparsePointHierarchy -TargetPath $lockDir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN")

    # Remove expired or residual single-use synctime tickets without touching active scanner-device-*.lock files
    $ticketFiles = @(Get-ChildItem -LiteralPath $lockDir -Filter "synctime-ticket-*.json" -File -ErrorAction SilentlyContinue)
    $nowEpochMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    foreach ($tf in $ticketFiles) {
        try {
            if ($tf.Name -match '\.claimed\.') {
                Remove-Item -LiteralPath $tf.FullName -Force -ErrorAction SilentlyContinue
                continue
            }
            $tObj = Get-Content -LiteralPath $tf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($null -eq $tObj -or [int64]$tObj.expiresAtEpochMs -le $nowEpochMs) {
                Remove-Item -LiteralPath $tf.FullName -Force -ErrorAction SilentlyContinue
            }
        } catch {
            Remove-Item -LiteralPath $tf.FullName -Force -ErrorAction SilentlyContinue
        }
    }

    $aclApplied = $false
    $aclVerified = $false
    $aclStatus = "NOT_VERIFIED"

    if (Test-SamAttIsWindowsPlatform) {
        $inheritFlags = [System.Security.AccessControl.InheritanceFlags]([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit)
        $propNone = [System.Security.AccessControl.PropagationFlags]::None
        $allowType = [System.Security.AccessControl.AccessControlType]::Allow
        $sidSystem = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")
        $sidAdmins = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544")
        $sidService = $servicePrincipal.SecurityIdentifier

        $ruleSystemFull = New-Object System.Security.AccessControl.FileSystemAccessRule($sidSystem, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritFlags, $propNone, $allowType)
        $ruleAdminsFull = New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdmins, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritFlags, $propNone, $allowType)
        $ruleServiceStateRx = New-Object System.Security.AccessControl.FileSystemAccessRule($sidService, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, $inheritFlags, $propNone, $allowType)
        $ruleServiceLockMod = New-Object System.Security.AccessControl.FileSystemAccessRule($sidService, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritFlags, $propNone, $allowType)

        $stateAclAlreadyOk = $false
        try {
            $existingStateSec = [System.IO.Directory]::GetAccessControl($stateDir, [System.Security.AccessControl.AccessControlSections]::Access)
            if ($existingStateSec.AreAccessRulesProtected) {
                [void](Test-SamAttDirectoryAccessRulesCompliant -DirectorySecurity $existingStateSec -DirectoryPath $stateDir -ServiceSid $serviceSidValue -RequiredServiceAccess "ReadExecute")
                $stateAclAlreadyOk = $true
            }
        } catch {
            $stateAclAlreadyOk = $false
        }

        if (-not $stateAclAlreadyOk) {
            try {
                $stateSec = [System.IO.Directory]::GetAccessControl($stateDir, [System.Security.AccessControl.AccessControlSections]::Access)
                $stateSec.SetAccessRuleProtection($true, $false)
                $stateSec.SetAccessRule($ruleSystemFull)
                $stateSec.SetAccessRule($ruleAdminsFull)
                if ($serviceSidValue -notin @("S-1-5-18", "S-1-5-32-544")) {
                    $stateSec.SetAccessRule($ruleServiceStateRx)
                }
                [System.IO.Directory]::SetAccessControl($stateDir, $stateSec)
            } catch {
                throw "STATE_DIR_ACL_APPLY_FAILED: Failed applying SID-based ACL on '$stateDir': $($_.Exception.Message)"
            }
        }

        $lockAclAlreadyOk = $false
        try {
            $existingLockSec = [System.IO.Directory]::GetAccessControl($lockDir, [System.Security.AccessControl.AccessControlSections]::Access)
            if ($existingLockSec.AreAccessRulesProtected) {
                [void](Test-SamAttDirectoryAccessRulesCompliant -DirectorySecurity $existingLockSec -DirectoryPath $lockDir -ServiceSid $serviceSidValue -RequiredServiceAccess "Modify")
                $lockAclAlreadyOk = $true
            }
        } catch {
            $lockAclAlreadyOk = $false
        }

        if (-not $lockAclAlreadyOk) {
            try {
                $lockSec = [System.IO.Directory]::GetAccessControl($lockDir, [System.Security.AccessControl.AccessControlSections]::Access)
                $lockSec.SetAccessRuleProtection($true, $false)
                $lockSec.SetAccessRule($ruleSystemFull)
                $lockSec.SetAccessRule($ruleAdminsFull)
                if ($serviceSidValue -notin @("S-1-5-18", "S-1-5-32-544")) {
                    $lockSec.SetAccessRule($ruleServiceLockMod)
                }
                [System.IO.Directory]::SetAccessControl($lockDir, $lockSec)
            } catch {
                throw "STATE_DIR_ACL_APPLY_FAILED: Failed applying SID-based ACL on '$lockDir': $($_.Exception.Message)"
            }
        }
        $aclApplied = $true

        if ($SimulateAclVerificationFailure) {
            throw "STATE_DIR_ACL_VERIFICATION_FAILED: Simulated ACL verification failure on '$lockDir'."
        }

        [void](Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $stateDir -ServiceSid $serviceSidValue -RequiredServiceAccess "ReadExecute" -FailureCode "STATE_DIR_ACL_VERIFICATION_FAILED")
        [void](Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $lockDir -ServiceSid $serviceSidValue -RequiredServiceAccess "Modify" -FailureCode "STATE_DIR_ACL_VERIFICATION_FAILED")
        $aclVerified = $true
        $aclStatus = "VERIFIED"
    } else {
        if ($SimulateAclVerificationFailure) {
            throw "STATE_DIR_ACL_VERIFICATION_FAILED: Simulated ACL verification failure on '$lockDir'."
        }
        $aclVerified = $false
        $aclStatus = "NOT_VERIFIED"
    }

    # Comprehensive lock & single-use ticket probe on State\scanner_locks (executed AFTER ACL hardening)
    $probeResult = Test-SamAttServiceIdentityLockProbe `
        -LockDir $lockDir `
        -ServiceName $ServiceName `
        -ServiceAccount $resolvedAccount `
        -ExecutedUnderServiceIdentity:$VerifyServiceIdentityProbe

    return [PSCustomObject]@{
        Ok                           = $true
        DryRun                       = $false
        Status                       = "PROVISIONED"
        DirectoryStatus              = $directoryStatus
        AclStatus                    = $aclStatus
        AdminProbeStatus             = [string]$probeResult.AdminProbeStatus
        ServiceWriteProbeStatus      = [string]$probeResult.ServiceWriteProbeStatus
        SamAttRoot                   = $canonicalRoot
        StateDir                     = $stateDir
        LockDir                      = $lockDir
        ServiceAccount               = $resolvedAccount
        ServiceSid                   = $serviceSidValue
        AclApplied                   = $aclApplied
        AclVerified                  = $aclVerified
        WriteVerified                = [bool]$probeResult.AdminWriteProbeVerified
        AdminWriteProbeVerified      = [bool]$probeResult.AdminWriteProbeVerified
        ServiceIdentityTokenMatched  = [bool]$probeResult.ServiceIdentityTokenMatched
        ServiceIdentityWriteVerified = [bool]$probeResult.ServiceIdentityWriteVerified
        SharedIdentityRisk           = [bool]$isolationReport.SharedIdentityRisk
        CrossAppIsolationStatus      = [string]$isolationReport.CrossAppIsolationStatus
        ProbeDetail                  = $probeResult
        LogFilePath                  = $LogFilePath
    }
}

function Assert-SamAttStateDirectoryResultContract {
    param(
        $Result,
        [bool]$ExpectedDryRun = $true,
        [string]$Context = "Initialize-SamAttScannerStateDirectory",
        [string]$BootstrapPath = "",
        [string]$FailureCode = "STATE_DIR_RESULT_CONTRACT_VIOLATION"
    )

    [object[]]$items = @()
    if ($null -ne $Result) {
        $items = @($Result)
    }
    [int]$objectCount = $items.Length
    $psVer = $PSVersionTable.PSVersion.ToString()
    $bootHash = ""
    if (-not [string]::IsNullOrWhiteSpace($BootstrapPath) -and (Test-Path -LiteralPath $BootstrapPath -PathType Leaf)) {
        try {
            $bootHash = (Get-FileHash -LiteralPath $BootstrapPath -Algorithm SHA256).Hash.ToLowerInvariant()
        } catch {
            $bootHash = ""
        }
    }

    $elemDesc = New-Object System.Collections.Generic.List[string]
    $elemIdx = 0
    foreach ($elem in $items) {
        if ($null -eq $elem) {
            [void]$elemDesc.Add("[$elemIdx]=<null>")
        } else {
            $propNames = @($elem.PSObject.Properties | ForEach-Object { [string]$_.Name }) -join ","
            [void]$elemDesc.Add("[$elemIdx]=$(([string]$elem.GetType().FullName)){$propNames}")
        }
        $elemIdx++
    }

    if ($objectCount -ne 1 -or ($items[0] -isnot [PSCustomObject])) {
        throw "${FailureCode}: [$Context] Expected single [PSCustomObject] (ObjectCount=1), got ObjectCount=$objectCount [PSVersion=$psVer, BootstrapSha256=$bootHash]. Elements: $($elemDesc -join '; ')"
    }

    $obj = $items[0]
    [object[]]$expectedProps = @()
    if ($ExpectedDryRun) {
        $expectedProps = @(
            @{ Name = "Ok"; Type = "bool"; Value = $true },
            @{ Name = "DryRun"; Type = "bool"; Value = $true },
            @{ Name = "Status"; Type = "string"; Value = "PLANNED" },
            @{ Name = "DirectoryStatus"; Type = "string"; Value = "PLANNED" },
            @{ Name = "AclStatus"; Type = "string"; Value = "NOT_VERIFIED" },
            @{ Name = "AdminProbeStatus"; Type = "string"; Value = "PLANNED" },
            @{ Name = "ServiceWriteProbeStatus"; Type = "string"; Value = "NOT_VERIFIED" },
            @{ Name = "AclApplied"; Type = "bool"; Value = $false },
            @{ Name = "AclVerified"; Type = "bool"; Value = $false },
            @{ Name = "WriteVerified"; Type = "bool"; Value = $false },
            @{ Name = "AdminWriteProbeVerified"; Type = "bool"; Value = $false },
            @{ Name = "ServiceIdentityTokenMatched"; Type = "bool"; Value = $false },
            @{ Name = "ServiceIdentityWriteVerified"; Type = "bool"; Value = $false }
        )
    } else {
        $isWin = Test-SamAttIsWindowsPlatform
        $expectedProps = @(
            @{ Name = "Ok"; Type = "bool"; Value = $true },
            @{ Name = "DryRun"; Type = "bool"; Value = $false },
            @{ Name = "Status"; Type = "string"; Value = "PROVISIONED" },
            @{ Name = "AclStatus"; Type = "string"; Value = $(if ($isWin) { "VERIFIED" } else { "NOT_VERIFIED" }) },
            @{ Name = "AdminProbeStatus"; Type = "string"; Value = "VERIFIED" },
            @{ Name = "AclApplied"; Type = "bool"; Value = $isWin },
            @{ Name = "AclVerified"; Type = "bool"; Value = $isWin },
            @{ Name = "WriteVerified"; Type = "bool"; Value = $true },
            @{ Name = "AdminWriteProbeVerified"; Type = "bool"; Value = $true }
        )
    }

    $mismatches = New-Object System.Collections.Generic.List[string]
    foreach ($spec in $expectedProps) {
        $pName = [string]$spec.Name
        $propObj = $obj.PSObject.Properties[$pName]
        if ($null -eq $propObj) {
            [void]$mismatches.Add("${pName}: missing (expected $($spec.Type)=$($spec.Value))")
            continue
        }
        $actualVal = $propObj.Value
        $actualType = if ($null -eq $actualVal) { "<null>" } else { [string]$actualVal.GetType().FullName }
        if ($spec.Type -eq "bool") {
            if (($actualVal -isnot [bool]) -or ($actualVal -cne $spec.Value)) {
                [void]$mismatches.Add("${pName}: expected [bool]$($spec.Value), got [$actualType]'$actualVal'")
            }
        } else {
            if (($actualVal -isnot [string]) -or (-not [string]::Equals($actualVal, [string]$spec.Value, [System.StringComparison]::Ordinal))) {
                [void]$mismatches.Add("${pName}: expected [string]'$($spec.Value)', got [$actualType]'$actualVal'")
            }
        }
    }

    if ($mismatches.Count -gt 0) {
        $summaryProps = New-Object System.Collections.Generic.List[string]
        foreach ($p in $obj.PSObject.Properties) {
            $pType = if ($null -eq $p.Value) { "<null>" } else { $p.Value.GetType().Name }
            $pVal = if ($p.Name -match '(?i)(LogFilePath|ProbeDetail)') { "<omitted>" } else { [string]$p.Value }
            [void]$summaryProps.Add("$($p.Name)=[$pType]$pVal")
        }
        throw "${FailureCode}: [$Context] Contract mismatch [PSVersion=$psVer, BootstrapSha256=$bootHash, ObjectCount=$objectCount]. Mismatches: $($mismatches -join '; '). ActualProperties: $($summaryProps -join '; ')"
    }

    return [PSCustomObject]@{
        Ok          = $true
        ObjectCount = $objectCount
        Mode        = if ($ExpectedDryRun) { "DRY_RUN" } else { "PROVISIONED" }
        PSVersion   = $psVer
    }
}

function Assert-SamAttScannerOperationsQuiescent {
    param(
        [Parameter(Mandatory = $true)][string]$SamAttRoot,
        [string]$FailureCode = "SCANNER_OPERATION_ACTIVE_BLOCKED",
        [string]$LogFilePath = ""
    )
    if ([string]::IsNullOrWhiteSpace($SamAttRoot)) { return }
    $canonicalRoot = [System.IO.Path]::GetFullPath($SamAttRoot).TrimEnd('\', '/')
    $lockDir = Join-Path (Join-Path $canonicalRoot "State") "scanner_locks"
    if (-not (Test-Path -LiteralPath $lockDir -PathType Container)) {
        return
    }
    Assert-SamAttPathNoReparsePointHierarchy -TargetPath $lockDir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN"

    $lockFiles = @(Get-ChildItem -LiteralPath $lockDir -Filter "scanner-device-*.lock" -File -ErrorAction SilentlyContinue)
    foreach ($lf in $lockFiles) {
        if ($lf.Name -ieq "scanner-coordinator-gate.lock") { continue }
        $raw = ""
        try {
            $raw = Get-Content -LiteralPath $lf.FullName -Raw -Encoding UTF8
        } catch {
            throw "${FailureCode}: Cannot read scanner lock file '$($lf.FullName)'."
        }
        if ([string]::IsNullOrWhiteSpace($raw)) {
            throw "${FailureCode}: Empty or corrupted scanner lock file '$($lf.FullName)'."
        }
        $payload = $null
        try {
            $payload = $raw | ConvertFrom-Json
        } catch {
            throw "${FailureCode}: Corrupted JSON in scanner lock file '$($lf.FullName)'."
        }
        if ($null -eq $payload) {
            throw "${FailureCode}: Invalid scanner lock payload in '$($lf.FullName)'."
        }
        if ($null -ne $payload.PSObject.Properties["blockedUnconfirmedProcess"] -and [bool]$payload.blockedUnconfirmedProcess -eq $true) {
            $reason = if ($null -ne $payload.PSObject.Properties["blockedReason"]) { [string]$payload.blockedReason } else { "Unconfirmed process termination" }
            throw "${FailureCode}: Scanner lock '$($lf.Name)' is in BLOCKED state ($reason)."
        }

        $ownerPid = if ($null -ne $payload.PSObject.Properties["pid"]) { [int]$payload.pid } else { 0 }
        $ownerStartMs = if ($null -ne $payload.PSObject.Properties["ownerStartTimeEpochMs"] -and $null -ne $payload.ownerStartTimeEpochMs) { [int64]$payload.ownerStartTimeEpochMs } else { [int64]0 }
        $childPid = if ($null -ne $payload.PSObject.Properties["childPid"] -and $null -ne $payload.childPid) { [int]$payload.childPid } else { 0 }
        $childStartMs = if ($null -ne $payload.PSObject.Properties["childStartTimeEpochMs"] -and $null -ne $payload.childStartTimeEpochMs) { [int64]$payload.childStartTimeEpochMs } else { [int64]0 }

        $parentAlive = $false
        if ($ownerPid -gt 0) {
            $pProc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
            if ($null -ne $pProc) {
                $parentAlive = $true
                if ($ownerStartMs -gt 0) {
                    try {
                        $actualStartMs = [DateTimeOffset]::new($pProc.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
                        if ([Math]::Abs($actualStartMs - $ownerStartMs) -gt 5000) {
                            $parentAlive = $false
                        }
                    } catch {}
                }
            }
        }

        $childAlive = $false
        if ($childPid -gt 0) {
            $cProc = Get-Process -Id $childPid -ErrorAction SilentlyContinue
            if ($null -ne $cProc) {
                $childAlive = $true
                if ($childStartMs -gt 0) {
                    try {
                        $actualChildStartMs = [DateTimeOffset]::new($cProc.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
                        if ([Math]::Abs($actualChildStartMs - $childStartMs) -gt 5000) {
                            $childAlive = $false
                        }
                    } catch {}
                }
            }
        }

        if ($parentAlive -or $childAlive) {
            $opName = if ($null -ne $payload.PSObject.Properties["operation"]) { [string]$payload.operation } else { "SCANNER_OP" }
            throw "${FailureCode}: Active scanner operation '$opName' holds '$($lf.Name)' (parentPid=$ownerPid alive=$parentAlive, childPid=$childPid alive=$childAlive). Wait for operation to finish before deployment or rollback."
        }

        # Both parent and child are confirmed dead -> remove stale lock file
        Remove-Item -LiteralPath $lf.FullName -Force -ErrorAction SilentlyContinue
    }
}

function Test-SamAttScriptParamBlockAst {
    [CmdletBinding()]
    param(
        [string]$ScriptPath = "",
        [string]$ScriptText = "",
        [string[]]$ExpectedParameters = @(),
        [switch]$RequireParamBlock,
        [switch]$RequireAscii,
        [string]$FailureCode = "POWERSHELL_PARAM_BLOCK_INVALID"
    )

    $label = if (-not [string]::IsNullOrWhiteSpace($ScriptPath)) { $ScriptPath } else { "<inline-script>" }
    $sourceText = $ScriptText
    if (-not [string]::IsNullOrWhiteSpace($ScriptPath)) {
        if (-not (Test-Path -LiteralPath $ScriptPath -PathType Leaf)) {
            throw "${FailureCode}: Script file not found at '$ScriptPath'."
        }
        $rawBytes = [System.IO.File]::ReadAllBytes($ScriptPath)
        if ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF) {
            throw "${FailureCode}: Script '$label' must use UTF-8 without BOM."
        }
        $sourceText = [System.Text.Encoding]::UTF8.GetString($rawBytes)
    } elseif ($null -eq $sourceText) {
        throw "${FailureCode}: Either -ScriptPath or -ScriptText must be provided."
    }

    if ($RequireAscii -and ($sourceText -match '[^\x00-\x7F]')) {
        throw "${FailureCode}: Script '$label' contains non-ASCII characters unsafe for Windows PowerShell 5.1."
    }

    $tokens = $null
    $parseErrors = $null
    $ast = if (-not [string]::IsNullOrWhiteSpace($ScriptPath)) {
        [System.Management.Automation.Language.Parser]::ParseFile($ScriptPath, [ref]$tokens, [ref]$parseErrors)
    } else {
        [System.Management.Automation.Language.Parser]::ParseInput($sourceText, [ref]$tokens, [ref]$parseErrors)
    }

    if ($null -ne $parseErrors -and $parseErrors.Count -gt 0) {
        $errMsg = ($parseErrors | ForEach-Object { "[L{0}:C{1} {2}] {3}" -f $_.Extent.StartLineNumber, $_.Extent.StartColumnNumber, $_.ErrorId, $_.Message }) -join "; "
        throw "${FailureCode}: PowerShell parser errors in '${label}': $errMsg"
    }
    if ($null -eq $ast) {
        throw "${FailureCode}: Failed to build AST for '$label'."
    }

    $topLevelBlocks = @($ast.DynamicParamBlock, $ast.BeginBlock, $ast.ProcessBlock, $ast.EndBlock)
    foreach ($blk in $topLevelBlocks) {
        if ($null -eq $blk -or $null -eq $blk.Statements) { continue }
        foreach ($stmt in @($blk.Statements)) {
            if ($null -ne $ast.ParamBlock -and $stmt.Extent.StartOffset -lt $ast.ParamBlock.Extent.StartOffset) {
                throw "${FailureCode}: Executable statement precedes script-level ParamBlock in '$label'."
            }
            if ($stmt -is [System.Management.Automation.Language.PipelineAst] -and $stmt.PipelineElements.Count -gt 0) {
                $firstElem = $stmt.PipelineElements[0]
                if ($firstElem -is [System.Management.Automation.Language.CommandAst]) {
                    $cmdName = $firstElem.GetCommandName()
                    if (-not [string]::IsNullOrWhiteSpace($cmdName) -and [string]::Equals($cmdName, "param", [System.StringComparison]::OrdinalIgnoreCase)) {
                        throw "${FailureCode}: Misplaced 'param' statement parsed as command invocation in '${label}' (line $($stmt.Extent.StartLineNumber))."
                    }
                }
            }
        }
    }

    $declaredParams = @()
    if ($null -ne $ast.ParamBlock -and $null -ne $ast.ParamBlock.Parameters) {
        $declaredParams = @($ast.ParamBlock.Parameters | ForEach-Object { [string]$_.Name.VariablePath.UserPath })
    }

    if ($RequireParamBlock -or ($ExpectedParameters.Count -gt 0)) {
        if ($null -eq $ast.ParamBlock) {
            throw "${FailureCode}: Missing valid script-level ParamBlock in '${label}' (param(...) must appear before any executable statements)."
        }
        foreach ($reqParam in @($ExpectedParameters)) {
            if ([string]::IsNullOrWhiteSpace($reqParam)) { continue }
            $matched = @($declaredParams | Where-Object { [string]::Equals($_, $reqParam, [System.StringComparison]::OrdinalIgnoreCase) })
            if ($matched.Count -eq 0) {
                throw "${FailureCode}: Script-level ParamBlock in '${label}' is missing expected parameter '-$reqParam'."
            }
        }
    }

    return [PSCustomObject]@{
        Ok                 = $true
        ScriptPath         = $label
        HasParamBlock      = ($null -ne $ast.ParamBlock)
        DeclaredParameters = $declaredParams
        ParseErrorCount    = 0
    }
}

function Test-SamAttPowerShellParameterContracts {
    param(
        [string]$RepoRoot = ""
    )
    if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
        $RepoRoot = Split-Path -Parent $PSScriptRoot
    }
    $RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot)

    $moduleOnlyScripts = @(
        "scripts\BootstrapRuntime.ps1",
        "scripts\ReleaseIdentity.ps1",
        "scripts\LifecycleLock.ps1",
        "scripts\Gate7nFixtureHelper.ps1"
    )
    $requiredScripts = New-Object System.Collections.Generic.List[string]
    foreach ($reqItem in @(
        "deployment\Deploy_Sam_Att.ps1",
        "scripts\Install.ps1",
        "scripts\Configure.ps1",
        "scripts\Manage.ps1",
        "scripts\Update.ps1",
        "scripts\Backup.ps1",
        "scripts\Restore.ps1",
        "scripts\Migrate.ps1",
        "scripts\HealthCheck.ps1",
        "scripts\Uninstall.ps1",
        "scripts\RootResolver.ps1",
        "scripts\Master_Migrate_SamAtt.ps1",
        "scripts\Generate_ScannerTimeCli_Manifest.ps1",
        "scripts\BootstrapRuntime.ps1",
        "scripts\ReleaseIdentity.ps1",
        "scripts\LifecycleLock.ps1",
        "scripts\Gate7nFixtureHelper.ps1",
        "scripts\Stage_Build_Sam_Att.ps1",
        "scripts\UpdateWorker.ps1",
        "scripts\Register_UpdateWorker.ps1",
        "scripts\Upgrade_Production_Safe.ps1",
        "scripts\Build_SamDev_V14_Package_CI.ps1",
        "scripts\Build_And_Verify_ScannerTimeCli_CI.ps1",
        "scripts\Test_Parallel_CollectAll_CI.ps1",
        "scripts\Test_Gate7n_Targeted_CI.ps1",
        "scripts\Test_Live_Lifecycle_CI.ps1",
        "scripts\Test_Sandbox_Contract_Precheck_CI.ps1",
        "scripts\Test_Staging_Contract_And_Live_CI.ps1",
        "scripts\Test_Windows_Upgrade_CI.ps1",
        "scripts\Test_Workflow_PowerShell_Ast.ps1",
        "scripts\Build_Verify_Release_CI.ps1",
        "scripts\migration\Install_Sam_Att.ps1",
        "scripts\migration\Deploy_Sam_Att.ps1",
        "scripts\migration\Update_Sam_Att.ps1",
        "scripts\migration\Rollback_Sam_Att.ps1",
        "scripts\migration\Backup_Sam_Att.ps1",
        "scripts\migration\Preflight_Sam_Att.ps1",
        "scripts\migration\Check_Sam_Att.ps1",
        "scripts\migration\HealthCheck_Sam_Att.ps1",
        "scripts\migration\Reconcile_BackupMetadata_Sam_Att.ps1",
        "tests\ci\Test_Reconcile_Recovery_CI.ps1"
    )) {
        [void]$requiredScripts.Add($reqItem)
    }

    # Include any additional .ps1 scripts anywhere in deployment/, scripts/, or tests/ci/ without stopping early
    foreach ($extraRootRel in @("deployment", "scripts", "tests\ci")) {
        $extraRoot = Join-Path $RepoRoot $extraRootRel
        if (Test-Path -LiteralPath $extraRoot -PathType Container) {
            foreach ($psItem in @(Get-ChildItem -LiteralPath $extraRoot -Filter "*.ps1" -File -Recurse -ErrorAction SilentlyContinue)) {
                $relItem = $psItem.FullName.Substring($RepoRoot.Length).TrimStart('\', '/').Replace('/', '\')
                if ($requiredScripts -notcontains $relItem) {
                    [void]$requiredScripts.Add($relItem)
                }
            }
        }
    }

    $contractErrors = New-Object System.Collections.Generic.List[string]
    $verifiedScripts = @()
    foreach ($relPath in $requiredScripts) {
        $fullPath = Join-Path $RepoRoot $relPath
        if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            [void]$contractErrors.Add("POWERSHELL_CONTRACT_SCRIPT_MISSING: Required PowerShell script '$relPath' not found at '$fullPath'.")
            continue
        }
        $requireTopParam = ($moduleOnlyScripts -notcontains $relPath)
        try {
            [void](Test-SamAttScriptParamBlockAst -ScriptPath $fullPath -RequireParamBlock:$requireTopParam -RequireAscii -FailureCode "POWERSHELL_SYNTAX_ERROR")
        } catch {
            [void]$contractErrors.Add($_.Exception.Message)
            continue
        }

        $rawContent = Get-Content -LiteralPath $fullPath -Raw -Encoding UTF8
        if ($rawContent -match '-LiteralPath\s+(?:"[^"\r\n]*\*[^"\r\n]*"|''[^''\r\n]*\*[^''\r\n]*''|[^\s"''\r\n]*\*[^\s"''\r\n]*)') {
            [void]$contractErrors.Add("POWERSHELL_WILDCARD_LITERALPATH_FORBIDDEN: Script '$relPath' uses wildcard '*' in -LiteralPath argument.")
            continue
        }
        $verifiedScripts += $relPath
    }

    # Verify Generate_ScannerTimeCli_Manifest.ps1 parameter contract via Get-Command
    $genManifestPath = Join-Path $RepoRoot "scripts\Generate_ScannerTimeCli_Manifest.ps1"
    if (Test-Path -LiteralPath $genManifestPath -PathType Leaf) {
        try {
            $genCmd = Get-Command -Name $genManifestPath -ErrorAction Stop
            foreach ($reqParam in @(
                "RepoRoot",
                "CiBuildOutputDir",
                "CanonicalArtifactDir",
                "BuildProvenanceOutputPath",
                "SourceCommitSha",
                "BaseCommitSha",
                "ArtifactRole",
                "ReleaseVersion",
                "HotfixId"
            )) {
                if (-not $genCmd.Parameters.ContainsKey($reqParam)) {
                    [void]$contractErrors.Add("POWERSHELL_PARAMETER_CONTRACT_MISMATCH: Generate_ScannerTimeCli_Manifest.ps1 is missing required parameter '-$reqParam'.")
                }
            }
        } catch {
            [void]$contractErrors.Add("POWERSHELL_PARAMETER_CONTRACT_MISMATCH: Unable to inspect Generate_ScannerTimeCli_Manifest.ps1: $($_.Exception.Message)")
        }
    }

    $functionContracts = @(
        @{ Name = "Assert-SamAttCoHostedIsolation"; Params = @("CandidatePath", "ServiceName", "HttpsPort", "FailureCode") },
        @{ Name = "Assert-SamAttMandatoryFunctionsLoaded"; Params = @("FunctionNames", "Context", "FailureCode") },
        @{ Name = "Resolve-SamAttPrincipalSecurityIdentifier"; Params = @("AccountName", "CustomSidMap") },
        @{ Name = "Test-SamAttDirectoryAccessRulesCompliant"; Params = @("DirectoryPath", "DirectorySecurity", "AccessRules", "ServiceSid", "RequiredServiceAccess", "RequireInheritanceToChildren", "CustomSidMap", "FailureCode") },
        @{ Name = "Initialize-SamAttScannerStateDirectory"; Params = @("SamAttRoot", "ServiceName", "ServiceAccount", "DryRun", "SimulateAclVerificationFailure", "VerifyServiceIdentityProbe", "FailureCode", "LogFilePath") },
        @{ Name = "Assert-SamAttStateDirectoryResultContract"; Params = @("Result", "ExpectedDryRun", "Context", "BootstrapPath", "FailureCode") },
        @{ Name = "Assert-SamAttScannerOperationsQuiescent"; Params = @("SamAttRoot", "FailureCode", "LogFilePath") },
        @{ Name = "Test-SamAttScriptParamBlockAst"; Params = @("ScriptPath", "ScriptText", "ExpectedParameters", "RequireParamBlock", "RequireAscii", "FailureCode") },
        @{ Name = "Invoke-SamAttRobocopyMirror"; Params = @("SourceDir", "DestDir", "CopyScope", "Mirror", "ExcludeNodeModules", "IncludeApprovedConfigTemplates", "RequireApprovedConfigTemplates", "ExtraExcludeRootDirs", "ExcludeFilePatterns", "LogFilePath", "FailureCode") },
        @{ Name = "Copy-SamAttApprovedConfigTemplates"; Params = @("SourceDir", "DestDir", "RequireAll", "LogFilePath", "FailureCode") },
        @{ Name = "Assert-SamAttApprovedConfigTemplatesComplete"; Params = @("RootDir", "ForbidExtraConfigFiles", "FailureCode") },
        @{ Name = "Invoke-SamAttForwardAncestryCheck"; Params = @("NodeExe", "VerifierRuntime", "ApprovedReleasesPath", "AppDir", "TargetCommit", "ApprovedReleaseId", "EnvFilePath", "ProofFilePath", "GitRepoDir", "NoGitHubCompare") },
        @{ Name = "Assert-SamAttScannerTimeCliIntegrity"; Params = @("RootDir", "FailureCode", "ReleaseCapability", "ExpectedCommitSha", "RequireAuthoritativeRole") },
        @{ Name = "Test-SamAttJsonStdoutSuppressed"; Params = @() },
        @{ Name = "Enter-SamAttJsonStdoutSuppression"; Params = @() },
        @{ Name = "Exit-SamAttJsonStdoutSuppression"; Params = @("PreviousValue") },
        @{ Name = "ConvertFrom-SamAttStrictJsonOutput"; Params = @("ProcessResult", "Text", "ExitCode", "RequiredFields", "RequireObject", "ThrowOnNonZeroExit", "Context", "FailureCode") }
    )
    foreach ($fc in $functionContracts) {
        $fnCmd = Get-Command -Name $fc.Name -CommandType Function -ErrorAction SilentlyContinue
        if ($null -eq $fnCmd) {
            [void]$contractErrors.Add("POWERSHELL_PARAMETER_CONTRACT_MISMATCH: Function '$($fc.Name)' is missing.")
            continue
        }
        foreach ($reqParam in @($fc.Params)) {
            if (-not $fnCmd.Parameters.ContainsKey($reqParam)) {
                [void]$contractErrors.Add("POWERSHELL_PARAMETER_CONTRACT_MISMATCH: $($fc.Name) is missing required parameter '-$reqParam'.")
            }
        }
    }

    $dryRunAssertCmd = Get-Command -Name "Assert-SamAttLiveDryRunResult" -CommandType Function -ErrorAction SilentlyContinue
    if ($null -eq $dryRunAssertCmd) {
        [void]$contractErrors.Add("POWERSHELL_PARAMETER_CONTRACT_MISMATCH: Function 'Assert-SamAttLiveDryRunResult' is missing.")
    } else {
        foreach ($reqParam in @("ProcessResult", "ExpectedCommitSha", "ExpectedPackageMode", "RequireReadOnlyVerified", "RequireAllPreconditionsVerified", "ExpectFailure", "ExpectedFailurePattern", "DiagnosticOutputPath", "Context", "FailureCode")) {
            if (-not $dryRunAssertCmd.Parameters.ContainsKey($reqParam)) {
                [void]$contractErrors.Add("POWERSHELL_PARAMETER_CONTRACT_MISMATCH: Assert-SamAttLiveDryRunResult is missing required parameter '-$reqParam'.")
            }
        }
    }

    if ($contractErrors.Count -gt 0) {
        throw ("POWERSHELL_PARAMETER_CONTRACT_FAILED ({0} error(s)):`n - {1}" -f $contractErrors.Count, ($contractErrors.ToArray() -join "`n - "))
    }

    return [PSCustomObject]@{
        Ok              = $true
        VerifiedScripts = $verifiedScripts
        CheckedCount    = $verifiedScripts.Count
    }
}

# ============================================================================
# SAM-DEV V1.4 Unified Standalone Helpers (Registered in BootstrapRuntime)
# ============================================================================

function Assert-SamAttUnifiedNoReparsePoint {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [string]$FailureCode = "SYMLINK_OR_JUNCTION_FORBIDDEN"
    )
    if ([string]::IsNullOrWhiteSpace($TargetPath)) { return }
    $current = [System.IO.Path]::GetFullPath($TargetPath)
    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "${FailureCode}: Path '$current' is a symbolic link or junction."
            }
        }
        $parent = Split-Path -Parent $current
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

function Assert-SamAttUnifiedPathWithinRoot {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [Parameter(Mandatory = $true)][string]$CandidatePath,
        [string]$Label = "TargetPath"
    )
    if ([string]::IsNullOrWhiteSpace($BaseDir) -or [string]::IsNullOrWhiteSpace($CandidatePath)) {
        throw "INVALID_PATH_BOUNDARY: $Label and BaseDir must not be empty."
    }
    $resolvedBase = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/')
    $combined = if ([System.IO.Path]::IsPathRooted($CandidatePath)) {
        $CandidatePath
    } else {
        Join-Path $resolvedBase $CandidatePath
    }
    $resolvedCandidate = [System.IO.Path]::GetFullPath($combined)
    if ($resolvedCandidate.Equals($resolvedBase, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $resolvedCandidate
    }
    $prefix = $resolvedBase + [System.IO.Path]::DirectorySeparatorChar
    if (-not $resolvedCandidate.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "PATH_TRAVERSAL_REJECTED: $Label '$CandidatePath' escapes allowed root '$resolvedBase'."
    }
    return $resolvedCandidate
}

function Resolve-SamAttToolkitLayout {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CallerScriptRoot
    )
    if ([string]::IsNullOrWhiteSpace($CallerScriptRoot)) {
        throw "TOOLKIT_LAYOUT_INVALID: CallerScriptRoot must not be empty."
    }
    $resolved = [System.IO.Path]::GetFullPath($CallerScriptRoot).TrimEnd('\', '/')
    $leaf = Split-Path -Leaf $resolved
    $parent = Split-Path -Parent $resolved
    $parentLeaf = if (-not [string]::IsNullOrWhiteSpace($parent)) { Split-Path -Leaf $parent } else { "" }

    if ($leaf -ieq "migration" -and $parentLeaf -ieq "scripts") {
        $scriptsDir = $parent
        $toolkitRoot = Split-Path -Parent $scriptsDir
        $migrationDir = $resolved
        $layoutType = "ScriptsMigration"
        $hasLocalScriptsDir = $true
    } elseif ($leaf -ieq "scripts") {
        $scriptsDir = $resolved
        $toolkitRoot = $parent
        $migrationDir = Join-Path $scriptsDir "migration"
        $layoutType = "Scripts"
        $hasLocalScriptsDir = $true
    } elseif ($leaf -ieq "worker") {
        $scriptsDir = Join-Path $resolved "scripts"
        $toolkitRoot = $parent
        $migrationDir = $resolved
        $layoutType = "Worker"
        $hasLocalScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
    } else {
        $toolkitRoot = $resolved
        $scriptsDir = Join-Path $resolved "scripts"
        $migCandidate = Join-Path $scriptsDir "migration"
        $migrationDir = if (Test-Path -LiteralPath $migCandidate -PathType Container) { $migCandidate } else { $resolved }
        $layoutType = "Root"
        $hasLocalScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
    }

    return [PSCustomObject]@{
        ToolkitRoot        = $toolkitRoot
        ScriptsDir         = $scriptsDir
        MigrationDir       = $migrationDir
        CallerScriptRoot   = $resolved
        LayoutType         = $layoutType
        HasLocalScriptsDir = $hasLocalScriptsDir
    }
}

function Resolve-SamAttApplicationRoot {
    [CmdletBinding()]
    param(
        [string]$ApplicationRoot = "",
        [string]$CallerScriptRoot = ""
    )
    $candidate = $ApplicationRoot
    if ([string]::IsNullOrWhiteSpace($candidate) -and (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_ROOT))) {
        $candidate = $env:SAM_ATT_ROOT
    }
    if ([string]::IsNullOrWhiteSpace($candidate) -and (-not [string]::IsNullOrWhiteSpace($CallerScriptRoot))) {
        $resolvedScriptRoot = [System.IO.Path]::GetFullPath($CallerScriptRoot).TrimEnd('\', '/')
        $leafName = Split-Path -Leaf $resolvedScriptRoot
        $parentDir = Split-Path -Parent $resolvedScriptRoot
        $parentLeaf = if (-not [string]::IsNullOrWhiteSpace($parentDir)) { Split-Path -Leaf $parentDir } else { "" }
        if ($leafName -ieq "migration" -and $parentLeaf -ieq "scripts") {
            $candidate = Split-Path -Parent $parentDir
        } elseif ($leafName -ieq "App" -or $leafName -ieq "scripts" -or $leafName -ieq "Tools") {
            if ((Test-Path -LiteralPath (Join-Path $parentDir "application-manifest.json") -PathType Leaf) -or
                (Test-Path -LiteralPath (Join-Path $parentDir "package.json") -PathType Leaf)) {
                $candidate = $parentDir
            } else {
                $candidate = $parentDir
            }
        } else {
            $candidate = $resolvedScriptRoot
        }
    }
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        throw "APPLICATION_ROOT_UNRESOLVED: Specify -ApplicationRoot, SAM_ATT_ROOT, or -CallerScriptRoot (implicit CWD fallback is forbidden)."
    }
    $fullRoot = [System.IO.Path]::GetFullPath($candidate).TrimEnd('\', '/')
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $fullRoot -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN"
    return $fullRoot
}

function Get-SamAttUnifiedPaths {
    [CmdletBinding()]
    param(
        [string]$ApplicationRoot = "",
        [string]$CallerScriptRoot = "",
        [string]$ExternalBackupDestination = ""
    )
    $root = Resolve-SamAttApplicationRoot -ApplicationRoot $ApplicationRoot -CallerScriptRoot $CallerScriptRoot
    $appDir     = Join-Path $root "App"
    $configDir  = Join-Path $root "Config"
    $runtimeDir = Join-Path $root "Runtime"
    $serviceDir = Join-Path $root "Service"
    $certsDir   = Join-Path $root "Certs"
    $dataDir    = Join-Path $root "Data"
    $stateDir   = Join-Path $root "State"
    $logsDir    = Join-Path $root "Logs"
    $updateDir  = Join-Path $root "Update"
    $backupsDir = Join-Path $root "Backups"
    $toolsDir   = Join-Path $root "Tools"
    $docsDir    = Join-Path $root "Docs"

    $resolvedExternalBackup = ""
    if (-not [string]::IsNullOrWhiteSpace($ExternalBackupDestination)) {
        $resolvedExternalBackup = [System.IO.Path]::GetFullPath($ExternalBackupDestination)
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $resolvedExternalBackup -FailureCode "BACKUP_EXTERNAL_SYMLINK_FORBIDDEN"
    }

    return [PSCustomObject]@{
        ArchitectureStandard      = "SAM-DEV V1.4"
        ApplicationRoot           = $root
        AppDir                    = $appDir
        AppFrontendDir            = (Join-Path $appDir "Frontend")
        AppBackendDir             = (Join-Path $appDir "Backend")
        AppDependenciesDir        = (Join-Path $appDir "ApplicationDependencies")
        ConfigDir                 = $configDir
        EnvFilePath               = (Join-Path $configDir ".env")
        CentralConfigPath         = (Join-Path $configDir "application.config.json")
        RuntimeDir                = $runtimeDir
        RuntimeNodeDir            = (Join-Path $runtimeDir "Node")
        RuntimeComponentsDir      = (Join-Path $runtimeDir "RequiredRuntimeComponents")
        ServiceDir                = $serviceDir
        ServiceWinSWDir           = (Join-Path $serviceDir "WinSW")
        ServiceConfigDir          = (Join-Path $serviceDir "ServiceConfiguration")
        ServiceXmlPath            = (Join-Path $serviceDir "ServiceConfiguration\SamAttV2Standalone.xml")
        CertsDir                  = $certsDir
        TlsCertPath               = (Join-Path $certsDir "server.crt")
        TlsKeyPath                = (Join-Path $certsDir "server.key")
        BackupKeyPath             = (Join-Path $certsDir "backup-archive.key")
        DataDir                   = $dataDir
        StateDir                  = $stateDir
        AutomationStateDir        = (Join-Path $stateDir "automation")
        LogsDir                   = $logsDir
        UpdateDir                 = $updateDir
        UpdateEngineDir           = (Join-Path $updateDir "Engine")
        UpdateDownloadsDir        = (Join-Path $updateDir "Downloads")
        UpdateReleasesDir         = (Join-Path $updateDir "Releases")
        UpdateStagingDir          = (Join-Path $updateDir "Staging")
        UpdateRequestsDir         = (Join-Path $updateDir "Requests")
        UpdatePendingDir          = (Join-Path $updateDir "Requests\pending")
        UpdateProcessingDir       = (Join-Path $updateDir "Requests\processing")
        UpdateProcessedDir        = (Join-Path $updateDir "Requests\processed")
        UpdateRejectedDir         = (Join-Path $updateDir "Requests\rejected")
        UpdateLedgerDir           = (Join-Path $updateDir "Requests\ledger")
        UpdatePolicyDir           = (Join-Path $updateDir "Policy")
        UpdateHistoryDir          = (Join-Path $updateDir "History")
        ApprovedReleasesPath      = (Join-Path $updateDir "Policy\approved-releases.json")
        BackupsDir                = $backupsDir
        BackupsApplicationDir     = (Join-Path $backupsDir "Application")
        BackupsDatabaseDir        = (Join-Path $backupsDir "Database")
        BackupsFullDir            = (Join-Path $backupsDir "Full")
        ExternalBackupDestination = $resolvedExternalBackup
        ToolsDir                  = $toolsDir
        DocsDir                   = $docsDir
        LifecycleLockPath         = (Join-Path $stateDir "lifecycle.lock")
        ManifestPath              = (Join-Path $root "application-manifest.json")
        ReleaseManifestPath       = (Join-Path $appDir "release-manifest.json")
    }
}

function Initialize-SamAttUnifiedDirectoryTree {
    [CmdletBinding(SupportsShouldProcess = $true)]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [switch]$DryRun
    )
    $allDirs = @(
        $Paths.ApplicationRoot, $Paths.AppDir, $Paths.AppFrontendDir, $Paths.AppBackendDir,
        $Paths.AppDependenciesDir, $Paths.ConfigDir, $Paths.RuntimeDir, $Paths.RuntimeNodeDir,
        $Paths.RuntimeComponentsDir, $Paths.ServiceDir, $Paths.ServiceWinSWDir, $Paths.ServiceConfigDir,
        $Paths.CertsDir, $Paths.DataDir, $Paths.StateDir, $Paths.AutomationStateDir, $Paths.LogsDir,
        $Paths.UpdateDir, $Paths.UpdateEngineDir, $Paths.UpdateDownloadsDir, $Paths.UpdateReleasesDir,
        $Paths.UpdateStagingDir, $Paths.UpdateRequestsDir, $Paths.UpdatePendingDir, $Paths.UpdateProcessingDir,
        $Paths.UpdateProcessedDir, $Paths.UpdateRejectedDir, $Paths.UpdateLedgerDir, $Paths.UpdatePolicyDir,
        $Paths.UpdateHistoryDir, $Paths.BackupsDir, $Paths.BackupsApplicationDir, $Paths.BackupsDatabaseDir,
        $Paths.BackupsFullDir, $Paths.ToolsDir, $Paths.DocsDir
    )
    $createdDirs = New-Object System.Collections.Generic.List[string]
    foreach ($dir in $allDirs) {
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $dir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN"
        if (-not (Test-Path -LiteralPath $dir)) {
            if (-not $DryRun -and -not $WhatIfPreference) {
                New-Item -ItemType Directory -Path $dir -Force | Out-Null
            }
            [void]$createdDirs.Add($dir)
        }
    }
    return $createdDirs
}

function Resolve-SamAttPreferredNodeRuntime {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [string]$ExplicitNodeExe = ""
    )
    $candidates = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($ExplicitNodeExe)) { [void]$candidates.Add($ExplicitNodeExe) }
    if (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_RUNTIME_NODE_PATH)) { [void]$candidates.Add($env:SAM_ATT_RUNTIME_NODE_PATH) }
    [void]$candidates.Add((Join-Path $Paths.RuntimeNodeDir "node.exe"))
    $pathCmd = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $pathCmd -and -not [string]::IsNullOrWhiteSpace($pathCmd.Source)) { [void]$candidates.Add($pathCmd.Source) }
    [void]$candidates.Add("C:\Program Files\nodejs\node.exe")
    [void]$candidates.Add("D:\Program Files\nodejs\node.exe")
    foreach ($cand in $candidates) {
        if ([string]::IsNullOrWhiteSpace($cand) -or (-not (Test-Path -LiteralPath $cand -PathType Leaf))) { continue }
        try {
            $verRaw = & $cand -v 2>$null
            $verClean = ([string]$verRaw).Trim().TrimStart('v', 'V')
            $major = 0
            if ([int]::TryParse(($verClean.Split('.')[0]), [ref]$major)) {
                if ($major -ge 22 -and $major -lt 27) {
                    $isPrivate = $cand.StartsWith($Paths.RuntimeNodeDir, [System.StringComparison]::OrdinalIgnoreCase)
                    return [PSCustomObject]@{
                        Found          = $true
                        ExecutablePath = [System.IO.Path]::GetFullPath($cand)
                        Version        = "v$verClean"
                        IsPrivate      = $isPrivate
                    }
                }
            }
        } catch { }
    }
    return [PSCustomObject]@{ Found = $false; ExecutablePath = ""; Version = ""; IsPrivate = $false }
}

function ConvertFrom-SamAttDotEnvSafe {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$EnvFilePath)
    $map = @{}
    if (-not (Test-Path -LiteralPath $EnvFilePath -PathType Leaf)) { return $map }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $EnvFilePath -FailureCode "ENV_SYMLINK_FORBIDDEN"
    $lines = [System.IO.File]::ReadAllLines($EnvFilePath, [System.Text.Encoding]::UTF8)
    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith("#")) { continue }
        $idx = $line.IndexOf('=')
        if ($idx -le 0) { continue }
        $key = $line.Substring(0, $idx).Trim()
        $val = $line.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"') -and $val.Length -ge 2) -or
            ($val.StartsWith("'") -and $val.EndsWith("'") -and $val.Length -ge 2)) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        $map[$key] = $val
    }
    return $map
}

function Protect-SamAttTlsDiagnosticText {
    param([AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $Text,
        '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----',
        '[REDACTED_PRIVATE_KEY]'
    )
    if (Get-Command Protect-SamAttLogText -CommandType Function -ErrorAction SilentlyContinue) {
        $clean = Protect-SamAttLogText -Text $clean
    }
    return $clean.Trim()
}

function Test-SamAttTlsFixtureViaNode {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$CertPath,
        [Parameter(Mandatory = $true)][string]$KeyPath,
        [string]$TempDir = "",
        [switch]$VerifyHttpsHandshake,
        [string]$FailureCode = "TLS_FIXTURE_VERIFICATION_FAILED"
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or (-not [System.IO.Path]::IsPathRooted($NodeExe)) -or (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf))) {
        throw "${FailureCode}: Absolute Node.js executable not found at '$NodeExe'."
    }
    if ([string]::IsNullOrWhiteSpace($CertPath) -or (-not (Test-Path -LiteralPath $CertPath -PathType Leaf))) {
        throw "${FailureCode}: Certificate file missing at '$CertPath'."
    }
    if ([string]::IsNullOrWhiteSpace($KeyPath) -or (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf))) {
        throw "${FailureCode}: Private key file missing at '$KeyPath'."
    }
    $certLen = (Get-Item -LiteralPath $CertPath).Length
    $keyLen = (Get-Item -LiteralPath $KeyPath).Length
    if ($certLen -le 0 -or $keyLen -le 0) {
        throw "${FailureCode}: Generated TLS fixture is empty (certBytes=$certLen, keyBytes=$keyLen)."
    }

    $effectiveTempDir = if (-not [string]::IsNullOrWhiteSpace($TempDir)) { $TempDir } else { [System.IO.Path]::GetTempPath() }
    if (-not (Test-Path -LiteralPath $effectiveTempDir -PathType Container)) {
        New-Item -ItemType Directory -Path $effectiveTempDir -Force | Out-Null
    }
    $utf8NoBomLocal = New-Object System.Text.UTF8Encoding($false)
    $verifyScriptPath = Join-Path $effectiveTempDir ("sam_att_tls_verify_" + [Guid]::NewGuid().ToString("N") + ".js")
    $verifyJs = @'
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const tls = require('tls');
const https = require('https');

const args = process.argv.slice(2);
const certPath = args[0];
const keyPath = args[1];
const verifyHandshake = args.includes('--verify-handshake');

if (!certPath || !keyPath) {
  console.error('MISSING_VERIFY_ARGUMENTS');
  process.exit(2);
}

const certPem = fs.readFileSync(certPath, 'utf8');
const keyPem = fs.readFileSync(keyPath, 'utf8');
if (!certPem.trim() || !keyPem.trim()) {
  console.error('EMPTY_TLS_FIXTURE_CONTENT');
  process.exit(3);
}
if (!certPem.includes('-----BEGIN CERTIFICATE-----')) {
  console.error('INVALID_CERT_PEM_HEADER');
  process.exit(3);
}
if (!/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(keyPem)) {
  console.error('INVALID_KEY_PEM_HEADER');
  process.exit(3);
}

const x509 = new crypto.X509Certificate(certPem);
const privateKey = crypto.createPrivateKey(keyPem);
if (!x509.checkPrivateKey(privateKey)) {
  console.error('CERT_PRIVATE_KEY_MISMATCH');
  process.exit(4);
}

const subject = String(x509.subject || '');
if (!/(?:^|[\r\n,])\s*CN\s*=\s*localhost\b/i.test(subject)) {
  console.error('CERT_SUBJECT_NOT_LOCALHOST:' + subject);
  process.exit(5);
}

const san = String(x509.subjectAltName || '');
if (!/\bDNS\s*:\s*localhost\b/i.test(san)) {
  console.error('CERT_SAN_MISSING_LOCALHOST:' + san);
  process.exit(5);
}
if (typeof x509.checkHost === 'function' && !x509.checkHost('localhost')) {
  console.error('CERT_CHECKHOST_FAILED:' + san);
  process.exit(5);
}

const nowMs = Date.now();
const validFromMs = Date.parse(x509.validFrom);
const validToMs = Date.parse(x509.validTo);
if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs) || nowMs < validFromMs || nowMs >= validToMs) {
  console.error('CERT_VALIDITY_WINDOW_INVALID:' + x509.validFrom + '..' + x509.validTo);
  process.exit(6);
}

tls.createSecureContext({ cert: certPem, key: keyPem });

function emitVerified(handshakeStatus) {
  console.log(
    'TLS_FIXTURE_VERIFIED|' +
      subject.replace(/\r?\n/g, ',') +
      '|' +
      san +
      '|' +
      x509.validFrom +
      '|' +
      x509.validTo +
      '|SHA256=' +
      x509.fingerprint256 +
      '|HANDSHAKE=' +
      handshakeStatus
  );
}

if (!verifyHandshake) {
  emitVerified('SKIPPED');
  process.exit(0);
}

const server = https.createServer({ cert: certPem, key: keyPem }, (req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, tls: 'VERIFIED', path: req.url || '/' }));
});

server.on('error', (err) => {
  console.error('TLS_HANDSHAKE_SERVER_ERROR:' + (err && err.message ? err.message : String(err)));
  process.exit(7);
});

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  const req = https.request(
    {
      host: '127.0.0.1',
      port,
      path: '/tls-fixture-handshake',
      method: 'GET',
      ca: [certPem],
      rejectUnauthorized: true,
      servername: 'localhost',
      timeout: 5000
    },
    (res) => {
      const peer = res.socket && typeof res.socket.getPeerCertificate === 'function' ? res.socket.getPeerCertificate() : null;
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        server.close(() => {
          if (res.statusCode !== 200) {
            console.error('TLS_HANDSHAKE_HTTP_STATUS_INVALID:' + res.statusCode);
            process.exit(8);
          }
          if (!peer || peer.fingerprint256 !== x509.fingerprint256) {
            console.error('TLS_HANDSHAKE_PEER_MISMATCH');
            process.exit(8);
          }
          emitVerified('HTTP_200');
          process.exit(0);
        });
      });
    }
  );
  req.on('timeout', () => {
    req.destroy(new Error('HTTPS handshake timeout'));
  });
  req.on('error', (err) => {
    server.close(() => {
      console.error('TLS_HANDSHAKE_REQUEST_ERROR:' + (err && err.message ? err.message : String(err)));
      process.exit(9);
    });
  });
  req.end();
});
'@

    $nodeArgs = New-Object System.Collections.Generic.List[string]
    [void]$nodeArgs.Add($verifyScriptPath)
    [void]$nodeArgs.Add([System.IO.Path]::GetFullPath($CertPath))
    [void]$nodeArgs.Add([System.IO.Path]::GetFullPath($KeyPath))
    if ($VerifyHttpsHandshake) {
        [void]$nodeArgs.Add("--verify-handshake")
    }

    try {
        [System.IO.File]::WriteAllText($verifyScriptPath, ($verifyJs.Replace("`r`n", "`n") + "`n"), $utf8NoBomLocal)
        $res = Invoke-SamAttNativeCommand -Executable ([System.IO.Path]::GetFullPath($NodeExe)) -Arguments $nodeArgs.ToArray() -WorkingDirectory $effectiveTempDir -AllowNonZeroExit -FailureCode $FailureCode
        $safeOut = Protect-SamAttTlsDiagnosticText -Text $res.StdOut
        $safeErr = Protect-SamAttTlsDiagnosticText -Text $res.StdErr
        if ($res.ExitCode -ne 0 -or ($res.StdOut -notmatch 'TLS_FIXTURE_VERIFIED\|')) {
            throw "${FailureCode}: TLS fixture verification failed (Exit=$($res.ExitCode)). StdOut=$safeOut StdErr=$safeErr"
        }
        return [PSCustomObject]@{
            Ok             = $true
            Summary        = $safeOut
            CertPath       = [System.IO.Path]::GetFullPath($CertPath)
            KeyPath        = [System.IO.Path]::GetFullPath($KeyPath)
            HandshakeTested = [bool]$VerifyHttpsHandshake
        }
    } finally {
        if (Test-Path -LiteralPath $verifyScriptPath -PathType Leaf) {
            Remove-Item -LiteralPath $verifyScriptPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function New-SamAttSelfSignedTlsFixtureViaNode {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$CertPath,
        [Parameter(Mandatory = $true)][string]$KeyPath,
        [string]$TempDir = "",
        [switch]$VerifyHttpsHandshake,
        [string]$FailureCode = "TLS_FIXTURE_GENERATION_FAILED"
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or (-not [System.IO.Path]::IsPathRooted($NodeExe)) -or (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf))) {
        throw "${FailureCode}: Absolute Node.js executable not found at '$NodeExe'."
    }
    if ([string]::IsNullOrWhiteSpace($CertPath) -or [string]::IsNullOrWhiteSpace($KeyPath)) {
        throw "${FailureCode}: CertPath and KeyPath are required."
    }

    $resolvedNodeExe = [System.IO.Path]::GetFullPath($NodeExe)
    $resolvedCertPath = [System.IO.Path]::GetFullPath($CertPath)
    $resolvedKeyPath = [System.IO.Path]::GetFullPath($KeyPath)
    $certParent = Split-Path -Parent $resolvedCertPath
    $keyParent = Split-Path -Parent $resolvedKeyPath
    if (-not (Test-Path -LiteralPath $certParent -PathType Container)) {
        throw "${FailureCode}: Certificate output directory not found at '$certParent'."
    }
    if (-not (Test-Path -LiteralPath $keyParent -PathType Container)) {
        throw "${FailureCode}: Private key output directory not found at '$keyParent'."
    }

    $effectiveTempDir = if (-not [string]::IsNullOrWhiteSpace($TempDir)) { $TempDir } else { [System.IO.Path]::GetTempPath() }
    if (-not (Test-Path -LiteralPath $effectiveTempDir -PathType Container)) {
        New-Item -ItemType Directory -Path $effectiveTempDir -Force | Out-Null
    }

    $utf8NoBomLocal = New-Object System.Text.UTF8Encoding($false)
    $certExistedBefore = Test-Path -LiteralPath $resolvedCertPath -PathType Leaf
    $keyExistedBefore = Test-Path -LiteralPath $resolvedKeyPath -PathType Leaf
    $tempScriptPath = Join-Path $effectiveTempDir ("sam_att_tls_gen_" + [Guid]::NewGuid().ToString("N") + ".js")
    $succeeded = $false

    $certGenJs = @'
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const [certP, keyP] = process.argv.slice(2);
if (!certP || !keyP) {
  console.error('MISSING_CERT_OR_KEY_PATH');
  process.exit(2);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});
fs.writeFileSync(keyP, privateKey, 'utf8');

const encLen = (n) => (n < 128 ? Buffer.from([n]) : (n <= 255 ? Buffer.from([0x81, n]) : Buffer.from([0x82, (n >> 8) & 255, n & 255])));
const tag = (t, b) => Buffer.concat([Buffer.from([t]), encLen(b.length), b]);
const seq = (a) => tag(0x30, Buffer.concat(a));
const set = (a) => tag(0x31, Buffer.concat(a));
const intB = (b) => {
  let s = b;
  while (s.length > 1 && s[0] === 0 && (s[1] & 0x80) === 0) s = s.subarray(1);
  if (s[0] & 0x80) s = Buffer.concat([Buffer.from([0]), s]);
  return tag(0x02, s);
};
const oid = (a) => tag(0x06, Buffer.from(a));
const utf = (s) => tag(0x0c, Buffer.from(s, 'utf8'));
const utc = (d) => tag(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z', 'ascii'));

const serial = crypto.randomBytes(8);
serial[0] = (serial[0] & 0x7f) | 0x01;
const alg = seq([oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), tag(0x05, Buffer.alloc(0))]);
const name = seq([set([seq([oid([0x55, 0x04, 0x03]), utf('localhost')])])]);
const sanValue = seq([
  tag(0x82, Buffer.from('localhost', 'ascii')),
  tag(0x87, Buffer.from([127, 0, 0, 1]))
]);
const sanExt = seq([oid([0x55, 0x1d, 0x11]), tag(0x04, sanValue)]);
const exts = tag(0xa3, seq([sanExt]));
const now = new Date(Date.now() - 300000);
const later = new Date(Date.now() + 86400000 * 365);
const tbs = seq([
  tag(0xa0, intB(Buffer.from([2]))),
  intB(serial),
  alg,
  name,
  seq([utc(now), utc(later)]),
  name,
  publicKey,
  exts
]);
const sig = crypto.sign('sha256', tbs, privateKey);
const der = seq([tbs, alg, tag(0x03, Buffer.concat([Buffer.from([0]), sig]))]);
const pem = '-----BEGIN CERTIFICATE-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
fs.writeFileSync(certP, pem, 'utf8');
console.log('CERT_GENERATED_OK');
'@

    try {
        [System.IO.File]::WriteAllText($tempScriptPath, ($certGenJs.Replace("`r`n", "`n") + "`n"), $utf8NoBomLocal)
        $genRes = Invoke-SamAttNativeCommand -Executable $resolvedNodeExe -Arguments @($tempScriptPath, $resolvedCertPath, $resolvedKeyPath) -WorkingDirectory $effectiveTempDir -AllowNonZeroExit -FailureCode $FailureCode
        if ($genRes.ExitCode -ne 0 -or ($genRes.StdOut -notmatch 'CERT_GENERATED_OK')) {
            $safeOut = Protect-SamAttTlsDiagnosticText -Text $genRes.StdOut
            $safeErr = Protect-SamAttTlsDiagnosticText -Text $genRes.StdErr
            throw "${FailureCode}: Node.js TLS generator exited with code $($genRes.ExitCode). StdOut=$safeOut StdErr=$safeErr"
        }
        $verifyRes = Test-SamAttTlsFixtureViaNode -NodeExe $resolvedNodeExe -CertPath $resolvedCertPath -KeyPath $resolvedKeyPath -TempDir $effectiveTempDir -VerifyHttpsHandshake:$VerifyHttpsHandshake -FailureCode $FailureCode
        $succeeded = $true
        return $verifyRes
    } finally {
        if (Test-Path -LiteralPath $tempScriptPath -PathType Leaf) {
            Remove-Item -LiteralPath $tempScriptPath -Force -ErrorAction SilentlyContinue
        }
        if (-not $succeeded) {
            if ((-not $certExistedBefore) -and (Test-Path -LiteralPath $resolvedCertPath -PathType Leaf)) {
                Remove-Item -LiteralPath $resolvedCertPath -Force -ErrorAction SilentlyContinue
            }
            if ((-not $keyExistedBefore) -and (Test-Path -LiteralPath $resolvedKeyPath -PathType Leaf)) {
                Remove-Item -LiteralPath $resolvedKeyPath -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

function Test-SamAttPs51CryptoApiCompatibility {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [string]$FailureCode = "PS51_UNSUPPORTED_CRYPTO_API"
    )
    if ([string]::IsNullOrWhiteSpace($RepoRoot) -or (-not (Test-Path -LiteralPath $RepoRoot -PathType Container))) {
        throw "${FailureCode}: RepoRoot '$RepoRoot' not found."
    }
    $resolvedRoot = [System.IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
    $bannedApis = @(
        ('ExportPkcs8' + 'PrivateKey'),
        ('ExportRSA' + 'PrivateKey'),
        ('ExportCertificate' + 'Pem'),
        ('ExportPkcs8' + 'PrivateKeyPem'),
        ('ImportFrom' + 'Pem'),
        ('CreateFrom' + 'Pem'),
        ('Export' + 'Parameters')
    )
    $psFiles = @(
        Get-ChildItem -LiteralPath (Join-Path $resolvedRoot "scripts") -Filter "*.ps1" -Recurse -File
    )
    $ciDir = Join-Path $resolvedRoot "tests\ci"
    if (Test-Path -LiteralPath $ciDir -PathType Container) {
        $psFiles += @(Get-ChildItem -LiteralPath $ciDir -Filter "*.ps1" -Recurse -File)
    }
    $violations = New-Object System.Collections.Generic.List[string]
    foreach ($f in $psFiles) {
        $txt = [System.IO.File]::ReadAllText($f.FullName, [System.Text.Encoding]::UTF8)
        $rel = $f.FullName.Substring($resolvedRoot.Length).TrimStart('\', '/')
        foreach ($api in $bannedApis) {
            if ($txt -match ('\b' + [regex]::Escape($api) + '\b')) {
                [void]$violations.Add(("{0}:{1}" -f $rel, $api))
            }
        }
    }
    if ($violations.Count -gt 0) {
        throw "${FailureCode}: Forbidden .NET Core/8+ cryptography API(s) found in PowerShell scripts: $($violations -join ', ')"
    }
    return [PSCustomObject]@{
        Ok           = $true
        CheckedCount = $psFiles.Count
        BannedApis   = $bannedApis
    }
}

function Protect-SamAttDryRunDiagnosticText {
    [CmdletBinding()]
    param(
        [AllowEmptyString()][string]$Text = "",
        [int]$MaxLength = 4000
    )
    if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
    $clean = [string]$Text
    $clean = Protect-SamAttTlsDiagnosticText -Text $clean
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $clean,
        '(?i)\b(SAM_ATT_ANCESTRY_PROOF_SECRET|SAM_ATT_DB_PASSWORD|HOSOFFICE_DB_PASSWORD|SCANNER_INGEST_SHARED_TOKEN|JWT_SECRET|GITHUB_TOKEN|GH_TOKEN|AUTH_TOKEN|COOKIE|SET-COOKIE)\b\s*([:=])\s*([^\r\n\s"'']+|"[^"]*"|''[^'']*'')',
        '$1$2***REDACTED***'
    )
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $clean,
        '(?i)"(jwtSecret|dbPassword|hosofficePassword|githubToken|ancestryProofSecret|scannerToken|password|secret|token|authorization)"\s*:\s*"[^"]*"',
        '"$1":"***REDACTED***"'
    )
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $clean,
        '(?i)\b(github_pat_[A-Za-z0-9_]{10,}|gh[pous]_[A-Za-z0-9_]{10,})',
        '***REDACTED***'
    )
    if ($MaxLength -gt 0 -and $clean.Length -gt $MaxLength) {
        $clean = $clean.Substring(0, $MaxLength) + "... [TRUNCATED]"
    }
    return $clean.Trim()
}

function Assert-SamAttLiveDryRunResult {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $false)][object]$ProcessResult,
        [string]$ExpectedCommitSha = "",
        [string]$ExpectedPackageMode = "",
        [switch]$RequireReadOnlyVerified,
        [switch]$RequireAllPreconditionsVerified,
        [switch]$ExpectFailure,
        [string]$ExpectedFailurePattern = "",
        [string]$DiagnosticOutputPath = "",
        [string]$Context = "LiveDryRun",
        [string]$FailureCode = "LIVE_DRYRUN_CONTRACT_FAILED",
        [int]$DurationMs = -1
    )

    $readDynProp = {
        param([object]$Obj, [string]$PropName)
        if ($null -eq $Obj) { return $null }
        if ($Obj -is [System.Collections.IDictionary]) {
            if ($Obj.Contains($PropName)) { return $Obj[$PropName] }
            return $null
        }
        if ($null -ne $Obj.PSObject -and $null -ne $Obj.PSObject.Properties[$PropName]) {
            return $Obj.PSObject.Properties[$PropName].Value
        }
        return $null
    }
    $hasDynProp = {
        param([object]$Obj, [string]$PropName)
        if ($null -eq $Obj) { return $false }
        if ($Obj -is [System.Collections.IDictionary]) { return $Obj.Contains($PropName) }
        if ($null -ne $Obj.PSObject) { return ($null -ne $Obj.PSObject.Properties[$PropName]) }
        return $false
    }

    $exitCodeVal = [int]-1
    $rawStdOut = ""
    $rawStdErr = ""
    $effectiveDurationMs = $DurationMs
    if ($null -ne $ProcessResult) {
        $rawExit = & $readDynProp $ProcessResult "ExitCode"
        if ($null -ne $rawExit) { $exitCodeVal = [int]$rawExit }
        $rawStdOut = [string](& $readDynProp $ProcessResult "StdOut")
        $rawStdErr = [string](& $readDynProp $ProcessResult "StdErr")
        if ($effectiveDurationMs -lt 0) {
            $rawDur = & $readDynProp $ProcessResult "DurationMs"
            if ($null -ne $rawDur) { $effectiveDurationMs = [int]$rawDur }
        }
    }

    $safeStdOut = Protect-SamAttDryRunDiagnosticText -Text $rawStdOut -MaxLength 6000
    $safeStdErr = Protect-SamAttDryRunDiagnosticText -Text $rawStdErr -MaxLength 4000

    $parsed = $null
    $parseError = ""
    $trimmedStdOut = if ($null -eq $rawStdOut) { "" } else { $rawStdOut.Trim() }
    if (-not [string]::IsNullOrWhiteSpace($trimmedStdOut)) {
        if (-not ($trimmedStdOut.StartsWith("{") -and $trimmedStdOut.EndsWith("}"))) {
            $parseError = "Mixed non-JSON console output detected on DryRun stdout."
        } else {
            try {
                $candidateParsed = $trimmedStdOut | ConvertFrom-Json
                if ($null -ne $candidateParsed -and (-not ($candidateParsed -is [System.Array])) -and (($candidateParsed -is [PSCustomObject]) -or ($candidateParsed -is [System.Collections.IDictionary]))) {
                    $parsed = $candidateParsed
                } else {
                    $parseError = "Parsed stdout JSON is not a single object."
                }
            } catch {
                $parseError = [string]$_.Exception.Message
            }
        }
    }

    $requiredTopFields = @(
        "ok",
        "dryRun",
        "readOnlyVerified",
        "allPreconditionsVerified",
        "failedChecks",
        "errorCode",
        "error",
        "targetCommit",
        "packageMode",
        "migrationPlan",
        "checks"
    )
    $requiredCheckKeys = @(
        "approvedReleasePolicy",
        "releaseIdAndCommitSha",
        "artifactSha256",
        "archiveStructureAndPathSafety",
        "packageClassification",
        "releaseManifest",
        "buildProvenance",
        "fileIntegrityManifest",
        "distAssets",
        "privateRuntimeAndWinSW",
        "migrationInventoryAndPreflight",
        "lifecycleLockAvailability"
    )

    $missingTopFields = New-Object System.Collections.Generic.List[string]
    $missingCheckKeys = New-Object System.Collections.Generic.List[string]
    $nonPassingChecks = New-Object System.Collections.Generic.List[object]
    $checksDiagMap = New-Object System.Collections.Specialized.OrderedDictionary

    if ($null -ne $parsed) {
        foreach ($tf in $requiredTopFields) {
            if (-not (& $hasDynProp $parsed $tf)) {
                [void]$missingTopFields.Add($tf)
            }
        }
        $checksObj = & $readDynProp $parsed "checks"
        if ($null -ne $checksObj) {
            foreach ($ck in $requiredCheckKeys) {
                if (-not (& $hasDynProp $checksObj $ck)) {
                    [void]$missingCheckKeys.Add($ck)
                    continue
                }
                $cVal = & $readDynProp $checksObj $ck
                $cOkRaw = & $readDynProp $cVal "ok"
                $cOkBool = ($null -ne $cOkRaw -and ($cOkRaw -is [bool]) -and [bool]$cOkRaw)
                $cStatus = [string](& $readDynProp $cVal "status")
                $cDetail = Protect-SamAttDryRunDiagnosticText -Text ([string](& $readDynProp $cVal "detail")) -MaxLength 600
                $cSummary = [ordered]@{
                    ok     = $cOkBool
                    status = $cStatus
                    detail = $cDetail
                }
                $checksDiagMap[$ck] = $cSummary
                $isCheckStatusHealthy = ($cOkBool -and (-not [string]::IsNullOrWhiteSpace($cStatus)) -and ($cStatus -notmatch '^(FAIL|BLOCKED|NOT_RUN|UNREADABLE|LOCKED)'))
                if (-not $isCheckStatusHealthy) {
                    [void]$nonPassingChecks.Add([PSCustomObject]@{
                        name   = $ck
                        ok     = $cOkBool
                        status = $cStatus
                        detail = $cDetail
                    })
                }
            }
        } else {
            foreach ($ck in $requiredCheckKeys) {
                [void]$missingCheckKeys.Add($ck)
            }
        }
    }

    $okRaw = & $readDynProp $parsed "ok"
    $dryRunRaw = & $readDynProp $parsed "dryRun"
    $roRaw = & $readDynProp $parsed "readOnlyVerified"
    $allPreRaw = & $readDynProp $parsed "allPreconditionsVerified"
    $failedChecksRaw = & $readDynProp $parsed "failedChecks"
    $failedChecksArr = New-Object System.Collections.Generic.List[string]
    if ($null -ne $failedChecksRaw) {
        foreach ($fcItem in @($failedChecksRaw)) {
            if ($null -ne $fcItem -and (-not [string]::IsNullOrWhiteSpace([string]$fcItem))) {
                [void]$failedChecksArr.Add([string]$fcItem)
            }
        }
    }
    $errCodeVal = [string](& $readDynProp $parsed "errorCode")
    $errMsgSafe = Protect-SamAttDryRunDiagnosticText -Text ([string](& $readDynProp $parsed "error")) -MaxLength 1000
    $pkgModeVal = [string](& $readDynProp $parsed "packageMode")
    $targetCommitVal = [string](& $readDynProp $parsed "targetCommit")
    $migPlanObj = & $readDynProp $parsed "migrationPlan"
    $curSchemaVal = [string](& $readDynProp $migPlanObj "currentSchemaVersion")
    $mig008Val = [string](& $readDynProp $migPlanObj "migration008Status")
    $pendingMigsRaw = & $readDynProp $migPlanObj "pendingMigrations"
    $pendingMigsArr = @()
    if ($null -ne $pendingMigsRaw) {
        $pendingMigsArr = @($pendingMigsRaw | ForEach-Object { [string]$_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }
    $backupRiskVal = [string](& $readDynProp $migPlanObj "databaseBackupRiskStatus")

    $diagObject = [ordered]@{
        context                  = $Context
        capturedAtUtc            = (Get-Date).ToUniversalTime().ToString("o")
        expectFailure            = [bool]$ExpectFailure
        exitCode                 = $exitCodeVal
        durationMs               = $effectiveDurationMs
        jsonParsed               = ($null -ne $parsed)
        parseError               = $parseError
        ok                       = $okRaw
        dryRun                   = $dryRunRaw
        readOnlyVerified         = $roRaw
        allPreconditionsVerified = $allPreRaw
        packageMode              = $pkgModeVal
        targetCommit             = $targetCommitVal
        errorCode                = $errCodeVal
        error                    = $errMsgSafe
        failedChecks             = [string[]]$failedChecksArr.ToArray()
        missingTopLevelFields    = [string[]]$missingTopFields.ToArray()
        missingCheckKeys         = [string[]]$missingCheckKeys.ToArray()
        currentSchemaVersion     = $curSchemaVal
        pendingMigrations        = [string[]]$pendingMigsArr
        migration008Status       = $mig008Val
        databaseBackupRiskStatus = $backupRiskVal
        checks                   = $checksDiagMap
        stdErrExcerpt            = $safeStdErr
        stdOutExcerpt            = $safeStdOut
    }

    $violations = New-Object System.Collections.Generic.List[string]
    if ($null -eq $ProcessResult) {
        [void]$violations.Add("DRYRUN_PROCESS_RESULT_NULL: DryRun process result object is null.")
    }
    if ([string]::IsNullOrWhiteSpace($trimmedStdOut)) {
        [void]$violations.Add("EMPTY_DRYRUN_STDOUT: DryRun process emitted empty stdout.")
    }
    if ($null -eq $parsed) {
        $pe = if ([string]::IsNullOrWhiteSpace($parseError)) { "Stdout is not a valid JSON object." } else { $parseError }
        [void]$violations.Add(("MALFORMED_DRYRUN_JSON: Failed to parse DryRun JSON output ({0})." -f $pe))
    } else {
        if ($missingTopFields.Count -gt 0) {
            [void]$violations.Add(("MISSING_MANDATORY_FIELDS: DryRun JSON missing field(s): {0}." -f ($missingTopFields -join ", ")))
        }
        if ($missingCheckKeys.Count -gt 0) {
            [void]$violations.Add(("MISSING_MANDATORY_CHECK_KEYS: DryRun JSON checks object missing key(s): {0}." -f ($missingCheckKeys -join ", ")))
        }
        foreach ($boolPair in @(
            @{ Name = "ok"; Val = $okRaw },
            @{ Name = "dryRun"; Val = $dryRunRaw },
            @{ Name = "readOnlyVerified"; Val = $roRaw },
            @{ Name = "allPreconditionsVerified"; Val = $allPreRaw }
        )) {
            if ($null -eq $boolPair.Val -or (-not ($boolPair.Val -is [bool]))) {
                $tName = if ($null -eq $boolPair.Val) { "<null>" } else { $boolPair.Val.GetType().FullName }
                [void]$violations.Add(("INVALID_BOOLEAN_TYPE: Field '{0}' must be [bool], got '{1}'." -f $boolPair.Name, $tName))
            }
        }
        if (($dryRunRaw -is [bool]) -and (-not [bool]$dryRunRaw)) {
            [void]$violations.Add("DRYRUN_FLAG_FALSE: Field 'dryRun' must be true.")
        }

        if ($ExpectFailure) {
            if ($exitCodeVal -eq 0) {
                [void]$violations.Add("UNEXPECTED_ZERO_EXIT_ON_NEGATIVE: Negative DryRun unexpectedly exited with code 0.")
            }
            if (($okRaw -is [bool]) -and [bool]$okRaw) {
                [void]$violations.Add("UNEXPECTED_OK_TRUE_ON_NEGATIVE: Negative DryRun returned ok=true.")
            }
            if (($allPreRaw -is [bool]) -and [bool]$allPreRaw) {
                [void]$violations.Add("UNEXPECTED_PRECONDITIONS_TRUE_ON_NEGATIVE: Negative DryRun returned allPreconditionsVerified=true.")
            }
            if ($failedChecksArr.Count -eq 0 -and [string]::IsNullOrWhiteSpace($errCodeVal) -and [string]::IsNullOrWhiteSpace($errMsgSafe)) {
                [void]$violations.Add("NEGATIVE_MISSING_FAILURE_DETAILS: Negative DryRun failed without failedChecks, errorCode, or error message.")
            }
            if (-not [string]::IsNullOrWhiteSpace($ExpectedFailurePattern)) {
                $searchSegments = New-Object System.Collections.Generic.List[string]
                [void]$searchSegments.Add($errCodeVal)
                [void]$searchSegments.Add($errMsgSafe)
                [void]$searchSegments.Add(($failedChecksArr -join " "))
                foreach ($np in $nonPassingChecks) {
                    [void]$searchSegments.Add(("{0} {1} {2}" -f $np.name, $np.status, $np.detail))
                }
                $combinedSearch = ($searchSegments -join " | ")
                if ($combinedSearch -notmatch $ExpectedFailurePattern) {
                    [void]$violations.Add(("UNEXPECTED_FAILURE_PATTERN: Expected failure matching '{0}', got errorCode='{1}', failedChecks=[{2}], error='{3}'." -f $ExpectedFailurePattern, $errCodeVal, ($failedChecksArr -join ","), $errMsgSafe))
                }
            }
        } else {
            if ($exitCodeVal -ne 0) {
                [void]$violations.Add(("NON_ZERO_EXIT_CODE: Positive DryRun exited with code {0} (errorCode='{1}', failedChecks=[{2}])." -f $exitCodeVal, $errCodeVal, ($failedChecksArr -join ",")))
            }
            if (($okRaw -is [bool]) -and (-not [bool]$okRaw)) {
                [void]$violations.Add(("FALSE_GREEN_OR_FAILED_OK: Positive DryRun returned ok=false (exitCode={0}, errorCode='{1}')." -f $exitCodeVal, $errCodeVal))
            }
            if (($allPreRaw -is [bool]) -and (-not [bool]$allPreRaw)) {
                [void]$violations.Add(("PRECONDITIONS_NOT_VERIFIED: Positive DryRun returned allPreconditionsVerified=false (failedChecks=[{0}])." -f ($failedChecksArr -join ",")))
            }
            if ($RequireReadOnlyVerified -and ($roRaw -is [bool]) -and (-not [bool]$roRaw)) {
                [void]$violations.Add("READONLY_NOT_VERIFIED: Positive DryRun returned readOnlyVerified=false.")
            }
            if ($failedChecksArr.Count -gt 0) {
                [void]$violations.Add(("NON_EMPTY_FAILED_CHECKS: Positive DryRun returned non-empty failedChecks=[{0}]." -f ($failedChecksArr -join ",")))
            }
            if ($nonPassingChecks.Count -gt 0) {
                $npNames = @($nonPassingChecks | ForEach-Object { "{0}({1})" -f $_.name, $_.status }) -join ", "
                [void]$violations.Add(("CHECK_NOT_PASS: Positive DryRun has non-PASS check(s): {0}." -f $npNames))
            }
            if (-not [string]::IsNullOrWhiteSpace($ExpectedCommitSha)) {
                $expCommitNorm = $ExpectedCommitSha.Trim().ToLowerInvariant()
                $actCommitNorm = $targetCommitVal.Trim().ToLowerInvariant()
                if ($actCommitNorm -ne $expCommitNorm) {
                    [void]$violations.Add(("COMMIT_MISMATCH: Expected targetCommit '{0}', got '{1}'." -f $expCommitNorm, $actCommitNorm))
                }
            }
            if (-not [string]::IsNullOrWhiteSpace($ExpectedPackageMode)) {
                $expModeNorm = $ExpectedPackageMode.Trim()
                $actModeNorm = $pkgModeVal.Trim()
                if ($actModeNorm -cne $expModeNorm) {
                    [void]$violations.Add(("PACKAGE_MODE_MISMATCH: Expected packageMode '{0}', got '{1}'." -f $expModeNorm, $actModeNorm))
                }
            }
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($DiagnosticOutputPath)) {
        try {
            $diagParent = Split-Path -Parent $DiagnosticOutputPath
            if (-not [string]::IsNullOrWhiteSpace($diagParent) -and (-not (Test-Path -LiteralPath $diagParent))) {
                New-Item -ItemType Directory -Path $diagParent -Force | Out-Null
            }
            $utf8NoBomDiag = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($DiagnosticOutputPath, (($diagObject | ConvertTo-Json -Depth 8) + "`n"), $utf8NoBomDiag)
        } catch {
            Write-Host ("[WARN][DryRun][{0}] Unable to write sanitized diagnostic JSON to '{1}': {2}" -f $Context, $DiagnosticOutputPath, $_.Exception.Message) -ForegroundColor Yellow
        }
    }

    if ($violations.Count -gt 0) {
        Write-Host ("=== [DRY-RUN DIAGNOSTIC REPORT :: {0}] ===" -f $Context) -ForegroundColor Yellow
        Write-Host ("  ExitCode={0} | DurationMs={1} | JsonParsed={2} | ExpectFailure={3}" -f $exitCodeVal, $effectiveDurationMs, ($null -ne $parsed), [bool]$ExpectFailure) -ForegroundColor Yellow
        if (-not [string]::IsNullOrWhiteSpace($parseError)) {
            Write-Host ("  ParseError: {0}" -f (Protect-SamAttDryRunDiagnosticText -Text $parseError -MaxLength 500)) -ForegroundColor Yellow
        }
        Write-Host ("  Flags: ok={0} dryRun={1} readOnlyVerified={2} allPreconditionsVerified={3}" -f $okRaw, $dryRunRaw, $roRaw, $allPreRaw) -ForegroundColor Yellow
        Write-Host ("  TargetCommit={0} | PackageMode={1} | Schema={2} | Migration008={3}" -f $targetCommitVal, $pkgModeVal, $curSchemaVal, $mig008Val) -ForegroundColor Yellow
        Write-Host ("  ErrorCode={0} | FailedChecks=[{1}]" -f $errCodeVal, ($failedChecksArr -join ", ")) -ForegroundColor Yellow
        if (-not [string]::IsNullOrWhiteSpace($errMsgSafe)) {
            Write-Host ("  Error: {0}" -f $errMsgSafe) -ForegroundColor Yellow
        }
        if ($nonPassingChecks.Count -gt 0) {
            Write-Host "  Non-passing checks:" -ForegroundColor Yellow
            foreach ($npc in $nonPassingChecks) {
                Write-Host ("    - {0}: status={1} ok={2} detail={3}" -f $npc.name, $npc.status, $npc.ok, $npc.detail) -ForegroundColor Yellow
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($safeStdErr)) {
            Write-Host ("  StdErr (sanitized):`n{0}" -f $safeStdErr) -ForegroundColor Yellow
        }
        if (-not [string]::IsNullOrWhiteSpace($safeStdOut)) {
            Write-Host ("  StdOut (sanitized):`n{0}" -f $safeStdOut) -ForegroundColor DarkYellow
        }
        Write-Host "=== [END DRY-RUN DIAGNOSTIC REPORT] ===" -ForegroundColor Yellow
        throw ("{0}: [{1}] {2}" -f $FailureCode, $Context, ($violations -join " | "))
    }

    return [PSCustomObject]@{
        Ok                       = $true
        Context                  = $Context
        ExitCode                 = $exitCodeVal
        DurationMs               = $effectiveDurationMs
        PackageMode              = $pkgModeVal
        TargetCommit             = $targetCommitVal
        ReadOnlyVerified         = [bool]$roRaw
        AllPreconditionsVerified = [bool]$allPreRaw
        ErrorCode                = $errCodeVal
        ErrorMessage             = $errMsgSafe
        FailedChecks             = [string[]]$failedChecksArr.ToArray()
        CurrentSchemaVersion     = $curSchemaVal
        PendingMigrations        = [string[]]$pendingMigsArr
        Migration008Status       = $mig008Val
        DiagnosticObject         = $diagObject
        ParsedResult             = $parsed
    }
}






