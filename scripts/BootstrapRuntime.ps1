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
            [System.IO.File]::AppendAllText($LogFilePath, ($line + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        } catch {
            # Best-effort file log write; console output still emitted below
        }
    }
    $color = switch ($Level) {
        "ERROR"   { "Red" }
        "WARN"    { "Yellow" }
        "SUCCESS" { "Green" }
        "STEP"    { "Cyan" }
        default   { "Gray" }
    }
    Write-Host $safeMsg -ForegroundColor $color
}

function Format-WindowsArgvString {
    param([string[]]$Arguments = @())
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
        [string[]]$Arguments = @(),
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [string]$LogFilePath = "",
        [switch]$StreamToConsole,
        [string]$FailureCode = "CLI_COMMAND_FAILED",
        [switch]$AllowNonZeroExit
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

    if ($StreamToConsole) {
        if (-not [string]::IsNullOrWhiteSpace($safeStdout)) {
            Write-Host $safeStdout.TrimEnd()
        }
        if (-not [string]::IsNullOrWhiteSpace($safeStderr)) {
            $errColor = if ($exitCode -ne 0) { "Red" } else { "DarkGray" }
            Write-Host $safeStderr.TrimEnd() -ForegroundColor $errColor
        }
    }

    if ($exitCode -ne 0 -and -not $AllowNonZeroExit) {
        if (-not $StreamToConsole) {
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

function Assert-SamAttScannerTimeCliIntegrity {
    param(
        [Parameter(Mandatory = $true)][string]$RootDir,
        [string]$FailureCode = "SCANNER_TIME_ARTIFACT_TAMPERED"
    )
    $scannerReaderDir = Join-Path $RootDir "ScannerReader"
    if (-not (Test-Path -LiteralPath $scannerReaderDir -PathType Container)) {
        return
    }
    $manifestPath = Join-Path $scannerReaderDir "ScannerTimeCli.manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "${FailureCode}: Missing ScannerTimeCli.manifest.json in '$scannerReaderDir'."
    }
    $manifestRaw = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8
    $manifest = $manifestRaw | ConvertFrom-Json
    if ($null -eq $manifest -or $null -eq $manifest.runtimeArtifacts) {
        throw "${FailureCode}: Invalid or corrupt ScannerTimeCli.manifest.json in '$scannerReaderDir'."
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
        [string]$FailureCode = "REQUIRED_SOURCE_FILE_MISSING"
    )
    if (-not (Test-Path -LiteralPath $RootDir)) {
        throw "${FailureCode}: Target root '$RootDir' does not exist."
    }
    $required = New-Object System.Collections.Generic.List[string]
    foreach ($item in (Get-SamAttRequiredSourceFiles)) {
        [void]$required.Add($item)
    }
    if ($RequireDist) {
        [void]$required.Add("dist/index.html")
        [void]$required.Add("release-manifest.json")
    }
    if (Test-Path -LiteralPath (Join-Path $RootDir "ScannerReader") -PathType Container) {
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

    Assert-SamAttScannerTimeCliIntegrity -RootDir $RootDir -FailureCode $FailureCode
}

function Assert-SamAttSnapshotParity {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$TargetDir,
        [string]$FailureCode = "SNAPSHOT_SOURCE_PARITY_FAILED"
    )
    $checkPaths = @(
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
    )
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

function Invoke-SamAttRobocopyMirror {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir,
        [switch]$Mirror,
        [switch]$ExcludeNodeModules,
        [string[]]$ExtraExcludeRootDirs = @(),
        [string[]]$ExcludeFilePatterns = @(".env", ".env.local", ".env.production", "*.key", "*.crt", "*.sqlite", "*.sqlite-wal", "*.sqlite-shm"),
        [string]$LogFilePath = "",
        [string]$FailureCode = "ROBOCOPY_FAILED"
    )
    if (-not (Test-Path -LiteralPath $SourceDir)) {
        throw "${FailureCode}: SourceDir '$SourceDir' does not exist."
    }
    if (-not (Test-Path -LiteralPath $DestDir)) {
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    }

    $srcCanonical = [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\', '/')
    $dstCanonical = [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\', '/')

    # Root-scoped absolute directory exclusions ONLY:
    # Passing bare names like "Config" or "Logs" causes case-insensitive recursive exclusion of backend\src\config\ !
    $rootExcludedNames = New-Object System.Collections.Generic.List[string]
    foreach ($name in @(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests")) {
        [void]$rootExcludedNames.Add($name)
    }
    [void]$rootExcludedNames.Add("State")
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
        $resolvedMap = ($res.StdOut | Out-String) | ConvertFrom-Json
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

    $orderedCandidates = if ($PreferWorkerFirst) {
        @($workerVerifier, $bootstrapRuntime, $ToolkitRoot, $appDir)
    } else {
        @($ToolkitRoot, $bootstrapRuntime, $workerVerifier, $appDir)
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


