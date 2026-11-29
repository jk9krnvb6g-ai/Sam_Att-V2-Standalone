<#
.SYNOPSIS
    Sam_Att V2 Standalone - Shared Atomic Lifecycle Lock Engine (scripts/LifecycleLock.ps1)
.DESCRIPTION
    Provides a race-free, OS-atomic file lock mechanism on Windows PowerShell 5.1 using
    [System.IO.File]::Open with [System.IO.FileMode]::CreateNew so that concurrent
    Install, Deploy, Backup, Rollback, and Uninstall operations can never run simultaneously.

    Safety Guarantees:
    1. True Atomic Acquisition: Uses [System.IO.FileMode]::CreateNew (O_CREAT | O_EXCL).
    2. Fail-Closed on Corrupt / Unverified Lock: Never deletes a lock file that cannot be
       parsed or positively verified as stale (throws LIFECYCLE_LOCK_UNVERIFIED_OR_CORRUPT).
    3. Owner PID + Process StartTime Verification: Compares live process StartTimeUtc against
       ownerStartTimeUtc recorded in the lock to prevent PID recycling false positives.
    4. Race-Free Stale Lock Recovery (Exclusive Recovery Guard):
       When a lock is positively verified as stale (dead PID or mismatched StartTimeUtc),
       the recovering process must first acquire an exclusive OS kernel guard handle on
       "$Path.recovery_guard" using FileMode.CreateNew + FileShare.None. While holding
       that exclusive guard handle, it re-verifies that the on-disk lockId is unchanged,
       rotates the stale file to a trash tombstone, and creates + flushes the new lock file
       via FileMode.CreateNew BEFORE releasing the recovery guard.
    5. Strict Lock Ownership Verification on Release: Verifies lockId, pid, and
       ownerStartTimeUtc before releasing. Child handles (ReusedParent = $true) never delete
       the parent's lock file.
#>

function Get-ProcessStartTimeUtcIso {
    param([int]$TargetPid)
    if ($TargetPid -le 0) { return "" }
    try {
        $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
        if ($null -eq $proc) { return "" }
        if ($null -ne $proc.StartTime) {
            return $proc.StartTime.ToUniversalTime().ToString("o")
        }
        return "ALIVE_NO_STARTTIME"
    } catch {
        return "ALIVE_NO_STARTTIME"
    }
}

function Test-LockOwnerProcessAlive {
    param(
        [int]$OwnerPid,
        [string]$RecordedStartTimeUtc
    )
    if ($OwnerPid -le 0) { return $false }
    $proc = Get-Process -Id $OwnerPid -ErrorAction SilentlyContinue
    if ($null -eq $proc) {
        return $false
    }
    if (-not [string]::IsNullOrWhiteSpace($RecordedStartTimeUtc) -and $RecordedStartTimeUtc -ne "ALIVE_NO_STARTTIME") {
        try {
            if ($null -ne $proc.StartTime) {
                $liveUtc = $proc.StartTime.ToUniversalTime()
                $recUtc  = [DateTime]::Parse($RecordedStartTimeUtc).ToUniversalTime()
                $diffSec = [Math]::Abs(($liveUtc - $recUtc).TotalSeconds)
                if ($diffSec -gt 2.0) {
                    return $false
                }
            }
        } catch {
            # Fail-safe: if StartTime cannot be inspected due to permissions, treat process as alive
            return $true
        }
    }
    return $true
}

function New-LifecycleLockHandleObject {
    param(
        [bool]$Acquired,
        [bool]$AcquiredNew,
        [bool]$ReusedParent,
        [string]$LockId,
        [int]$OwnerPid,
        [string]$OwnerStartTimeUtc,
        [string]$Operation,
        [string]$LockFilePath,
        [bool]$DryRun = $false
    )
    # Note: PowerShell PSCustomObject property access is case-insensitive ($obj.Acquired and $obj.acquired both work).
    # Do NOT duplicate keys with different casing inside the hashtable literal.
    return [PSCustomObject]@{
        Acquired          = $Acquired
        AcquiredNew       = $AcquiredNew
        ReusedParent      = $ReusedParent
        LockId            = $LockId
        OwnerPid          = $OwnerPid
        OwnerStartTimeUtc = $OwnerStartTimeUtc
        Operation         = $Operation
        LockFile          = $LockFilePath
        Path              = $LockFilePath
        DryRun            = $DryRun
    }
}

function Read-LifecycleLockMetadataSafe {
    param([string]$LockFilePath)
    if (-not (Test-Path -LiteralPath $LockFilePath)) {
        return @{ status = "MISSING"; data = $null }
    }
    try {
        $fsRead = [System.IO.File]::Open(
            $LockFilePath,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::Read,
            [System.IO.FileShare]::ReadWrite
        )
        $reader = New-Object System.IO.StreamReader($fsRead, [System.Text.Encoding]::UTF8)
        try {
            $raw = $reader.ReadToEnd()
        } finally {
            $reader.Dispose()
            $fsRead.Dispose()
        }
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return @{ status = "PARTIAL_OR_CORRUPT"; data = $null }
        }
        $parsed = $raw | ConvertFrom-Json
        if ($null -eq $parsed -or [string]::IsNullOrWhiteSpace([string]$parsed.lockId) -or $null -eq $parsed.pid) {
            return @{ status = "PARTIAL_OR_CORRUPT"; data = $null }
        }
        return @{ status = "VALID"; data = $parsed }
    } catch {
        if (-not (Test-Path -LiteralPath $LockFilePath)) {
            return @{ status = "MISSING"; data = $null }
        }
        return @{ status = "PARTIAL_OR_CORRUPT"; data = $null }
    }
}

function Write-NewLifecycleLockFileAtomic {
    param(
        [string]$LockFilePath,
        [byte[]]$JsonBytes
    )
    $fs = [System.IO.File]::Open(
        $LockFilePath,
        [System.IO.FileMode]::CreateNew,
        [System.IO.FileAccess]::Write,
        [System.IO.FileShare]::Read
    )
    try {
        $fs.Write($JsonBytes, 0, $JsonBytes.Length)
        $fs.Flush($true)
    } finally {
        $fs.Close()
        $fs.Dispose()
    }
}

function Acquire-AtomicLifecycleLock {
    [CmdletBinding()]
    param(
        [string]$Path = "",
        [string]$DeploymentsDir = "",
        [Parameter(Mandatory = $true)][string]$Operation,
        [string]$InheritedLockId = "",
        [int]$CorruptLockMaxAgeMs = 5000
    )

    if ([string]::IsNullOrWhiteSpace($Path)) {
        if (-not [string]::IsNullOrWhiteSpace($DeploymentsDir)) {
            $Path = Join-Path $DeploymentsDir "lifecycle.lock"
        } else {
            throw "LIFECYCLE_LOCK_PATH_MISSING: Must specify either -Path or -DeploymentsDir."
        }
    }

    $lockDir = Split-Path -Parent $Path
    if (-not [string]::IsNullOrWhiteSpace($lockDir) -and -not (Test-Path -LiteralPath $lockDir)) {
        New-Item -ItemType Directory -Path $lockDir -Force | Out-Null
    }

    $selfStartTimeUtc = Get-ProcessStartTimeUtcIso -TargetPid $PID
    $newLockId = "$Operation-$((Get-Date).ToUniversalTime().ToString('yyyyMMddHHmmssfff'))-$PID-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
    $payloadObj = [ordered]@{
        lockId            = $newLockId
        operation         = $Operation
        pid               = $PID
        ownerStartTimeUtc = $selfStartTimeUtc
        startedAt         = (Get-Date).ToUniversalTime().ToString("o")
        user              = [Environment]::UserName
    }
    $jsonBytes = [System.Text.UTF8Encoding]::new($false).GetBytes(($payloadObj | ConvertTo-Json -Depth 4))

    # 1. Primary OS-atomic creation attempt (FileMode.CreateNew)
    try {
        Write-NewLifecycleLockFileAtomic -LockFilePath $Path -JsonBytes $jsonBytes
        return New-LifecycleLockHandleObject `
            -Acquired $true `
            -AcquiredNew $true `
            -ReusedParent $false `
            -LockId $newLockId `
            -OwnerPid $PID `
            -OwnerStartTimeUtc $selfStartTimeUtc `
            -Operation $Operation `
            -LockFilePath $Path
    } catch [System.IO.IOException] {
        # Lock file already exists -> inspect safely
    }

    # 2. Read existing lock metadata (with a brief 60ms retry if writer is mid-flush)
    $meta = Read-LifecycleLockMetadataSafe -LockFilePath $Path
    if ($meta.status -eq "PARTIAL_OR_CORRUPT") {
        Start-Sleep -Milliseconds 60
        $meta = Read-LifecycleLockMetadataSafe -LockFilePath $Path
    }

    if ($meta.status -eq "MISSING") {
        # Lock was just released cleanly; try atomic creation once more
        try {
            Write-NewLifecycleLockFileAtomic -LockFilePath $Path -JsonBytes $jsonBytes
            return New-LifecycleLockHandleObject `
                -Acquired $true `
                -AcquiredNew $true `
                -ReusedParent $false `
                -LockId $newLockId `
                -OwnerPid $PID `
                -OwnerStartTimeUtc $selfStartTimeUtc `
                -Operation $Operation `
                -LockFilePath $Path
        } catch [System.IO.IOException] {
            throw "LIFECYCLE_LOCK_ACTIVE: Another lifecycle operation acquired '$Path' concurrently."
        }
    }

    # Fail-Closed if lock file is partial or corrupt (NEVER delete an unverified lock!)
    if ($meta.status -ne "VALID") {
        throw "LIFECYCLE_LOCK_ACTIVE: Lock file '$Path' is unverified, partial, or corrupt (LIFECYCLE_LOCK_UNVERIFIED_OR_CORRUPT). Failing closed without deleting lock."
    }

    $existing      = $meta.data
    $existingLockId = [string]$existing.lockId
    $existingOp     = [string]$existing.operation
    $existingStart  = [string]$existing.ownerStartTimeUtc
    $ownerPid       = 0
    [void][int]::TryParse([string]$existing.pid, [ref]$ownerPid)

    $isOwnerAlive = Test-LockOwnerProcessAlive -OwnerPid $ownerPid -RecordedStartTimeUtc $existingStart

    # 3. ParentLockId / InheritedLockId validation
    if (-not [string]::IsNullOrWhiteSpace($InheritedLockId) -and $existingLockId -eq $InheritedLockId) {
        if (-not $isOwnerAlive) {
            throw "LIFECYCLE_PARENT_LOCK_STALE: Parent lock '$InheritedLockId' (PID=$ownerPid) is no longer alive."
        }
        return New-LifecycleLockHandleObject `
            -Acquired $true `
            -AcquiredNew $false `
            -ReusedParent $true `
            -LockId $InheritedLockId `
            -OwnerPid $ownerPid `
            -OwnerStartTimeUtc $existingStart `
            -Operation $existingOp `
            -LockFilePath $Path
    }

    if ($isOwnerAlive) {
        throw "LIFECYCLE_LOCK_ACTIVE: Another lifecycle operation ($existingOp, lockId=$existingLockId, PID=$ownerPid) is currently running since $($existing.startedAt)."
    }

    # 4. Race-Free Stale Lock Recovery gated by exclusive OS kernel guard file ($Path.recovery_guard)
    $guardPath = "$Path.recovery_guard"
    $guardFs = $null
    try {
        $guardFs = [System.IO.File]::Open(
            $guardPath,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::Write,
            [System.IO.FileShare]::None
        )
    } catch [System.IO.IOException] {
        throw "LIFECYCLE_LOCK_ACTIVE: Another process is concurrently recovering stale lock at '$Path'."
    }

    try {
        # While holding the exclusive recovery_guard, re-verify that $Path STILL holds the exact same stale lockId
        $recheck = Read-LifecycleLockMetadataSafe -LockFilePath $Path
        if ($recheck.status -ne "VALID") {
            throw "LIFECYCLE_LOCK_ACTIVE: Lock state changed during recovery verification at '$Path'."
        }
        $recheckLockId = [string]$recheck.data.lockId
        $recheckPid    = 0
        [void][int]::TryParse([string]$recheck.data.pid, [ref]$recheckPid)
        $recheckStart  = [string]$recheck.data.ownerStartTimeUtc

        if ($recheckLockId -ne $existingLockId -or (Test-LockOwnerProcessAlive -OwnerPid $recheckPid -RecordedStartTimeUtc $recheckStart)) {
            throw "LIFECYCLE_LOCK_ACTIVE: Lock '$Path' was already recovered by another live process (PID=$recheckPid)."
        }

        # Atomically move stale lock to trash tombstone, create new lock via FileMode.CreateNew, and clean tombstone
        $staleTrash = "$Path.stale_$($existingLockId)_$PID"
        [System.IO.File]::Move($Path, $staleTrash)
        try {
            Write-NewLifecycleLockFileAtomic -LockFilePath $Path -JsonBytes $jsonBytes
        } finally {
            Remove-Item -LiteralPath $staleTrash -Force -ErrorAction SilentlyContinue
        }

        return New-LifecycleLockHandleObject `
            -Acquired $true `
            -AcquiredNew $true `
            -ReusedParent $false `
            -LockId $newLockId `
            -OwnerPid $PID `
            -OwnerStartTimeUtc $selfStartTimeUtc `
            -Operation $Operation `
            -LockFilePath $Path
    } finally {
        if ($null -ne $guardFs) {
            try {
                $guardFs.Close()
                $guardFs.Dispose()
            } catch {}
        }
        Remove-Item -LiteralPath $guardPath -Force -ErrorAction SilentlyContinue
    }
}

function Release-AtomicLifecycleLock {
    [CmdletBinding()]
    param(
        [string]$Path = "",
        [Parameter(Mandatory = $true)]$LockHandle
    )

    if ($null -eq $LockHandle) {
        return
    }

    $isDryRun       = [bool]$LockHandle.DryRun
    $isReusedParent = [bool]$LockHandle.ReusedParent
    $isAcquiredNew  = if ($null -ne $LockHandle.PSObject.Properties["AcquiredNew"]) {
        [bool]$LockHandle.AcquiredNew
    } else {
        ([bool]$LockHandle.Acquired) -and (-not $isReusedParent)
    }

    if ($isDryRun -or $isReusedParent -or (-not $isAcquiredNew)) {
        return
    }

    $handleLockId   = [string]$LockHandle.LockId
    $handlePid      = [int]$LockHandle.OwnerPid
    $handleStartUtc = [string]$LockHandle.OwnerStartTimeUtc

    if ([string]::IsNullOrWhiteSpace($Path)) {
        if (-not [string]::IsNullOrWhiteSpace([string]$LockHandle.LockFile)) {
            $Path = [string]$LockHandle.LockFile
        } elseif (-not [string]::IsNullOrWhiteSpace([string]$LockHandle.Path)) {
            $Path = [string]$LockHandle.Path
        }
    }

    if ([string]::IsNullOrWhiteSpace($Path) -or (-not (Test-Path -LiteralPath $Path))) {
        return
    }

    try {
        $meta = Read-LifecycleLockMetadataSafe -LockFilePath $Path
        if ($meta.status -ne "VALID") {
            return
        }
        $current      = $meta.data
        $onDiskLockId = [string]$current.lockId
        $onDiskPid    = 0
        [void][int]::TryParse([string]$current.pid, [ref]$onDiskPid)
        $onDiskStart  = [string]$current.ownerStartTimeUtc

        if ($onDiskLockId -ne $handleLockId -or $onDiskPid -ne $handlePid) {
            return
        }
        if (-not [string]::IsNullOrWhiteSpace($handleStartUtc) -and -not [string]::IsNullOrWhiteSpace($onDiskStart)) {
            if ($onDiskStart -ne $handleStartUtc) {
                return
            }
        }

        $releaseTrash = "$Path.rel_$($handleLockId)_$PID"
        [System.IO.File]::Move($Path, $releaseTrash)
        Remove-Item -LiteralPath $releaseTrash -Force -ErrorAction SilentlyContinue
    } catch {
        # Ignore cleanup errors if already removed
    }
}
