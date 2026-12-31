<#
.SYNOPSIS
    Strict SHA-256 manifest parser and self-test gate for official MariaDB distribution sha256sums.txt (CI-only).
.DESCRIPTION
    Supports GNU coreutils sha256sum lines (including relative './' and '.\' paths and '*' binary markers)
    as well as BSD 'SHA256 (...) = <hash>' lines. Enforces strict exact archive name matching and
    fail-closed checks against missing entries, conflicting hashes, duplicates, HTML error pages, and malformed manifests.
#>
[CmdletBinding()]
param(
    [string]$ManifestPath = "",
    [string]$TargetFileName = "",
    [switch]$RunSelfTests,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

function Resolve-SamAttMariaDbSha256Manifest {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$ManifestContent,
        [Parameter(Mandatory = $true)][string]$TargetFileName
    )

    if ([string]::IsNullOrWhiteSpace($TargetFileName)) {
        throw "MARIADB_CHECKSUM_INVALID_TARGET: TargetFileName must not be empty."
    }
    $cleanTarget = $TargetFileName.Trim()
    if ($cleanTarget -match '[\\/\*\?\s]' -or $cleanTarget.Contains("..")) {
        throw "MARIADB_CHECKSUM_INVALID_TARGET: TargetFileName '$TargetFileName' must be a plain archive file name without path separators or wildcards."
    }

    if ([string]::IsNullOrWhiteSpace($ManifestContent)) {
        throw "MARIADB_CHECKSUM_MANIFEST_EMPTY: sha256sums manifest content is empty."
    }

    $normalizedManifest = $ManifestContent
    if ($normalizedManifest.Length -gt 0 -and $normalizedManifest[0] -eq [char]0xFEFF) {
        $normalizedManifest = $normalizedManifest.Substring(1)
    }

    $lines = $normalizedManifest -split "`r?`n"
    $totalEntries = 0
    $matchedEntries = New-Object System.Collections.Generic.List[object]
    $distinctHashes = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)

    for ($idx = 0; $idx -lt $lines.Count; $idx++) {
        $lineNum = $idx + 1
        $rawLine = [string]$lines[$idx]
        $trimmedLine = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmedLine)) {
            continue
        }
        if ($trimmedLine.StartsWith("#")) {
            continue
        }
        if ($trimmedLine.StartsWith("<")) {
            throw ("MARIADB_CHECKSUM_MANIFEST_MALFORMED: Unexpected markup on line {0} of sha256sums manifest." -f $lineNum)
        }

        $hexHash = ""
        $rawPath = ""

        if ($trimmedLine -match '^([a-fA-F0-9]{64})[ \t]+(\*?)(.+?)$') {
            $hexHash = $Matches[1].ToLowerInvariant()
            $rawPath = $Matches[3].Trim()
        } elseif ($trimmedLine -match '^SHA256\s*\((.+?)\)\s*=\s*([a-fA-F0-9]{64})$') {
            $rawPath = $Matches[1].Trim()
            $hexHash = $Matches[2].ToLowerInvariant()
        } else {
            throw ("MARIADB_CHECKSUM_MANIFEST_MALFORMED: Unrecognized checksum line {0}: '{1}'." -f $lineNum, $trimmedLine)
        }

        if ([string]::IsNullOrWhiteSpace($rawPath)) {
            throw ("MARIADB_CHECKSUM_MANIFEST_MALFORMED: Missing file path on line {0} of sha256sums manifest." -f $lineNum)
        }

        $totalEntries++
        $normPath = $rawPath.Replace('\', '/')
        $normPath = [regex]::Replace($normPath, '^(?:\./)+', '')

        if ([string]::Equals($normPath, $cleanTarget, [System.StringComparison]::Ordinal)) {
            [void]$distinctHashes.Add($hexHash)
            [void]$matchedEntries.Add([PSCustomObject]@{
                RawPath        = $rawPath
                NormalizedPath = $normPath
                Sha256         = $hexHash
                LineNumber     = $lineNum
            })
        }
    }

    if ($totalEntries -le 0) {
        throw "MARIADB_CHECKSUM_MANIFEST_EMPTY: sha256sums manifest contains zero checksum entries."
    }

    if ($matchedEntries.Count -eq 0) {
        throw ("MARIADB_CHECKSUM_ENTRY_NOT_FOUND: Could not locate SHA-256 entry for '{0}' in sha256sums manifest." -f $cleanTarget)
    }

    if ($distinctHashes.Count -gt 1) {
        throw ("MARIADB_CHECKSUM_MANIFEST_CONFLICT: Conflicting SHA-256 checksums found for '{0}' in sha256sums manifest." -f $cleanTarget)
    }

    if ($matchedEntries.Count -gt 1) {
        throw ("MARIADB_CHECKSUM_MANIFEST_DUPLICATE: Duplicate SHA-256 entries found for '{0}' in sha256sums manifest." -f $cleanTarget)
    }

    $chosen = $matchedEntries[0]
    return [PSCustomObject]@{
        Ok             = $true
        TargetFileName = $cleanTarget
        MatchedRawPath = $chosen.RawPath
        NormalizedPath = $chosen.NormalizedPath
        Sha256         = $chosen.Sha256
        LineNumber     = $chosen.LineNumber
        TotalEntries   = $totalEntries
    }
}

function Invoke-SamAttMariaDbSha256SelfTests {
    $officialManifest = @(
        "1e41546768453a3602ccadbc6ea9cfcd82e22030cb2a6653de267f270233f9b5  ./mariadb-10.11.10-winx64-debugsymbols.zip",
        "45077ffe04e30a5e43cca6e2206207f6ac8f241afc7232260de9c7f139f04898  ./mariadb-10.11.10-winx64.msi",
        "5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  ./mariadb-10.11.10-winx64.zip"
    ) -join "`n"

    $r1 = Resolve-SamAttMariaDbSha256Manifest -ManifestContent $officialManifest -TargetFileName "mariadb-10.11.10-winx64.zip"
    if ($r1.Sha256 -ne "5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf" -or $r1.MatchedRawPath -ne "./mariadb-10.11.10-winx64.zip") {
        throw "SELF_TEST_ST01_FAILED: Failed resolving official ./ relative path."
    }

    $binRelManifest = @(
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa *./mariadb-10.11.10-winx64.zip",
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  .\mariadb-10.11.10-winx64.msi"
    ) -join "`r`n"
    $r2 = Resolve-SamAttMariaDbSha256Manifest -ManifestContent $binRelManifest -TargetFileName "mariadb-10.11.10-winx64.zip"
    $r3 = Resolve-SamAttMariaDbSha256Manifest -ManifestContent $binRelManifest -TargetFileName "mariadb-10.11.10-winx64.msi"
    if ($r2.Sha256 -ne ("a" * 64) -or $r3.Sha256 -ne ("b" * 64)) {
        throw "SELF_TEST_ST02_FAILED: Failed resolving binary *./ or backslash .\ path."
    }

    $bareAndBsd = @(
        "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc  mariadb-10.11.10-winx64.zip",
        "SHA256 (./mariadb-10.11.10-winx64.msi) = dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
    ) -join "`n"
    $r4 = Resolve-SamAttMariaDbSha256Manifest -ManifestContent $bareAndBsd -TargetFileName "mariadb-10.11.10-winx64.zip"
    $r5 = Resolve-SamAttMariaDbSha256Manifest -ManifestContent $bareAndBsd -TargetFileName "mariadb-10.11.10-winx64.msi"
    if ($r4.Sha256 -ne ("c" * 64) -or $r5.Sha256 -ne ("d" * 64)) {
        throw "SELF_TEST_ST03_FAILED: Failed resolving bare filename or BSD SHA256 format."
    }

    $negCases = @(
        @{
            Name = "ST04_MissingExactArchive"
            Manifest = "1e41546768453a3602ccadbc6ea9cfcd82e22030cb2a6653de267f270233f9b5  ./mariadb-10.11.10-winx64-debugsymbols.zip`n45077ffe04e30a5e43cca6e2206207f6ac8f241afc7232260de9c7f139f04898  ./mariadb-10.11.10-winx64.zip.asc"
            Pattern = "MARIADB_CHECKSUM_ENTRY_NOT_FOUND"
        },
        @{
            Name = "ST05_SubdirMustNotMatchRootArchive"
            Manifest = "5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  ./other-dir/mariadb-10.11.10-winx64.zip"
            Pattern = "MARIADB_CHECKSUM_ENTRY_NOT_FOUND"
        },
        @{
            Name = "ST06_ConflictingChecksumsMustFailClosed"
            Manifest = "1111111111111111111111111111111111111111111111111111111111111111  ./mariadb-10.11.10-winx64.zip`n2222222222222222222222222222222222222222222222222222222222222222  mariadb-10.11.10-winx64.zip"
            Pattern = "MARIADB_CHECKSUM_MANIFEST_CONFLICT"
        },
        @{
            Name = "ST07_DuplicateEntriesMustFailClosed"
            Manifest = "5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  ./mariadb-10.11.10-winx64.zip`n5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  mariadb-10.11.10-winx64.zip"
            Pattern = "MARIADB_CHECKSUM_MANIFEST_DUPLICATE"
        },
        @{
            Name = "ST08_HtmlErrorPageMustFailClosed"
            Manifest = "<html><body>404 Not Found</body></html>"
            Pattern = "MARIADB_CHECKSUM_MANIFEST_MALFORMED"
        },
        @{
            Name = "ST09_EmptyManifestMustFailClosed"
            Manifest = "   "
            Pattern = "MARIADB_CHECKSUM_MANIFEST_EMPTY"
        }
    )

    foreach ($nc in $negCases) {
        $threwExpected = $false
        try {
            [void](Resolve-SamAttMariaDbSha256Manifest -ManifestContent $nc.Manifest -TargetFileName "mariadb-10.11.10-winx64.zip")
        } catch {
            if ($_.Exception.Message -match $nc.Pattern) {
                $threwExpected = $true
            } else {
                throw ("SELF_TEST_{0}_WRONG_ERROR: Expected '{1}', got '{2}'" -f $nc.Name, $nc.Pattern, $_.Exception.Message)
            }
        }
        if (-not $threwExpected) {
            throw ("SELF_TEST_{0}_DID_NOT_FAIL: Expected fail-closed error matching '{1}'." -f $nc.Name, $nc.Pattern)
        }
    }

    return [PSCustomObject]@{
        Ok          = $true
        SelfTestCount = 9
    }
}

if ($RunSelfTests) {
    $stRes = Invoke-SamAttMariaDbSha256SelfTests
    if ($Json) {
        Write-Output ($stRes | ConvertTo-Json -Depth 4 -Compress)
    } else {
        Write-Host ("[PASS] MariaDB SHA-256 manifest parser self-tests passed ({0}/{0})." -f $stRes.SelfTestCount) -ForegroundColor Green
    }
    $global:LASTEXITCODE = 0
    exit 0
}

if ([string]::IsNullOrWhiteSpace($ManifestPath)) {
    throw "MARIADB_CHECKSUM_MANIFEST_PATH_REQUIRED: Specify -ManifestPath when -RunSelfTests is not set."
}
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw ("MARIADB_CHECKSUM_MANIFEST_NOT_FOUND: Manifest file '{0}' does not exist." -f $ManifestPath)
}

$utf8 = New-Object System.Text.UTF8Encoding($false)
$content = [System.IO.File]::ReadAllText($ManifestPath, $utf8)
$resolved = Resolve-SamAttMariaDbSha256Manifest -ManifestContent $content -TargetFileName $TargetFileName

if ($Json) {
    Write-Output ($resolved | ConvertTo-Json -Depth 4 -Compress)
} else {
    Write-Output $resolved.Sha256
}

$global:LASTEXITCODE = 0
exit 0
