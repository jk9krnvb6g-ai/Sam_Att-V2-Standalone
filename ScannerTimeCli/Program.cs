using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace SamAtt.ScannerTimeCli;

internal static class NativeFk623Sdk
{
    public const int DefaultTimeoutMs = 5000;
    public const int DefaultProtocolType = 0;
    public const int DefaultNetPassword = 0;
    public const int DefaultLicense = 1261;
    public const int FkRunOk = 1;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool SetDllDirectory(string lpPathName);

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall, CharSet = CharSet.Ansi)]
    public static extern int FK_ConnectNet(
        int anMachineNo,
        [MarshalAs(UnmanagedType.LPStr)] string astrIpAddress,
        int anNetPort,
        int anTimeOut,
        int anProtocolType,
        int anNetPassword,
        int anLicense
    );

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern void FK_DisConnect(int anHandleIndex);

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int FK_EnableDevice(int anHandleIndex, byte aEnableFlag);

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int FK_GetLastError(int anHandleIndex);

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int FK_GetDeviceTime(int anHandleIndex, ref DateTime apnDateTime);

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int FK_GetDeviceTime_1(
        int anHandleIndex,
        ref int apnYear,
        ref int apnMonth,
        ref int apnDay,
        ref int apnHour,
        ref int apnMinute,
        ref int apnSecond,
        ref int apnDayOfWeek
    );

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int FK_SetDeviceTime(int anHandleIndex, DateTime anDateTime);

    [DllImport("FK623Attend.dll", CallingConvention = CallingConvention.StdCall)]
    public static extern int FK_SetDeviceTime_1(
        int anHandleIndex,
        int anYear,
        int anMonth,
        int anDay,
        int anHour,
        int anMinute,
        int anSecond,
        int anDayOfWeek
    );
}

internal static class ExitCodes
{
    public const int Success = 0;
    public const int InvalidArguments = 2;
    public const int ConnectFailed = 3;
    public const int ReadTimeFailed = 4;
    public const int SetTimeFailed = 5;
    public const int VerificationFailed = 6;
    public const int ArchitectureOrSdkError = 7;
    public const int UnexpectedError = 8;
    public const int BackwardConfirmationRequired = 9;
    public const int DeviceBusy = 10;
    public const int DirectSyncTimeForbidden = 11;
}

internal sealed class SyncTimeAuthTicket
{
    [JsonPropertyName("requestId")]
    public string RequestId { get; set; } = "";

    [JsonPropertyName("machineNo")]
    public int MachineNo { get; set; }

    [JsonPropertyName("ipAddress")]
    public string IpAddress { get; set; } = "";

    [JsonPropertyName("port")]
    public int Port { get; set; }

    [JsonPropertyName("authorizedOperation")]
    public string AuthorizedOperation { get; set; } = "";

    [JsonPropertyName("authorizedBackendInvocation")]
    public bool AuthorizedBackendInvocation { get; set; }

    [JsonPropertyName("issuerPid")]
    public int IssuerPid { get; set; }

    [JsonPropertyName("issuerStartTimeEpochMs")]
    public long IssuerStartTimeEpochMs { get; set; }

    [JsonPropertyName("issuerLinuxStartTicks")]
    public string? IssuerLinuxStartTicks { get; set; }

    [JsonPropertyName("lockId")]
    public string LockId { get; set; } = "";

    [JsonPropertyName("lockOwnershipTokenSha256")]
    public string LockOwnershipTokenSha256 { get; set; } = "";

    [JsonPropertyName("serverTimeTrusted")]
    public bool ServerTimeTrusted { get; set; }

    [JsonPropertyName("serverTimeTrustCheckedAtEpochMs")]
    public long ServerTimeTrustCheckedAtEpochMs { get; set; }

    [JsonPropertyName("issuedAtEpochMs")]
    public long IssuedAtEpochMs { get; set; }

    [JsonPropertyName("expiresAtEpochMs")]
    public long ExpiresAtEpochMs { get; set; }

    [JsonPropertyName("allowBackwardAdjustment")]
    public bool AllowBackwardAdjustment { get; set; }

    [JsonPropertyName("confirmedBackwardOffsetSeconds")]
    public long? ConfirmedBackwardOffsetSeconds { get; set; }

    [JsonPropertyName("maxBackwardDriftDeltaSeconds")]
    public long MaxBackwardDriftDeltaSeconds { get; set; }

    [JsonPropertyName("tokenSha256")]
    public string TokenSha256 { get; set; } = "";

    [JsonPropertyName("hmacSha256")]
    public string HmacSha256 { get; set; } = "";
}

internal sealed class CrossProcessDeviceLockPayload
{
    [JsonPropertyName("lockId")]
    public string LockId { get; set; } = "";

    [JsonPropertyName("key")]
    public string Key { get; set; } = "";

    [JsonPropertyName("ipAddress")]
    public string? IpAddress { get; set; }

    [JsonPropertyName("operation")]
    public string Operation { get; set; } = "";

    [JsonPropertyName("actorUsername")]
    public string ActorUsername { get; set; } = "";

    [JsonPropertyName("pid")]
    public int Pid { get; set; }

    [JsonPropertyName("ownerStartTimeEpochMs")]
    public long OwnerStartTimeEpochMs { get; set; }

    [JsonPropertyName("ownerLinuxStartTicks")]
    public string? OwnerLinuxStartTicks { get; set; }

    [JsonPropertyName("childPid")]
    public int? ChildPid { get; set; }

    [JsonPropertyName("childStartTimeEpochMs")]
    public long? ChildStartTimeEpochMs { get; set; }

    [JsonPropertyName("childLinuxStartTicks")]
    public string? ChildLinuxStartTicks { get; set; }

    [JsonPropertyName("allowedChildPids")]
    public List<int>? AllowedChildPids { get; set; }

    [JsonPropertyName("ticketHmacKeySha256")]
    public string? TicketHmacKeySha256 { get; set; }

    [JsonPropertyName("requestId")]
    public string RequestId { get; set; } = "";

    [JsonPropertyName("lockOwnershipTokenSha256")]
    public string LockOwnershipTokenSha256 { get; set; } = "";

    [JsonPropertyName("startedAtMs")]
    public long StartedAtMs { get; set; }

    [JsonPropertyName("blockedUnconfirmedProcess")]
    public bool BlockedUnconfirmedProcess { get; set; }

    [JsonPropertyName("blockedReason")]
    public string? BlockedReason { get; set; }
}

internal sealed class AcquiredCliLockHandle
{
    public string LockDir { get; set; } = "";
    public string LockId { get; set; } = "";
    public string LockOwnershipTokenSha256 { get; set; } = "";
    public string? TicketHmacKeySha256 { get; set; }
    public int ParentOwnerPid { get; set; }
    public long ParentOwnerStartTimeEpochMs { get; set; }
    public bool OwnsNewLockFiles { get; set; }
    public List<string> CreatedLockFilePaths { get; set; } = [];
}

internal sealed class CliOutputPayload
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("success")]
    public bool Success { get; set; }

    [JsonPropertyName("mode")]
    public string Mode { get; set; } = "";

    [JsonPropertyName("status")]
    public string Status { get; set; } = "";

    [JsonPropertyName("version")]
    public string Version { get; set; } = "2.1.19-hf24.3";

    [JsonPropertyName("runtimeFramework")]
    public string? RuntimeFramework { get; set; }

    [JsonPropertyName("targetArchitecture")]
    public string TargetArchitecture { get; set; } = "x86";

    [JsonPropertyName("processArchitecture")]
    public string? ProcessArchitecture { get; set; }

    [JsonPropertyName("pointerSizeBits")]
    public int? PointerSizeBits { get; set; }

    [JsonPropertyName("sdkDependenciesVerified")]
    public bool? SdkDependenciesVerified { get; set; }

    [JsonPropertyName("nativeSdkLoadVerified")]
    public bool? NativeSdkLoadVerified { get; set; }

    [JsonPropertyName("errorCode")]
    public string? ErrorCode { get; set; }

    [JsonPropertyName("errorMessage")]
    public string? ErrorMessage { get; set; }

    [JsonPropertyName("message")]
    public string Message { get; set; } = "";

    [JsonPropertyName("exitCode")]
    public int ExitCode { get; set; }

    [JsonPropertyName("machineNo")]
    public int MachineNo { get; set; }

    [JsonPropertyName("ip")]
    public string Ip { get; set; } = "";

    [JsonPropertyName("ipAddress")]
    public string IpAddress { get; set; } = "";

    [JsonPropertyName("port")]
    public int Port { get; set; }

    [JsonPropertyName("timezone")]
    public string Timezone { get; set; } = "Asia/Bangkok";

    [JsonPropertyName("toleranceSeconds")]
    public int ToleranceSeconds { get; set; } = 5;

    [JsonPropertyName("serverTime")]
    public string? ServerTime { get; set; }

    [JsonPropertyName("scannerTime")]
    public string? ScannerTime { get; set; }

    [JsonPropertyName("offsetSeconds")]
    public long? OffsetSeconds { get; set; }

    [JsonPropertyName("driftDirection")]
    public string? DriftDirection { get; set; }

    [JsonPropertyName("inSync")]
    public bool InSync { get; set; }

    [JsonPropertyName("isWithinTolerance")]
    public bool? IsWithinTolerance { get; set; }

    [JsonPropertyName("verified")]
    public bool Verified { get; set; }

    [JsonPropertyName("backwardAdjustmentOccurred")]
    public bool BackwardAdjustmentOccurred { get; set; }

    [JsonPropertyName("serverTimeBefore")]
    public string? ServerTimeBefore { get; set; }

    [JsonPropertyName("scannerTimeBefore")]
    public string? ScannerTimeBefore { get; set; }

    [JsonPropertyName("offsetBeforeSeconds")]
    public long? OffsetBeforeSeconds { get; set; }

    [JsonPropertyName("serverTimeApplied")]
    public string? ServerTimeApplied { get; set; }

    [JsonPropertyName("serverTimeAfter")]
    public string? ServerTimeAfter { get; set; }

    [JsonPropertyName("scannerTimeAfter")]
    public string? ScannerTimeAfter { get; set; }

    [JsonPropertyName("offsetAfterSeconds")]
    public long? OffsetAfterSeconds { get; set; }

    [JsonPropertyName("sdkLastError")]
    public int? SdkLastError { get; set; }

    [JsonPropertyName("disconnectedSafely")]
    public bool DisconnectedSafely { get; set; }

    [JsonPropertyName("durationMs")]
    public long DurationMs { get; set; }
}

internal static class Program
{
    private const string DateTimeFormat = "yyyy-MM-dd HH:mm:ss";
    private const string CliVersion = "2.1.19-hf24.3";

    private static readonly string[] RequiredSdkPeFiles =
    [
        "ScannerTimeCli.exe",
        "ScannerTimeCli.dll",
        "FK623Attend.dll",
        "FKAttend.dll",
        "FKPwdEncDec.dll",
        "FKViaDev.dll",
        "LFWViaDev.dll",
        "FpDataConv.dll",
        "FaceDataConv.dll",
        "UniversalOfflineSDK.dll",
        "Interop.RealSvrOcxTcpLib.dll"
    ];

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    public static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        var sw = Stopwatch.StartNew();

        string mode = "";
        int machineNo = 0;
        string ipAddress = "";
        int port = 5005;
        int timeoutMs = NativeFk623Sdk.DefaultTimeoutMs;
        int toleranceSeconds = 5;
        bool readPasswordFromStdin = false;
        bool allowBackwardAdjustment = false;
        long? confirmedOffsetSeconds = null;
        long maxBackwardDriftDeltaSeconds = 30;
        string requestId = "";
        string lockDir = "";
        int holdLockMs = 0;

        try
        {
            if (args == null || args.Length == 0)
            {
                return WriteResult(new CliOutputPayload
                {
                    Ok = false,
                    Success = false,
                    Mode = "UNKNOWN",
                    Status = "INVALID_ARGUMENTS",
                    ErrorCode = "MISSING_ARGUMENTS",
                    ErrorMessage = "กรุณาระบุโหมดการทำงาน (--mode GetTime หรือ --mode SyncTime หรือ --version/--help) พร้อมพารามิเตอร์เครื่องสแกน",
                    Message = "กรุณาระบุโหมดการทำงาน (--mode GetTime หรือ --mode SyncTime หรือ --version/--help) พร้อมพารามิเตอร์เครื่องสแกน",
                    ExitCode = ExitCodes.InvalidArguments,
                    DurationMs = sw.ElapsedMilliseconds
                });
            }

            for (int i = 0; i < args.Length; i++)
            {
                string arg = (args[i] ?? "").Trim();
                if (string.IsNullOrEmpty(arg))
                {
                    continue;
                }

                string lower = arg.ToLowerInvariant();
                if (lower == "--version" || lower == "-v" || lower == "--help" || lower == "-h" || lower == "--smoke-test")
                {
                    return ExecuteRuntimeSmokeTest(sw, lower);
                }

                if (lower == "--password" ||
                    lower == "--net-password" ||
                    lower == "--pwd" ||
                    lower == "-p" ||
                    lower == "--auth-token" ||
                    lower == "--secret" ||
                    lower.StartsWith("--password=") ||
                    lower.StartsWith("--net-password=") ||
                    lower.StartsWith("--pwd=") ||
                    lower.StartsWith("password=") ||
                    lower.StartsWith("--auth-token=") ||
                    lower.StartsWith("--secret="))
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Ok = false,
                        Success = false,
                        Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                        Status = "SECURITY_VIOLATION",
                        ErrorCode = "CLI_PASSWORD_ARGUMENT_FORBIDDEN",
                        ErrorMessage = "ห้ามส่งรหัสผ่านเครื่องสแกนหรือโทเคนความลับผ่าน Command Line Arguments เด็ดขาด",
                        Message = "ห้ามส่งรหัสผ่านเครื่องสแกนหรือโทเคนความลับผ่าน Command Line Arguments เด็ดขาด",
                        ExitCode = ExitCodes.InvalidArguments,
                        MachineNo = machineNo,
                        Ip = ipAddress,
                        IpAddress = ipAddress,
                        Port = port,
                        DurationMs = sw.ElapsedMilliseconds
                    });
                }

                if ((lower == "gettime" || lower == "synctime") && string.IsNullOrEmpty(mode))
                {
                    mode = lower == "gettime" ? "GetTime" : "SyncTime";
                    continue;
                }

                if (lower == "--mode")
                {
                    if (i + 1 >= args.Length)
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "MISSING_MODE_VALUE", "กรุณาระบุค่าหลัง --mode (GetTime หรือ SyncTime)");
                    }
                    mode = (args[++i] ?? "").Trim();
                }
                else if (lower == "--machine" || lower == "--machine-no")
                {
                    if (i + 1 >= args.Length || !int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out machineNo))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_MACHINE_NO", "หมายเลขเครื่องสแกน (--machine-no) ต้องเป็นจำนวนเต็มบวก");
                    }
                }
                else if (lower == "--ip")
                {
                    if (i + 1 >= args.Length)
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_IP_ADDRESS", "กรุณาระบุ IP Address ของเครื่องสแกน (--ip)");
                    }
                    ipAddress = (args[++i] ?? "").Trim();
                }
                else if (lower == "--port")
                {
                    if (i + 1 >= args.Length || !int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out port))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_PORT", "พอร์ตเครื่องสแกน (--port) ต้องเป็นตัวเลข 1..65535");
                    }
                }
                else if (lower == "--timeout-ms")
                {
                    if (i + 1 >= args.Length || !int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out timeoutMs))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_TIMEOUT", "ค่า --timeout-ms ต้องเป็นตัวเลขจำนวนเต็มบวก");
                    }
                }
                else if (lower == "--tolerance-sec")
                {
                    if (i + 1 >= args.Length || !int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out toleranceSeconds))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_TOLERANCE", "ค่า --tolerance-sec ต้องเป็นตัวเลขจำนวนเต็มบวก");
                    }
                }
                else if (lower == "--password-stdin")
                {
                    readPasswordFromStdin = true;
                }
                else if (lower == "--allow-backward")
                {
                    allowBackwardAdjustment = true;
                }
                else if (lower == "--confirmed-offset-sec")
                {
                    if (i + 1 >= args.Length || !long.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out long parsedConfirmedOffset))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_CONFIRMED_OFFSET", "ค่า --confirmed-offset-sec ต้องเป็นตัวเลขจำนวนเต็ม");
                    }
                    confirmedOffsetSeconds = parsedConfirmedOffset;
                }
                else if (lower == "--max-backward-drift-delta-sec")
                {
                    if (i + 1 >= args.Length || !long.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out maxBackwardDriftDeltaSeconds))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_BACKWARD_DELTA", "ค่า --max-backward-drift-delta-sec ต้องเป็นจำนวนเต็มบวก");
                    }
                }
                else if (lower == "--request-id")
                {
                    if (i + 1 >= args.Length)
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_REQUEST_ID", "กรุณาระบุค่าหลัง --request-id");
                    }
                    requestId = (args[++i] ?? "").Trim();
                }
                else if (lower == "--lock-dir")
                {
                    if (i + 1 >= args.Length)
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_LOCK_DIR", "กรุณาระบุค่าหลัง --lock-dir");
                    }
                    lockDir = (args[++i] ?? "").Trim();
                }
                else if (lower == "--hold-lock-ms")
                {
                    if (i + 1 >= args.Length || !int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out holdLockMs))
                    {
                        return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_HOLD_LOCK_MS", "ค่า --hold-lock-ms ต้องเป็นตัวเลขจำนวนเต็มบวก");
                    }
                    holdLockMs = Math.Clamp(holdLockMs, 0, 5000);
                }
                else
                {
                    return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "UNSUPPORTED_ARGUMENT", $"ไม่รองรับพารามิเตอร์หรือคำสั่ง '{arg}'");
                }
            }

            if (!string.Equals(mode, "GetTime", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(mode, "SyncTime", StringComparison.OrdinalIgnoreCase))
            {
                return WriteResult(new CliOutputPayload
                {
                    Ok = false,
                    Success = false,
                    Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                    Status = "UNSUPPORTED_COMMAND",
                    ErrorCode = "UNSUPPORTED_COMMAND",
                    ErrorMessage = "ScannerTimeCli.exe รองรับเฉพาะคำสั่ง GetTime และ SyncTime เท่านั้น",
                    Message = "ScannerTimeCli.exe รองรับเฉพาะคำสั่ง GetTime และ SyncTime เท่านั้น",
                    ExitCode = ExitCodes.InvalidArguments,
                    MachineNo = machineNo,
                    Ip = ipAddress,
                    IpAddress = ipAddress,
                    Port = port,
                    DurationMs = sw.ElapsedMilliseconds
                });
            }

            mode = string.Equals(mode, "GetTime", StringComparison.OrdinalIgnoreCase) ? "GetTime" : "SyncTime";

            if (machineNo <= 0 || machineNo > 9999)
            {
                return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_MACHINE_NO", "หมายเลขเครื่องสแกน (machineNo) ต้องอยู่ระหว่าง 1 ถึง 9999");
            }

            if (!IsValidStrictIpv4(ipAddress))
            {
                return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_IP_ADDRESS", "รูปแบบ IPv4 Address ของเครื่องสแกนไม่ถูกต้อง");
            }

            if (port < 1 || port > 65535)
            {
                return FailInvalidArgs(sw, mode, machineNo, ipAddress, port, "INVALID_PORT", "พอร์ตเครื่องสแกนต้องอยู่ระหว่าง 1 ถึง 65535");
            }

            timeoutMs = Math.Clamp(timeoutMs, 1000, 30000);
            toleranceSeconds = Math.Clamp(toleranceSeconds, 1, 60);
            maxBackwardDriftDeltaSeconds = Math.Clamp(maxBackwardDriftDeltaSeconds, 1, 300);

            // Module 02 (HF241-R02): Validate & resolve the single trusted canonical lock directory
            if (!TryResolveTrustedCanonicalLockDirectory(lockDir, out string resolvedLockDir, out string lockDirErrorCode, out string lockDirErrorMessage))
            {
                return WriteResult(new CliOutputPayload
                {
                    Ok = false,
                    Success = false,
                    Mode = mode,
                    Status = "SECURITY_VIOLATION",
                    ErrorCode = lockDirErrorCode,
                    ErrorMessage = lockDirErrorMessage,
                    Message = lockDirErrorMessage,
                    ExitCode = ExitCodes.DirectSyncTimeForbidden,
                    MachineNo = machineNo,
                    Ip = ipAddress,
                    IpAddress = ipAddress,
                    Port = port,
                    ToleranceSeconds = toleranceSeconds,
                    ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                    DurationMs = sw.ElapsedMilliseconds
                });
            }

            // Module 03 (HF241-R03): Atomic Cross-Process Device Locking (eliminates TOCTOU race between Check and Connect)
            if (!TryAcquireOrVerifyAtomicDeviceLock(
                resolvedLockDir,
                mode,
                machineNo,
                ipAddress,
                requestId,
                out AcquiredCliLockHandle? cliLockHandle,
                out string lockFailCode,
                out string lockFailMessage,
                out int lockFailExitCode))
            {
                return WriteResult(new CliOutputPayload
                {
                    Ok = false,
                    Success = false,
                    Mode = mode,
                    Status = lockFailExitCode == ExitCodes.DirectSyncTimeForbidden ? "SECURITY_VIOLATION" : "DEVICE_BUSY",
                    ErrorCode = lockFailCode,
                    ErrorMessage = lockFailMessage,
                    Message = lockFailMessage,
                    ExitCode = lockFailExitCode,
                    MachineNo = machineNo,
                    Ip = ipAddress,
                    IpAddress = ipAddress,
                    Port = port,
                    ToleranceSeconds = toleranceSeconds,
                    ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                    DurationMs = sw.ElapsedMilliseconds
                });
            }

            try
            {
                if (holdLockMs > 0)
                {
                    Thread.Sleep(holdLockMs);
                }

                // Module 02.3 (HF241-R02 & HF242-R05): Atomic Single-Use Cryptographic SyncTime Authorization Ticket
                if (mode == "SyncTime")
                {
                    string ticketErrCode = "DIRECT_SYNCTIME_FORBIDDEN";
                    string ticketErrMsg = "Direct CLI execution of SyncTime is forbidden without Backend authorization ticket";
                    if (cliLockHandle == null ||
                        !VerifyAndConsumeBackendSyncTimeTicket(
                            resolvedLockDir,
                            requestId,
                            machineNo,
                            ipAddress,
                            port,
                            allowBackwardAdjustment,
                            confirmedOffsetSeconds,
                            maxBackwardDriftDeltaSeconds,
                            cliLockHandle,
                            out ticketErrCode,
                            out ticketErrMsg))
                    {
                        return WriteResult(new CliOutputPayload
                        {
                            Ok = false,
                            Success = false,
                            Mode = mode,
                            Status = "SECURITY_VIOLATION",
                            ErrorCode = ticketErrCode,
                            ErrorMessage = ticketErrMsg,
                            Message = ticketErrMsg,
                            ExitCode = ExitCodes.DirectSyncTimeForbidden,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }
                }

                if (IntPtr.Size != 4 || RuntimeInformation.ProcessArchitecture != Architecture.X86)
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Ok = false,
                        Success = false,
                        Mode = mode,
                        Status = "ARCHITECTURE_MISMATCH",
                        ErrorCode = "ARCHITECTURE_MISMATCH_X86_REQUIRED",
                        ErrorMessage = "ScannerTimeCli.exe ต้องรันภายใต้ .NET 10 x86 (32-bit) เท่านั้นเพื่อให้เข้ากันได้กับ FK623Attend.dll",
                        Message = "ScannerTimeCli.exe ต้องรันภายใต้ .NET 10 x86 (32-bit) เท่านั้นเพื่อให้เข้ากันได้กับ FK623Attend.dll",
                        ExitCode = ExitCodes.ArchitectureOrSdkError,
                        ProcessArchitecture = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(),
                        PointerSizeBits = IntPtr.Size * 8,
                        MachineNo = machineNo,
                        Ip = ipAddress,
                        IpAddress = ipAddress,
                        Port = port,
                        ToleranceSeconds = toleranceSeconds,
                        DurationMs = sw.ElapsedMilliseconds
                    });
                }

                int netPassword = ResolveNetPasswordSafely(readPasswordFromStdin);

                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                NativeFk623Sdk.SetDllDirectory(baseDir);

                int handle = 0;
                bool deviceDisabled = false;
                bool disconnectedSafely = false;

                try
                {
                    handle = NativeFk623Sdk.FK_ConnectNet(
                        machineNo,
                        ipAddress,
                        port,
                        timeoutMs,
                        NativeFk623Sdk.DefaultProtocolType,
                        netPassword,
                        NativeFk623Sdk.DefaultLicense
                    );

                    if (handle <= 0)
                    {
                        string errMsg = $"ไม่สามารถเชื่อมต่อเครื่องสแกน #{machineNo} ({ipAddress}:{port}) ได้ (FK_ConnectNet={handle})";
                        return WriteResult(new CliOutputPayload
                        {
                            Ok = false,
                            Success = false,
                            Mode = mode,
                            Status = "UNREACHABLE",
                            ErrorCode = "CONNECT_FAILED",
                            ErrorMessage = errMsg,
                            Message = errMsg,
                            ExitCode = ExitCodes.ConnectFailed,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                            SdkLastError = handle,
                            DisconnectedSafely = true,
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }

                    if (mode == "GetTime")
                    {
                        if (!TryReadScannerDeviceTime(handle, out DateTime scannerNow, out int readErr))
                        {
                            string errMsg = $"เชื่อมต่อเครื่องสแกน #{machineNo} สำเร็จ แต่ไม่สามารถอ่านเวลาเครื่องสแกนได้ (SDK Error={readErr})";
                            return WriteResult(new CliOutputPayload
                            {
                                Ok = false,
                                Success = false,
                                Mode = mode,
                                Status = "READ_TIME_FAILED",
                                ErrorCode = "READ_TIME_FAILED",
                                ErrorMessage = errMsg,
                                Message = errMsg,
                                ExitCode = ExitCodes.ReadTimeFailed,
                                MachineNo = machineNo,
                                Ip = ipAddress,
                                IpAddress = ipAddress,
                                Port = port,
                                ToleranceSeconds = toleranceSeconds,
                                ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                                SdkLastError = readErr,
                                DisconnectedSafely = true,
                                DurationMs = sw.ElapsedMilliseconds
                            });
                        }

                        DateTime serverNow = GetCurrentBangkokTime();
                        long offsetSec = ComputeOffsetSeconds(scannerNow, serverNow);
                        bool withinTol = Math.Abs(offsetSec) <= toleranceSeconds;
                        string direction = offsetSec == 0 ? "EXACT" : offsetSec > 0 ? "AHEAD" : "BEHIND";
                        string status = withinTol ? "IN_SYNC" : "DRIFT_DETECTED";

                        return WriteResult(new CliOutputPayload
                        {
                            Ok = true,
                            Success = true,
                            Mode = mode,
                            Status = status,
                            ErrorCode = null,
                            ErrorMessage = null,
                            Message = withinTol
                                ? $"เวลาเครื่องสแกน #{machineNo} อยู่ในเกณฑ์ปกติ (คลาดเคลื่อน {FormatSignedSeconds(offsetSec)})"
                                : $"เวลาเครื่องสแกน #{machineNo} คลาดเคลื่อนจาก Server ({FormatSignedSeconds(offsetSec)})",
                            ExitCode = ExitCodes.Success,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(serverNow),
                            ScannerTime = FormatBangkokTime(scannerNow),
                            OffsetSeconds = offsetSec,
                            DriftDirection = direction,
                            InSync = withinTol,
                            IsWithinTolerance = withinTol,
                            Verified = true,
                            DisconnectedSafely = true,
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }

                    // SyncTime Mode: Read Before -> Backward Guard Check -> Fresh Server Time -> Set Time -> Read-back After -> Verify
                    try
                    {
                        _ = NativeFk623Sdk.FK_EnableDevice(handle, 0);
                        deviceDisabled = true;
                    }
                    catch
                    {
                        // Continue even if model ignores EnableDevice(0)
                    }

                    if (!TryReadScannerDeviceTime(handle, out DateTime scannerBefore, out int beforeErr))
                    {
                        string errMsg = $"ไม่สามารถอ่านเวลาเครื่องสแกน #{machineNo} ก่อนทำการปรับเวลาได้ (SDK Error={beforeErr})";
                        return WriteResult(new CliOutputPayload
                        {
                            Ok = false,
                            Success = false,
                            Mode = mode,
                            Status = "READ_TIME_FAILED",
                            ErrorCode = "READ_TIME_FAILED",
                            ErrorMessage = errMsg,
                            Message = errMsg,
                            ExitCode = ExitCodes.ReadTimeFailed,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                            SdkLastError = beforeErr,
                            DisconnectedSafely = true,
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }

                    DateTime serverBefore = GetCurrentBangkokTime();
                    long offsetBeforeSec = ComputeOffsetSeconds(scannerBefore, serverBefore);

                    if (offsetBeforeSec > 0)
                    {
                        if (!allowBackwardAdjustment)
                        {
                            string bwMsg = $"เครื่องสแกน #{machineNo} มีเวลาเร็วกว่า Server (+{offsetBeforeSec} วินาที) การปรับเวลาให้ตรงกับ Server จะย้อนเวลาเครื่องกลับ กรุณายืนยันการปรับเวลาย้อนหลังก่อนดำเนินการ";
                            return WriteResult(new CliOutputPayload
                            {
                                Ok = false,
                                Success = false,
                                Mode = mode,
                                Status = "BACKWARD_CONFIRMATION_REQUIRED",
                                ErrorCode = "BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED",
                                ErrorMessage = bwMsg,
                                Message = bwMsg,
                                ExitCode = ExitCodes.BackwardConfirmationRequired,
                                MachineNo = machineNo,
                                Ip = ipAddress,
                                IpAddress = ipAddress,
                                Port = port,
                                ToleranceSeconds = toleranceSeconds,
                                ServerTime = FormatBangkokTime(serverBefore),
                                ScannerTime = FormatBangkokTime(scannerBefore),
                                OffsetSeconds = offsetBeforeSec,
                                DriftDirection = "AHEAD",
                                ServerTimeBefore = FormatBangkokTime(serverBefore),
                                ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                                OffsetBeforeSeconds = offsetBeforeSec,
                                Verified = false,
                                DisconnectedSafely = true,
                                DurationMs = sw.ElapsedMilliseconds
                            });
                        }

                        if (confirmedOffsetSeconds.HasValue &&
                            (confirmedOffsetSeconds.Value <= 0 ||
                             Math.Abs(offsetBeforeSec - confirmedOffsetSeconds.Value) > maxBackwardDriftDeltaSeconds))
                        {
                            string scopeMsg = $"ค่าความคลาดเคลื่อนล่าสุดของเครื่องสแกน #{machineNo} (+{offsetBeforeSec} วินาที) เปลี่ยนแปลงไปจากค่าที่ผู้ดูแลระบบยืนยันไว้ (+{confirmedOffsetSeconds.Value} วินาที) เกินขอบเขตความปลอดภัย (±{maxBackwardDriftDeltaSeconds} วินาที) กรุณาตรวจสอบและยืนยันใหม่อีกครั้ง";
                            return WriteResult(new CliOutputPayload
                            {
                                Ok = false,
                                Success = false,
                                Mode = mode,
                                Status = "BACKWARD_CONFIRMATION_SCOPE_MISMATCH",
                                ErrorCode = "BACKWARD_CONFIRMATION_SCOPE_MISMATCH",
                                ErrorMessage = scopeMsg,
                                Message = scopeMsg,
                                ExitCode = ExitCodes.BackwardConfirmationRequired,
                                MachineNo = machineNo,
                                Ip = ipAddress,
                                IpAddress = ipAddress,
                                Port = port,
                                ToleranceSeconds = toleranceSeconds,
                                ServerTime = FormatBangkokTime(serverBefore),
                                ScannerTime = FormatBangkokTime(scannerBefore),
                                OffsetSeconds = offsetBeforeSec,
                                DriftDirection = "AHEAD",
                                ServerTimeBefore = FormatBangkokTime(serverBefore),
                                ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                                OffsetBeforeSeconds = offsetBeforeSec,
                                Verified = false,
                                DisconnectedSafely = true,
                                DurationMs = sw.ElapsedMilliseconds
                            });
                        }
                    }

                    DateTime targetServerTime = GetCurrentBangkokTime();
                    if (!TrySetScannerDeviceTime(handle, targetServerTime, out int setErr))
                    {
                        string errMsg = $"คำสั่งตั้งเวลาเครื่องสแกน #{machineNo} ไม่สำเร็จ (SDK Error={setErr})";
                        return WriteResult(new CliOutputPayload
                        {
                            Ok = false,
                            Success = false,
                            Mode = mode,
                            Status = "SET_TIME_FAILED",
                            ErrorCode = "SET_TIME_FAILED",
                            ErrorMessage = errMsg,
                            Message = errMsg,
                            ExitCode = ExitCodes.SetTimeFailed,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(targetServerTime),
                            ScannerTime = FormatBangkokTime(scannerBefore),
                            OffsetSeconds = offsetBeforeSec,
                            ServerTimeBefore = FormatBangkokTime(serverBefore),
                            ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                            OffsetBeforeSeconds = offsetBeforeSec,
                            ServerTimeApplied = FormatBangkokTime(targetServerTime),
                            SdkLastError = setErr,
                            Verified = false,
                            DisconnectedSafely = true,
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }

                    if (!TryReadScannerDeviceTime(handle, out DateTime scannerAfter, out int afterErr))
                    {
                        string errMsg = $"ส่งคำสั่งปรับเวลาเครื่องสแกน #{machineNo} แล้ว แต่ไม่สามารถอ่านเวลายืนยันหลังการปรับได้ (SDK Error={afterErr})";
                        return WriteResult(new CliOutputPayload
                        {
                            Ok = false,
                            Success = false,
                            Mode = mode,
                            Status = "VERIFICATION_FAILED",
                            ErrorCode = "VERIFICATION_READBACK_FAILED",
                            ErrorMessage = errMsg,
                            Message = errMsg,
                            ExitCode = ExitCodes.VerificationFailed,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(targetServerTime),
                            ServerTimeBefore = FormatBangkokTime(serverBefore),
                            ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                            OffsetBeforeSeconds = offsetBeforeSec,
                            ServerTimeApplied = FormatBangkokTime(targetServerTime),
                            SdkLastError = afterErr,
                            Verified = false,
                            DisconnectedSafely = true,
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }

                    DateTime serverAfter = GetCurrentBangkokTime();
                    long offsetAfterSec = ComputeOffsetSeconds(scannerAfter, serverAfter);
                    bool verifiedWithinTolerance = Math.Abs(offsetAfterSec) <= toleranceSeconds;
                    string directionAfter = offsetAfterSec == 0 ? "EXACT" : offsetAfterSec > 0 ? "AHEAD" : "BEHIND";

                    if (!verifiedWithinTolerance)
                    {
                        string errMsg = $"อ่านเวลายืนยันหลังปรับเวลาเครื่อง #{machineNo} แล้วพบว่าเวลายังคลาดเคลื่อนเกินเกณฑ์ ({FormatSignedSeconds(offsetAfterSec)}, เกณฑ์ ±{toleranceSeconds} วินาที)";
                        return WriteResult(new CliOutputPayload
                        {
                            Ok = false,
                            Success = false,
                            Mode = mode,
                            Status = "VERIFICATION_FAILED",
                            ErrorCode = "VERIFICATION_DRIFT_EXCEEDED",
                            ErrorMessage = errMsg,
                            Message = errMsg,
                            ExitCode = ExitCodes.VerificationFailed,
                            MachineNo = machineNo,
                            Ip = ipAddress,
                            IpAddress = ipAddress,
                            Port = port,
                            ToleranceSeconds = toleranceSeconds,
                            ServerTime = FormatBangkokTime(serverAfter),
                            ScannerTime = FormatBangkokTime(scannerAfter),
                            OffsetSeconds = offsetAfterSec,
                            DriftDirection = directionAfter,
                            InSync = false,
                            IsWithinTolerance = false,
                            Verified = false,
                            BackwardAdjustmentOccurred = offsetBeforeSec > 0,
                            ServerTimeBefore = FormatBangkokTime(serverBefore),
                            ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                            OffsetBeforeSeconds = offsetBeforeSec,
                            ServerTimeApplied = FormatBangkokTime(targetServerTime),
                            ServerTimeAfter = FormatBangkokTime(serverAfter),
                            ScannerTimeAfter = FormatBangkokTime(scannerAfter),
                            OffsetAfterSeconds = offsetAfterSec,
                            DisconnectedSafely = true,
                            DurationMs = sw.ElapsedMilliseconds
                        });
                    }

                    return WriteResult(new CliOutputPayload
                    {
                        Ok = true,
                        Success = true,
                        Mode = mode,
                        Status = "SYNCED_AND_VERIFIED",
                        ErrorCode = null,
                        ErrorMessage = null,
                        Message = $"ปรับเวลาเครื่องสแกน #{machineNo} และอ่านเวลายืนยันสำเร็จ (ก่อนปรับ {FormatSignedSeconds(offsetBeforeSec)} -> หลังปรับ {FormatSignedSeconds(offsetAfterSec)})",
                        ExitCode = ExitCodes.Success,
                        MachineNo = machineNo,
                        Ip = ipAddress,
                        IpAddress = ipAddress,
                        Port = port,
                        ToleranceSeconds = toleranceSeconds,
                        ServerTime = FormatBangkokTime(serverAfter),
                        ScannerTime = FormatBangkokTime(scannerAfter),
                        OffsetSeconds = offsetAfterSec,
                        DriftDirection = directionAfter,
                        InSync = true,
                        IsWithinTolerance = true,
                        Verified = true,
                        BackwardAdjustmentOccurred = offsetBeforeSec > 0,
                        ServerTimeBefore = FormatBangkokTime(serverBefore),
                        ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                        OffsetBeforeSeconds = offsetBeforeSec,
                        ServerTimeApplied = FormatBangkokTime(targetServerTime),
                        ServerTimeAfter = FormatBangkokTime(serverAfter),
                        ScannerTimeAfter = FormatBangkokTime(scannerAfter),
                        OffsetAfterSeconds = offsetAfterSec,
                        DisconnectedSafely = true,
                        DurationMs = sw.ElapsedMilliseconds
                    });
                }
                finally
                {
                    if (handle > 0)
                    {
                        if (deviceDisabled)
                        {
                            try
                            {
                                _ = NativeFk623Sdk.FK_EnableDevice(handle, 1);
                            }
                            catch
                            {
                                // Ignore re-enable exception on disconnect
                            }
                        }

                        try
                        {
                            NativeFk623Sdk.FK_DisConnect(handle);
                            disconnectedSafely = true;
                        }
                        catch
                        {
                            // Ensure finally never throws out of Main
                        }
                    }
                    _ = disconnectedSafely;
                }
            }
            finally
            {
                ReleaseCliDeviceLock(cliLockHandle);
            }
        }
        catch (DllNotFoundException dllEx)
        {
            string errMsg = $"ไม่พบไฟล์ไลบรารี FK623Attend.dll สำหรับเชื่อมต่อเครื่องสแกน ({SanitizeMessage(dllEx.Message)})";
            return WriteResult(new CliOutputPayload
            {
                Ok = false,
                Success = false,
                Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                Status = "SDK_LOAD_ERROR",
                ErrorCode = "SDK_DLL_NOT_FOUND",
                ErrorMessage = errMsg,
                Message = errMsg,
                ExitCode = ExitCodes.ArchitectureOrSdkError,
                MachineNo = machineNo,
                Ip = ipAddress,
                IpAddress = ipAddress,
                Port = port,
                ToleranceSeconds = toleranceSeconds,
                DurationMs = sw.ElapsedMilliseconds
            });
        }
        catch (BadImageFormatException imgEx)
        {
            string errMsg = $"รูปแบบสถาปัตยกรรม DLL ไม่ตรงกับโปรเซส 32-bit x86 ({SanitizeMessage(imgEx.Message)})";
            return WriteResult(new CliOutputPayload
            {
                Ok = false,
                Success = false,
                Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                Status = "ARCHITECTURE_MISMATCH",
                ErrorCode = "BAD_IMAGE_FORMAT_X86_REQUIRED",
                ErrorMessage = errMsg,
                Message = errMsg,
                ExitCode = ExitCodes.ArchitectureOrSdkError,
                MachineNo = machineNo,
                Ip = ipAddress,
                IpAddress = ipAddress,
                Port = port,
                ToleranceSeconds = toleranceSeconds,
                DurationMs = sw.ElapsedMilliseconds
            });
        }
        catch (Exception ex)
        {
            string errMsg = $"เกิดข้อผิดพลาดในการทำงานของ ScannerTimeCli: {SanitizeMessage(ex.Message)}";
            return WriteResult(new CliOutputPayload
            {
                Ok = false,
                Success = false,
                Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                Status = "UNEXPECTED_ERROR",
                ErrorCode = "UNEXPECTED_CLI_ERROR",
                ErrorMessage = errMsg,
                Message = errMsg,
                ExitCode = ExitCodes.UnexpectedError,
                MachineNo = machineNo,
                Ip = ipAddress,
                IpAddress = ipAddress,
                Port = port,
                ToleranceSeconds = toleranceSeconds,
                DurationMs = sw.ElapsedMilliseconds
            });
        }
    }

    // ========================================================================
    // Module 04 (HF241-R04): Windows x86 Runtime Smoke Test
    // ========================================================================
    private static int ExecuteRuntimeSmokeTest(Stopwatch sw, string flag)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        List<string> missingOrInvalid = [];

        foreach (string fileName in RequiredSdkPeFiles)
        {
            string fullPath = Path.Combine(baseDir, fileName);
            if (!File.Exists(fullPath))
            {
                missingOrInvalid.Add($"{fileName}:MISSING");
                continue;
            }
            if (!VerifyPeMachineX86(fullPath))
            {
                missingOrInvalid.Add($"{fileName}:NOT_X86_PE");
            }
        }

        string actualProcessArch = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant();
        int pointerSizeBits = IntPtr.Size * 8;
        bool isWindows = OperatingSystem.IsWindows();
        bool isActualX86Process = RuntimeInformation.ProcessArchitecture == Architecture.X86 && IntPtr.Size == 4;

        bool sdkPeVerified = missingOrInvalid.Count == 0;
        bool nativeSdkLoadVerified = sdkPeVerified;

        if (isWindows && sdkPeVerified && isActualX86Process)
        {
            try
            {
                NativeFk623Sdk.SetDllDirectory(baseDir);
                string fk623Path = Path.Combine(baseDir, "FK623Attend.dll");
                if (NativeLibrary.TryLoad(fk623Path, out IntPtr libHandle))
                {
                    try
                    {
                        bool hasConnect = NativeLibrary.TryGetExport(libHandle, "FK_ConnectNet", out _);
                        bool hasDisconnect = NativeLibrary.TryGetExport(libHandle, "FK_DisConnect", out _);
                        bool hasGetTime = NativeLibrary.TryGetExport(libHandle, "FK_GetDeviceTime", out _);
                        bool hasSetTime = NativeLibrary.TryGetExport(libHandle, "FK_SetDeviceTime", out _);
                        nativeSdkLoadVerified = hasConnect && hasDisconnect && hasGetTime && hasSetTime;
                        if (!nativeSdkLoadVerified)
                        {
                            missingOrInvalid.Add("FK623Attend.dll:MISSING_REQUIRED_EXPORTS");
                        }
                    }
                    finally
                    {
                        NativeLibrary.Free(libHandle);
                    }
                }
                else
                {
                    nativeSdkLoadVerified = false;
                    missingOrInvalid.Add("FK623Attend.dll:LOAD_FAILED");
                }
            }
            catch (Exception ex)
            {
                nativeSdkLoadVerified = false;
                missingOrInvalid.Add($"FK623Attend.dll:LOAD_EXCEPTION({SanitizeMessage(ex.Message)})");
            }
        }

        if (isWindows && !isActualX86Process)
        {
            return WriteResult(new CliOutputPayload
            {
                Ok = false,
                Success = false,
                Mode = "SmokeTest",
                Status = "ARCHITECTURE_MISMATCH",
                Version = CliVersion,
                RuntimeFramework = RuntimeInformation.FrameworkDescription,
                TargetArchitecture = "x86",
                ProcessArchitecture = actualProcessArch,
                PointerSizeBits = pointerSizeBits,
                SdkDependenciesVerified = sdkPeVerified,
                NativeSdkLoadVerified = false,
                ErrorCode = "PROCESS_ARCHITECTURE_NOT_X86",
                ErrorMessage = $"PROCESS_ARCHITECTURE_NOT_X86: ScannerTimeCli ต้องทำงานภายใต้โปรเซส 32-bit x86 (IntPtr.Size=4) แต่ตรวจพบ ProcessArchitecture={actualProcessArch} ({pointerSizeBits}-bit)",
                Message = $"PROCESS_ARCHITECTURE_NOT_X86: ScannerTimeCli ต้องทำงานภายใต้โปรเซส 32-bit x86 (IntPtr.Size=4) แต่ตรวจพบ ProcessArchitecture={actualProcessArch} ({pointerSizeBits}-bit)",
                ExitCode = ExitCodes.ArchitectureOrSdkError,
                ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                Verified = false,
                DurationMs = sw.ElapsedMilliseconds
            });
        }

        bool ok = sdkPeVerified && nativeSdkLoadVerified;
        string runtimeDesc = RuntimeInformation.FrameworkDescription;
        DateTime serverNow = GetCurrentBangkokTime();

        return WriteResult(new CliOutputPayload
        {
            Ok = ok,
            Success = ok,
            Mode = "SmokeTest",
            Status = ok ? "RUNTIME_READY" : "RUNTIME_INCOMPLETE",
            Version = CliVersion,
            RuntimeFramework = runtimeDesc,
            TargetArchitecture = "x86",
            ProcessArchitecture = actualProcessArch,
            PointerSizeBits = pointerSizeBits,
            SdkDependenciesVerified = sdkPeVerified && nativeSdkLoadVerified,
            NativeSdkLoadVerified = nativeSdkLoadVerified,
            ErrorCode = ok ? null : "RUNTIME_DEPENDENCY_MISSING_OR_INVALID",
            ErrorMessage = ok ? null : $"ตรวจพบไฟล์ Runtime หรือ Native SDK ไม่ครบหรือไม่ใช่ 32-bit x86: {string.Join(", ", missingOrInvalid)}",
            Message = ok
                ? $"ScannerTimeCli {CliVersion} ({runtimeDesc}, processArch={actualProcessArch}, {pointerSizeBits}-bit, flag={flag}) พร้อมใช้งาน และตรวจสอบ Native SDK ครบถ้วน"
                : $"ตรวจพบไฟล์ Runtime หรือ Native SDK ไม่ครบหรือไม่ใช่ 32-bit x86: {string.Join(", ", missingOrInvalid)}",
            ExitCode = ok ? ExitCodes.Success : ExitCodes.ArchitectureOrSdkError,
            ServerTime = FormatBangkokTime(serverNow),
            Verified = ok,
            DurationMs = sw.ElapsedMilliseconds
        });
    }

    private static bool VerifyPeMachineX86(string filePath)
    {
        try
        {
            byte[] header = new byte[512];
            using FileStream fs = new(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            int read = fs.Read(header, 0, header.Length);
            if (read < 64) return false;
            if (header[0] != (byte)'M' || header[1] != (byte)'Z') return false;
            int peOffset = BitConverter.ToInt32(header, 0x3C);
            if (peOffset < 0 || peOffset + 6 > read) return false;
            if (header[peOffset] != (byte)'P' || header[peOffset + 1] != (byte)'E' || header[peOffset + 2] != 0 || header[peOffset + 3] != 0)
            {
                return false;
            }
            ushort machine = BitConverter.ToUInt16(header, peOffset + 4);
            return machine == 0x014C;
        }
        catch
        {
            return false;
        }
    }

    // ========================================================================
    // Module 02 (HF241-R02): Trusted Canonical Lock Directory Resolution
    // ========================================================================
    private static bool ContainsPathTraversalSegment(string rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) return false;
        if (rawPath.IndexOf('\0') >= 0) return true;
        string[] segments = rawPath.Split(['\\', '/'], StringSplitOptions.RemoveEmptyEntries);
        foreach (string seg in segments)
        {
            if (seg == "..")
            {
                return true;
            }
        }
        return false;
    }

    private static bool HasReparsePointInHierarchy(string targetPath)
    {
        try
        {
            string current = Path.GetFullPath(targetPath);
            while (!string.IsNullOrWhiteSpace(current))
            {
                if (Directory.Exists(current) || File.Exists(current))
                {
                    FileSystemInfo fsi = Directory.Exists(current)
                        ? new DirectoryInfo(current)
                        : new FileInfo(current);
                    if ((fsi.Attributes & FileAttributes.ReparsePoint) != 0 || fsi.LinkTarget != null)
                    {
                        return true;
                    }
                }
                string? parent = Path.GetDirectoryName(current);
                if (string.IsNullOrWhiteSpace(parent) || string.Equals(parent, current, StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }
                current = parent;
            }
            return false;
        }
        catch
        {
            return true;
        }
    }

    private static string ComputeTrustedCanonicalLockDirectory()
    {
        string baseDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        string? parentDir = Path.GetDirectoryName(baseDir);
        string instanceRoot = baseDir;
        if (!string.IsNullOrWhiteSpace(parentDir))
        {
            string parentName = Path.GetFileName(parentDir);
            if (string.Equals(parentName, "App", StringComparison.OrdinalIgnoreCase))
            {
                string? grandParent = Path.GetDirectoryName(parentDir);
                instanceRoot = !string.IsNullOrWhiteSpace(grandParent) ? grandParent : parentDir;
            }
            else
            {
                instanceRoot = parentDir;
            }
        }
        return Path.GetFullPath(Path.Combine(instanceRoot, "State", "scanner_locks"))
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    }

    private static bool TryResolveTrustedCanonicalLockDirectory(
        string explicitLockDir,
        out string canonicalLockDir,
        out string errorCode,
        out string errorMessage)
    {
        canonicalLockDir = ComputeTrustedCanonicalLockDirectory();
        errorCode = "";
        errorMessage = "";

        StringComparison pathComp = OperatingSystem.IsWindows()
            ? StringComparison.OrdinalIgnoreCase
            : StringComparison.Ordinal;

        if (HasReparsePointInHierarchy(AppDomain.CurrentDomain.BaseDirectory) ||
            HasReparsePointInHierarchy(canonicalLockDir))
        {
            errorCode = "LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN";
            errorMessage = "LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN: ตรวจพบ Symbolic Link, Junction หรือ Reparse Point ในเส้นทาง Runtime Lock Directory";
            return false;
        }

        if (!string.IsNullOrWhiteSpace(explicitLockDir))
        {
            string trimmedArg = explicitLockDir.Trim();
            if (ContainsPathTraversalSegment(trimmedArg) || HasReparsePointInHierarchy(trimmedArg))
            {
                errorCode = "LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN";
                errorMessage = "LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN: ห้ามใช้ Path Traversal (..) หรือ Symbolic Link / Junction ในพารามิเตอร์ --lock-dir";
                return false;
            }

            string normalizedArg = Path.GetFullPath(trimmedArg)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (!string.Equals(normalizedArg, canonicalLockDir, pathComp))
            {
                errorCode = "UNAUTHORIZED_LOCK_DIR_OVERRIDE";
                errorMessage = "UNAUTHORIZED_LOCK_DIR_OVERRIDE: ไม่อนุญาตให้กำหนด --lock-dir นอกเหนือจาก Canonical Lock Directory ของระบบ";
                return false;
            }
        }

        string? envLockDir = Environment.GetEnvironmentVariable("SAM_ATT_SCANNER_LOCK_DIR");
        if (!string.IsNullOrWhiteSpace(envLockDir))
        {
            string trimmedEnv = envLockDir.Trim();
            if (ContainsPathTraversalSegment(trimmedEnv) || HasReparsePointInHierarchy(trimmedEnv))
            {
                errorCode = "LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN";
                errorMessage = "LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN: ห้ามใช้ Path Traversal (..) หรือ Symbolic Link / Junction ในตัวแปร SAM_ATT_SCANNER_LOCK_DIR";
                return false;
            }

            string normalizedEnv = Path.GetFullPath(trimmedEnv)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (!string.Equals(normalizedEnv, canonicalLockDir, pathComp))
            {
                errorCode = "UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE";
                errorMessage = "UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE: ไม่อนุญาตให้เปลี่ยน SAM_ATT_SCANNER_LOCK_DIR นอกเหนือจาก Canonical Lock Directory ของระบบ";
                return false;
            }
        }

        return true;
    }

    // ========================================================================
    // Module 03 (HF241-R03): Atomic Cross-Process Device Locking & Stale Recovery
    // ========================================================================
    private static string? GetLinuxProcessStartTicks(int pid)
    {
        if (pid <= 0 || OperatingSystem.IsWindows()) return null;
        try
        {
            string statPath = $"/proc/{pid}/stat";
            if (!File.Exists(statPath)) return null;
            string raw = File.ReadAllText(statPath, Encoding.ASCII);
            int closeParen = raw.LastIndexOf(')');
            if (closeParen < 0 || closeParen + 2 >= raw.Length) return null;
            string[] fields = raw[(closeParen + 2)..].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            // Field 22 in /proc/[pid]/stat is index 19 after "(comm) "
            return fields.Length > 19 ? fields[19] : null;
        }
        catch
        {
            return null;
        }
    }

    private static long GetCurrentProcessStartTimeEpochMs()
    {
        try
        {
            using Process self = Process.GetCurrentProcess();
            return new DateTimeOffset(self.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();
        }
        catch
        {
            return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        }
    }

    private static bool IsProcessAliveWithStartTime(int pid, long expectedStartEpochMs, string? expectedLinuxTicks)
    {
        if (pid <= 0) return false;
        try
        {
            if (!OperatingSystem.IsWindows())
            {
                string? actualTicks = GetLinuxProcessStartTicks(pid);
                if (actualTicks == null) return false;
                if (!string.IsNullOrWhiteSpace(expectedLinuxTicks))
                {
                    return string.Equals(actualTicks, expectedLinuxTicks, StringComparison.Ordinal);
                }
            }

            using Process proc = Process.GetProcessById(pid);
            if (proc.HasExited) return false;
            if (expectedStartEpochMs > 0)
            {
                try
                {
                    long actualStartMs = new DateTimeOffset(proc.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();
                    if (Math.Abs(actualStartMs - expectedStartEpochMs) > 5000)
                    {
                        // PID was reused by a new process started > 5 seconds apart
                        return false;
                    }
                }
                catch
                {
                    // If OS denies StartTime query on elevated process, assume alive (fail-closed)
                }
            }
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool IsLockHolderStillActive(CrossProcessDeviceLockPayload payload)
    {
        bool parentAlive = IsProcessAliveWithStartTime(
            payload.Pid,
            payload.OwnerStartTimeEpochMs,
            payload.OwnerLinuxStartTicks
        );
        if (parentAlive)
        {
            return true;
        }

        if (payload.ChildPid.HasValue && payload.ChildPid.Value > 0)
        {
            bool childAlive = IsProcessAliveWithStartTime(
                payload.ChildPid.Value,
                payload.ChildStartTimeEpochMs ?? 0,
                payload.ChildLinuxStartTicks
            );
            if (childAlive)
            {
                return true;
            }
        }

        return false;
    }

    private static FileStream? AcquireCoordinatorGate(string lockDir, int maxWaitMs = 2000)
    {
        Directory.CreateDirectory(lockDir);
        string gatePath = Path.Combine(lockDir, "scanner-coordinator-gate.lock");
        Stopwatch gateSw = Stopwatch.StartNew();

        while (gateSw.ElapsedMilliseconds < maxWaitMs)
        {
            try
            {
                FileStream fs = new(gatePath, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.Read);
                string gatePayload = JsonSerializer.Serialize(new
                {
                    pid = Environment.ProcessId,
                    ownerStartTimeEpochMs = GetCurrentProcessStartTimeEpochMs(),
                    ownerLinuxStartTicks = GetLinuxProcessStartTicks(Environment.ProcessId),
                    createdAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                });
                byte[] bytes = Encoding.UTF8.GetBytes(gatePayload);
                fs.Write(bytes, 0, bytes.Length);
                fs.Flush();
                return fs;
            }
            catch (IOException)
            {
                try
                {
                    if (File.Exists(gatePath))
                    {
                        string raw = File.ReadAllText(gatePath, Encoding.UTF8);
                        using JsonDocument doc = JsonDocument.Parse(raw);
                        JsonElement root = doc.RootElement;
                        int gatePid = root.TryGetProperty("pid", out JsonElement pEl) ? pEl.GetInt32() : 0;
                        long gateStartMs = root.TryGetProperty("ownerStartTimeEpochMs", out JsonElement sEl) ? sEl.GetInt64() : 0;
                        string? gateTicks = root.TryGetProperty("ownerLinuxStartTicks", out JsonElement tEl) && tEl.ValueKind == JsonValueKind.String
                            ? tEl.GetString()
                            : null;
                        if (gatePid > 0 && !IsProcessAliveWithStartTime(gatePid, gateStartMs, gateTicks))
                        {
                            File.Delete(gatePath);
                            continue;
                        }
                    }
                }
                catch
                {
                    // Gate is actively being written or contended; wait and retry
                }
                Thread.Sleep(15);
            }
        }
        return null;
    }

    private static void ReleaseCoordinatorGate(string lockDir, FileStream? gateStream)
    {
        if (gateStream == null) return;
        string gatePath = Path.Combine(lockDir, "scanner-coordinator-gate.lock");
        try
        {
            gateStream.Dispose();
        }
        catch
        {
            // ignore
        }
        try
        {
            if (File.Exists(gatePath))
            {
                File.Delete(gatePath);
            }
        }
        catch
        {
            // ignore
        }
    }

    private static bool VerifyParentLockOwnership(
        CrossProcessDeviceLockPayload payload,
        string requestId,
        string? rawOwnershipToken)
    {
        if (string.IsNullOrWhiteSpace(requestId) || string.IsNullOrWhiteSpace(rawOwnershipToken))
        {
            return false;
        }
        if (!string.Equals(payload.RequestId, requestId, StringComparison.Ordinal))
        {
            return false;
        }
        if (string.IsNullOrWhiteSpace(payload.LockOwnershipTokenSha256))
        {
            return false;
        }
        if (!IsProcessAliveWithStartTime(payload.Pid, payload.OwnerStartTimeEpochMs, payload.OwnerLinuxStartTicks))
        {
            return false;
        }

        string computedSha = ComputeSha256Hex(rawOwnershipToken.Trim());
        return FixedTimeHexEquals(computedSha, payload.LockOwnershipTokenSha256);
    }

    private static bool TryAcquireOrVerifyAtomicDeviceLock(
        string lockDir,
        string mode,
        int machineNo,
        string ipAddress,
        string requestId,
        out AcquiredCliLockHandle? handle,
        out string errorCode,
        out string errorMessage,
        out int exitCode)
    {
        handle = null;
        errorCode = "";
        errorMessage = "";
        exitCode = ExitCodes.DeviceBusy;

        FileStream? gate = AcquireCoordinatorGate(lockDir);
        if (gate == null)
        {
            errorCode = "SCANNER_DEVICE_BUSY";
            errorMessage = $"SCANNER_DEVICE_BUSY: ระบบจัดการล็อกเครื่องสแกน #{machineNo} กำลังทำงานอยู่ กรุณารอสักครู่";
            return false;
        }

        try
        {
            string? rawOwnershipToken = Environment.GetEnvironmentVariable("SAM_ATT_LOCK_OWNERSHIP_TOKEN");
            string normalizedIpKey = ipAddress.Trim().Replace('.', '_');
            string globalLockPath = Path.Combine(lockDir, "scanner-device-ALL.lock");
            string deviceLockPath = Path.Combine(lockDir, $"scanner-device-{machineNo}.lock");
            string ipLockPath = Path.Combine(lockDir, $"scanner-device-ip-{normalizedIpKey}.lock");

            string[] lockPathsToInspect = [globalLockPath, deviceLockPath, ipLockPath];
            CrossProcessDeviceLockPayload? verifiedParentLock = null;
            string? verifiedParentLockPath = null;

            foreach (string lockPath in lockPathsToInspect)
            {
                if (!File.Exists(lockPath))
                {
                    continue;
                }

                CrossProcessDeviceLockPayload? payload;
                try
                {
                    string rawJson = File.ReadAllText(lockPath, Encoding.UTF8);
                    payload = JsonSerializer.Deserialize<CrossProcessDeviceLockPayload>(rawJson);
                }
                catch
                {
                    payload = null;
                }

                if (payload == null || payload.Pid <= 0 || string.IsNullOrWhiteSpace(payload.LockId))
                {
                    errorCode = "SCANNER_DEVICE_LOCK_CORRUPTED";
                    errorMessage = $"SCANNER_DEVICE_LOCK_CORRUPTED: ไฟล์ล็อกเครื่องสแกน ({Path.GetFileName(lockPath)}) เสียหายหรือไม่สมบูรณ์ ระบบปฏิเสธการทำงานแบบ Fail-Closed";
                    return false;
                }

                if (payload.BlockedUnconfirmedProcess)
                {
                    errorCode = "SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS";
                    errorMessage = $"SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS: เครื่องสแกน #{machineNo} ถูกระงับชั่วคราวเนื่องจากโปรเซสก่อนหน้ายังไม่ยืนยันการปิดตัวเอง ({payload.BlockedReason ?? "Unconfirmed termination"})";
                    return false;
                }

                if (!IsLockHolderStillActive(payload))
                {
                    // Confirmed dead parent AND dead child (or PID reused) -> safe atomic stale lock cleanup inside gate
                    try
                    {
                        File.Delete(lockPath);
                    }
                    catch
                    {
                        errorCode = "SCANNER_DEVICE_BUSY";
                        errorMessage = $"SCANNER_DEVICE_BUSY: ไม่สามารถกู้คืนไฟล์ล็อกเก่าของเครื่องสแกน #{machineNo} ได้";
                        return false;
                    }
                    continue;
                }

                if (VerifyParentLockOwnership(payload, requestId, rawOwnershipToken))
                {
                    verifiedParentLock = payload;
                    verifiedParentLockPath = lockPath;
                    continue;
                }

                errorCode = "SCANNER_DEVICE_BUSY";
                errorMessage = $"SCANNER_DEVICE_BUSY: เครื่องสแกน #{machineNo} ({ipAddress}) กำลังถูกใช้งานโดยโปรเซส {payload.Operation} (PID={payload.Pid}, ผู้ใช้={payload.ActorUsername}) กรุณารอให้เสร็จสิ้นก่อน";
                return false;
            }

            if (verifiedParentLock != null && verifiedParentLockPath != null)
            {
                bool requireRegisteredChild =
                    string.Equals(Environment.GetEnvironmentVariable("SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION"), "1", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(Environment.GetEnvironmentVariable("SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION"), "true", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(Environment.GetEnvironmentVariable("SAM_ATT_SIMULATE_SKIP_CHILD_REGISTRATION"), "1", StringComparison.OrdinalIgnoreCase);

                bool simulateSkipRegistration =
                    string.Equals(Environment.GetEnvironmentVariable("SAM_ATT_SIMULATE_SKIP_CHILD_REGISTRATION"), "1", StringComparison.OrdinalIgnoreCase);

                int selfPid = Environment.ProcessId;
                bool isChildRegisteredInLock =
                    !simulateSkipRegistration &&
                    ((verifiedParentLock.ChildPid.HasValue && verifiedParentLock.ChildPid.Value == selfPid) ||
                     (verifiedParentLock.AllowedChildPids != null && verifiedParentLock.AllowedChildPids.Contains(selfPid)));

                if (requireRegisteredChild && !isChildRegisteredInLock)
                {
                    int waitLimitMs = simulateSkipRegistration ? 120 : 2000;
                    ReleaseCoordinatorGate(lockDir, gate);
                    gate = null;

                    Stopwatch regSw = Stopwatch.StartNew();
                    while (regSw.ElapsedMilliseconds < waitLimitMs)
                    {
                        Thread.Sleep(12);
                        try
                        {
                            if (File.Exists(verifiedParentLockPath))
                            {
                                string latestRaw = File.ReadAllText(verifiedParentLockPath, Encoding.UTF8);
                                CrossProcessDeviceLockPayload? latestPayload = JsonSerializer.Deserialize<CrossProcessDeviceLockPayload>(latestRaw);
                                if (latestPayload != null &&
                                    VerifyParentLockOwnership(latestPayload, requestId, rawOwnershipToken))
                                {
                                    verifiedParentLock = latestPayload;
                                    if (!simulateSkipRegistration &&
                                        ((latestPayload.ChildPid.HasValue && latestPayload.ChildPid.Value == selfPid) ||
                                         (latestPayload.AllowedChildPids != null && latestPayload.AllowedChildPids.Contains(selfPid))))
                                    {
                                        isChildRegisteredInLock = true;
                                        break;
                                    }
                                }
                            }
                        }
                        catch
                        {
                            // Lock file mid-rename by parent; retry
                        }
                    }

                    gate = AcquireCoordinatorGate(lockDir);
                    if (gate == null)
                    {
                        errorCode = "SCANNER_DEVICE_BUSY";
                        errorMessage = $"SCANNER_DEVICE_BUSY: ระบบจัดการล็อกเครื่องสแกน #{machineNo} กำลังทำงานอยู่ กรุณารอสักครู่";
                        return false;
                    }

                    if (!isChildRegisteredInLock)
                    {
                        errorCode = "SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED";
                        errorMessage = "SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED: โปรเซสหลัก (Backend) ยังไม่ได้ลงทะเบียนความเป็นเจ้าของโปรเซสลูก (Child Process Ownership Registration) ลงในไฟล์ล็อก ระบบปฏิเสธการเชื่อมต่อเครื่องสแกนแบบ Fail-Closed";
                        exitCode = string.Equals(mode, "SyncTime", StringComparison.OrdinalIgnoreCase)
                            ? ExitCodes.DirectSyncTimeForbidden
                            : ExitCodes.DeviceBusy;
                        return false;
                    }
                }

                // Refresh latest lock payload inside coordinator gate and record exact child start time
                try
                {
                    if (File.Exists(verifiedParentLockPath))
                    {
                        string latestRaw = File.ReadAllText(verifiedParentLockPath, Encoding.UTF8);
                        CrossProcessDeviceLockPayload? latestPayload = JsonSerializer.Deserialize<CrossProcessDeviceLockPayload>(latestRaw);
                        if (latestPayload != null)
                        {
                            verifiedParentLock = latestPayload;
                        }
                    }
                }
                catch
                {
                    // keep verifiedParentLock
                }

                verifiedParentLock.ChildPid = Environment.ProcessId;
                verifiedParentLock.ChildStartTimeEpochMs = GetCurrentProcessStartTimeEpochMs();
                verifiedParentLock.ChildLinuxStartTicks = GetLinuxProcessStartTicks(Environment.ProcessId);
                File.WriteAllText(verifiedParentLockPath, JsonSerializer.Serialize(verifiedParentLock, JsonOptions), new UTF8Encoding(false));

                handle = new AcquiredCliLockHandle
                {
                    LockDir = lockDir,
                    LockId = verifiedParentLock.LockId,
                    LockOwnershipTokenSha256 = verifiedParentLock.LockOwnershipTokenSha256,
                    TicketHmacKeySha256 = verifiedParentLock.TicketHmacKeySha256,
                    ParentOwnerPid = verifiedParentLock.Pid,
                    ParentOwnerStartTimeEpochMs = verifiedParentLock.OwnerStartTimeEpochMs,
                    OwnsNewLockFiles = false,
                    CreatedLockFilePaths = []
                };
                return true;
            }

            // No verified Backend parent lock: SyncTime is strictly forbidden without authorized Backend parent lock
            if (string.Equals(mode, "SyncTime", StringComparison.OrdinalIgnoreCase))
            {
                errorCode = "DIRECT_CLI_SYNCTIME_FORBIDDEN";
                errorMessage = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ไม่อนุญาตให้เรียกใช้โหมด SyncTime โดยตรงผ่าน Command Line โดยไม่ผ่านการจองล็อกและตั๋วอนุญาตจากระบบ Backend";
                exitCode = ExitCodes.DirectSyncTimeForbidden;
                return false;
            }

            // Direct GetTime CLI call: atomically create exclusive device lock + physical IP lock files via FileMode.CreateNew
            string newLockId = $"cli-lock-{Guid.NewGuid():N}";
            string newOwnershipSha = ComputeSha256Hex(Guid.NewGuid().ToString("N"));
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            long selfStartMs = GetCurrentProcessStartTimeEpochMs();
            string? selfLinuxTicks = GetLinuxProcessStartTicks(Environment.ProcessId);

            CrossProcessDeviceLockPayload cliPayload = new()
            {
                LockId = newLockId,
                Key = machineNo.ToString(CultureInfo.InvariantCulture),
                IpAddress = ipAddress,
                Operation = "TIME_CHECK",
                ActorUsername = "direct_cli",
                Pid = Environment.ProcessId,
                OwnerStartTimeEpochMs = selfStartMs,
                OwnerLinuxStartTicks = selfLinuxTicks,
                RequestId = string.IsNullOrWhiteSpace(requestId) ? newLockId : requestId,
                LockOwnershipTokenSha256 = newOwnershipSha,
                StartedAtMs = nowMs,
                BlockedUnconfirmedProcess = false,
                BlockedReason = null
            };

            byte[] payloadBytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(cliPayload, JsonOptions));
            List<string> createdPaths = [];

            try
            {
                using (FileStream devFs = new(deviceLockPath, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
                {
                    devFs.Write(payloadBytes, 0, payloadBytes.Length);
                    devFs.Flush();
                }
                createdPaths.Add(deviceLockPath);

                using (FileStream ipFs = new(ipLockPath, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
                {
                    ipFs.Write(payloadBytes, 0, payloadBytes.Length);
                    ipFs.Flush();
                }
                createdPaths.Add(ipLockPath);

                handle = new AcquiredCliLockHandle
                {
                    LockDir = lockDir,
                    LockId = newLockId,
                    LockOwnershipTokenSha256 = newOwnershipSha,
                    ParentOwnerPid = Environment.ProcessId,
                    ParentOwnerStartTimeEpochMs = selfStartMs,
                    OwnsNewLockFiles = true,
                    CreatedLockFilePaths = createdPaths
                };
                return true;
            }
            catch
            {
                foreach (string created in createdPaths)
                {
                    try { File.Delete(created); } catch { }
                }
                errorCode = "SCANNER_DEVICE_BUSY";
                errorMessage = $"SCANNER_DEVICE_BUSY: เครื่องสแกน #{machineNo} ({ipAddress}) กำลังถูกใช้งานโดยโปรเซสอื่นในขณะนี้";
                return false;
            }
        }
        finally
        {
            ReleaseCoordinatorGate(lockDir, gate);
        }
    }

    private static void ReleaseCliDeviceLock(AcquiredCliLockHandle? handle)
    {
        if (handle == null || !handle.OwnsNewLockFiles || handle.CreatedLockFilePaths.Count == 0)
        {
            return;
        }

        FileStream? gate = AcquireCoordinatorGate(handle.LockDir, 1500);
        try
        {
            foreach (string lockPath in handle.CreatedLockFilePaths)
            {
                try
                {
                    if (!File.Exists(lockPath)) continue;
                    string raw = File.ReadAllText(lockPath, Encoding.UTF8);
                    CrossProcessDeviceLockPayload? payload = JsonSerializer.Deserialize<CrossProcessDeviceLockPayload>(raw);
                    if (payload != null &&
                        string.Equals(payload.LockId, handle.LockId, StringComparison.Ordinal) &&
                        !payload.BlockedUnconfirmedProcess)
                    {
                        File.Delete(lockPath);
                    }
                }
                catch
                {
                    // ignore cleanup failure
                }
            }
        }
        finally
        {
            ReleaseCoordinatorGate(handle.LockDir, gate);
        }
    }

    // ========================================================================
    // Module 02.3 (HF241-R02 & HF242-R05): Atomic Single-Use Cryptographic Ticket Verification
    // ========================================================================
    private static string BuildCanonicalTicketSigningInput(SyncTimeAuthTicket t)
    {
        string confirmedStr = t.ConfirmedBackwardOffsetSeconds.HasValue
            ? t.ConfirmedBackwardOffsetSeconds.Value.ToString(CultureInfo.InvariantCulture)
            : "null";
        return string.Join("|", [
            t.RequestId,
            t.MachineNo.ToString(CultureInfo.InvariantCulture),
            t.IpAddress.ToLowerInvariant(),
            t.Port.ToString(CultureInfo.InvariantCulture),
            t.AuthorizedOperation,
            t.AuthorizedBackendInvocation ? "1" : "0",
            t.IssuerPid.ToString(CultureInfo.InvariantCulture),
            t.IssuerStartTimeEpochMs.ToString(CultureInfo.InvariantCulture),
            t.LockId,
            t.LockOwnershipTokenSha256.ToLowerInvariant(),
            t.ServerTimeTrusted ? "1" : "0",
            t.ServerTimeTrustCheckedAtEpochMs.ToString(CultureInfo.InvariantCulture),
            t.IssuedAtEpochMs.ToString(CultureInfo.InvariantCulture),
            t.ExpiresAtEpochMs.ToString(CultureInfo.InvariantCulture),
            t.AllowBackwardAdjustment ? "1" : "0",
            confirmedStr,
            t.MaxBackwardDriftDeltaSeconds.ToString(CultureInfo.InvariantCulture),
            t.TokenSha256.ToLowerInvariant()
        ]);
    }

    private static string ComputeSha256Hex(string input)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(input);
        return Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    }

    private static string ComputeHmacSha256Hex(string key, string data)
    {
        byte[] keyBytes = Encoding.UTF8.GetBytes(key);
        byte[] dataBytes = Encoding.UTF8.GetBytes(data);
        using HMACSHA256 hmac = new(keyBytes);
        return Convert.ToHexString(hmac.ComputeHash(dataBytes)).ToLowerInvariant();
    }

    private static bool FixedTimeHexEquals(string a, string b)
    {
        string cleanA = (a ?? "").Trim().ToLowerInvariant();
        string cleanB = (b ?? "").Trim().ToLowerInvariant();
        if (cleanA.Length == 0 || cleanA.Length != cleanB.Length)
        {
            return false;
        }
        return CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(cleanA),
            Encoding.ASCII.GetBytes(cleanB)
        );
    }

    private static bool VerifyAndConsumeBackendSyncTimeTicket(
        string lockDir,
        string requestId,
        int machineNo,
        string ipAddress,
        int port,
        bool allowBackwardAdjustment,
        long? confirmedOffsetSeconds,
        long maxBackwardDriftDeltaSeconds,
        AcquiredCliLockHandle activeLockHandle,
        out string errorCode,
        out string errorReason)
    {
        errorCode = "DIRECT_CLI_SYNCTIME_FORBIDDEN";
        errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ไม่อนุญาตให้เรียกใช้โหมด SyncTime โดยตรงผ่าน Command Line เพื่อป้องกันการข้ามขั้นตอนตรวจสอบเวลา Server, การยืนยันปรับเวลาย้อนหลัง และระบบบันทึก Audit Log (อนุญาตเฉพาะการเรียกผ่านระบบ Backend ที่ได้รับอนุญาตเท่านั้น)";

        if (string.IsNullOrWhiteSpace(requestId) || activeLockHandle.OwnsNewLockFiles)
        {
            return false;
        }

        string? rawAuthToken = Environment.GetEnvironmentVariable("SAM_ATT_SYNCTIME_AUTH_TOKEN");
        string? rawHmacKey = Environment.GetEnvironmentVariable("SAM_ATT_SYNCTIME_HMAC_KEY");
        if (string.IsNullOrWhiteSpace(rawAuthToken) || string.IsNullOrWhiteSpace(rawHmacKey))
        {
            return false;
        }

        string safeReqId = new(requestId.Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
        if (string.IsNullOrWhiteSpace(safeReqId) || safeReqId != requestId)
        {
            return false;
        }

        string ticketPath = Path.Combine(lockDir, $"synctime-ticket-{machineNo}-{safeReqId}.json");
        string claimedPath = Path.Combine(lockDir, $"synctime-ticket-{machineNo}-{safeReqId}.claimed.{Environment.ProcessId}.{Guid.NewGuid():N}.json");

        // Atomic single-use claim: File.Move (overwrite: false) guarantees strictly one process can claim the ticket file
        try
        {
            File.Move(ticketPath, claimedPath, overwrite: false);
        }
        catch
        {
            errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ไม่พบตั๋วอนุญาตปรับเวลา หรือตั๋วถูกใช้งานไปแล้ว (Atomic Single-Use Claim Rejected)";
            return false;
        }

        try
        {
            string ticketJson;
            using (FileStream fs = new(
                claimedPath,
                FileMode.Open,
                FileAccess.Read,
                FileShare.None,
                4096,
                FileOptions.DeleteOnClose))
            using (StreamReader sr = new(fs, Encoding.UTF8))
            {
                ticketJson = sr.ReadToEnd();
            }

            SyncTimeAuthTicket? ticket = JsonSerializer.Deserialize<SyncTimeAuthTicket>(ticketJson);
            if (ticket == null)
            {
                return false;
            }

            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (nowMs > ticket.ExpiresAtEpochMs ||
                ticket.ExpiresAtEpochMs <= ticket.IssuedAtEpochMs ||
                (ticket.ExpiresAtEpochMs - ticket.IssuedAtEpochMs) > 120_000)
            {
                errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ตั๋วอนุญาตปรับเวลา (SyncTime Authorization Ticket) หมดอายุแล้ว กรุณาสั่งปรับเวลาผ่านระบบ Backend ใหม่อีกครั้ง";
                return false;
            }

            if (!ticket.AuthorizedBackendInvocation ||
                !string.Equals(ticket.AuthorizedOperation, "SyncTime", StringComparison.Ordinal) ||
                !ticket.ServerTimeTrusted ||
                ticket.MachineNo != machineNo ||
                !string.Equals(ticket.IpAddress, ipAddress, StringComparison.OrdinalIgnoreCase) ||
                ticket.Port != port ||
                !string.Equals(ticket.RequestId, requestId, StringComparison.Ordinal) ||
                !string.Equals(ticket.LockId, activeLockHandle.LockId, StringComparison.Ordinal) ||
                !FixedTimeHexEquals(ticket.LockOwnershipTokenSha256, activeLockHandle.LockOwnershipTokenSha256))
            {
                return false;
            }

            if (ticket.AllowBackwardAdjustment != allowBackwardAdjustment ||
                ticket.ConfirmedBackwardOffsetSeconds != confirmedOffsetSeconds ||
                ticket.MaxBackwardDriftDeltaSeconds != maxBackwardDriftDeltaSeconds)
            {
                errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ขอบเขตการยืนยันปรับเวลาย้อนหลังไม่ตรงกับตั๋วอนุญาตที่ออกโดย Backend";
                return false;
            }

            // HF242-R05: Verify parent process ownership and prevent self-issued or forged caller-controlled key tickets
            if (ticket.IssuerPid <= 0 ||
                ticket.IssuerPid == Environment.ProcessId ||
                ticket.IssuerPid != activeLockHandle.ParentOwnerPid ||
                ticket.IssuerStartTimeEpochMs != activeLockHandle.ParentOwnerStartTimeEpochMs ||
                !IsProcessAliveWithStartTime(ticket.IssuerPid, ticket.IssuerStartTimeEpochMs, ticket.IssuerLinuxStartTicks))
            {
                errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: โปรเซส Backend ที่ออกตั๋วอนุญาตไม่ตรงกับเจ้าของล็อก หรือไม่ได้ทำงานอยู่";
                return false;
            }

            string computedHmacKeySha256 = ComputeSha256Hex(rawHmacKey.Trim());
            if (string.IsNullOrWhiteSpace(activeLockHandle.TicketHmacKeySha256) ||
                !FixedTimeHexEquals(computedHmacKeySha256, activeLockHandle.TicketHmacKeySha256))
            {
                errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ตรวจพบความพยายามปลอมแปลงกุญแจ HMAC (Caller-Controlled Key Forgery Rejected) ที่ไม่ได้ผูกกับไฟล์ล็อกของโปรเซสหลัก";
                return false;
            }

            string computedTokenSha = ComputeSha256Hex(rawAuthToken.Trim());
            if (!FixedTimeHexEquals(computedTokenSha, ticket.TokenSha256))
            {
                return false;
            }

            string canonicalSigningInput = BuildCanonicalTicketSigningInput(ticket);
            string computedHmac = ComputeHmacSha256Hex(rawHmacKey.Trim(), canonicalSigningInput);
            if (!FixedTimeHexEquals(computedHmac, ticket.HmacSha256))
            {
                errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ลายเซ็นคริปโตกราฟิก (HMAC-SHA256) ของตั๋วอนุญาตไม่ถูกต้อง (Forged Ticket Rejected)";
                return false;
            }

            return true;
        }
        catch
        {
            try
            {
                if (File.Exists(claimedPath))
                {
                    File.Delete(claimedPath);
                }
            }
            catch
            {
                // ignore
            }
            return false;
        }
    }

    private static bool TryReadScannerDeviceTime(int handle, out DateTime deviceTime, out int sdkErrorCode)
    {
        deviceTime = DateTime.MinValue;
        sdkErrorCode = 0;

        DateTime rawDt = DateTime.MinValue;
        int rc = NativeFk623Sdk.FK_GetDeviceTime(handle, ref rawDt);
        if (rc == NativeFk623Sdk.FkRunOk && IsValidScannerDateTime(rawDt))
        {
            deviceTime = new DateTime(
                rawDt.Year,
                rawDt.Month,
                rawDt.Day,
                rawDt.Hour,
                rawDt.Minute,
                rawDt.Second,
                DateTimeKind.Unspecified
            );
            return true;
        }

        int y = 0, m = 0, d = 0, hr = 0, min = 0, sec = 0, dow = 0;
        int rc1 = NativeFk623Sdk.FK_GetDeviceTime_1(handle, ref y, ref m, ref d, ref hr, ref min, ref sec, ref dow);
        if (rc1 == NativeFk623Sdk.FkRunOk && y >= 2000 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31)
        {
            try
            {
                deviceTime = new DateTime(y, m, d, hr, min, sec, DateTimeKind.Unspecified);
                return true;
            }
            catch
            {
                // Fall through to error reporting
            }
        }

        try
        {
            sdkErrorCode = NativeFk623Sdk.FK_GetLastError(handle);
        }
        catch
        {
            sdkErrorCode = rc != 0 ? rc : -1;
        }
        if (sdkErrorCode == 0)
        {
            sdkErrorCode = rc != 0 ? rc : -1;
        }
        return false;
    }

    private static bool TrySetScannerDeviceTime(int handle, DateTime targetTime, out int sdkErrorCode)
    {
        sdkErrorCode = 0;
        DateTime cleanTarget = new(
            targetTime.Year,
            targetTime.Month,
            targetTime.Day,
            targetTime.Hour,
            targetTime.Minute,
            targetTime.Second,
            DateTimeKind.Unspecified
        );

        int rc = NativeFk623Sdk.FK_SetDeviceTime(handle, cleanTarget);
        if (rc == NativeFk623Sdk.FkRunOk)
        {
            return true;
        }

        int dow = ((int)cleanTarget.DayOfWeek) + 1;
        int rc1 = NativeFk623Sdk.FK_SetDeviceTime_1(
            handle,
            cleanTarget.Year,
            cleanTarget.Month,
            cleanTarget.Day,
            cleanTarget.Hour,
            cleanTarget.Minute,
            cleanTarget.Second,
            dow
        );
        if (rc1 == NativeFk623Sdk.FkRunOk)
        {
            return true;
        }

        try
        {
            sdkErrorCode = NativeFk623Sdk.FK_GetLastError(handle);
        }
        catch
        {
            sdkErrorCode = rc != 0 ? rc : -1;
        }
        if (sdkErrorCode == 0)
        {
            sdkErrorCode = rc != 0 ? rc : -1;
        }
        return false;
    }

    private static bool IsValidScannerDateTime(DateTime dt)
    {
        return dt.Year >= 2000 && dt.Year <= 2099 && dt.Month >= 1 && dt.Month <= 12 && dt.Day >= 1 && dt.Day <= 31;
    }

    private static DateTime GetCurrentBangkokTime()
    {
        DateTime utcNow = DateTime.UtcNow;
        try
        {
            TimeZoneInfo tz = TimeZoneInfo.FindSystemTimeZoneById("SE Asia Standard Time");
            return TimeZoneInfo.ConvertTimeFromUtc(utcNow, tz);
        }
        catch
        {
            try
            {
                TimeZoneInfo tzIana = TimeZoneInfo.FindSystemTimeZoneById("Asia/Bangkok");
                return TimeZoneInfo.ConvertTimeFromUtc(utcNow, tzIana);
            }
            catch
            {
                return utcNow.AddHours(7);
            }
        }
    }

    private static string FormatBangkokTime(DateTime dt)
    {
        return dt.ToString(DateTimeFormat, CultureInfo.InvariantCulture);
    }

    private static long ComputeOffsetSeconds(DateTime scannerTime, DateTime serverTime)
    {
        DateTime s1 = new(scannerTime.Year, scannerTime.Month, scannerTime.Day, scannerTime.Hour, scannerTime.Minute, scannerTime.Second, DateTimeKind.Unspecified);
        DateTime s2 = new(serverTime.Year, serverTime.Month, serverTime.Day, serverTime.Hour, serverTime.Minute, serverTime.Second, DateTimeKind.Unspecified);
        return (long)Math.Round((s1 - s2).TotalSeconds, MidpointRounding.AwayFromZero);
    }

    private static string FormatSignedSeconds(long seconds)
    {
        if (seconds > 0) return $"+{seconds} วินาที";
        if (seconds < 0) return $"{seconds} วินาที";
        return "0 วินาที";
    }

    private static bool IsValidStrictIpv4(string rawIp)
    {
        if (string.IsNullOrWhiteSpace(rawIp)) return false;
        string trimmed = rawIp.Trim();
        string[] parts = trimmed.Split('.');
        if (parts.Length != 4) return false;
        foreach (string part in parts)
        {
            if (part.Length == 0 || part.Length > 3) return false;
            if (part.Length > 1 && part[0] == '0') return false;
            if (!int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out int octet)) return false;
            if (octet < 0 || octet > 255) return false;
        }
        return IPAddress.TryParse(trimmed, out IPAddress? addr) && addr.AddressFamily == AddressFamily.InterNetwork;
    }

    private static int ResolveNetPasswordSafely(bool readFromStdin)
    {
        string? raw = null;
        if (readFromStdin && Console.IsInputRedirected)
        {
            raw = Console.In.ReadLine();
        }
        if (string.IsNullOrWhiteSpace(raw))
        {
            raw = Environment.GetEnvironmentVariable("SAM_ATT_SCANNER_NET_PASSWORD");
        }
        if (!string.IsNullOrWhiteSpace(raw) &&
            int.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed) &&
            parsed >= 0)
        {
            return parsed;
        }
        return NativeFk623Sdk.DefaultNetPassword;
    }

    private static string SanitizeMessage(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "Unknown error";
        string text = raw.Replace("\r", " ").Replace("\n", " ").Trim();
        string? envPwd = Environment.GetEnvironmentVariable("SAM_ATT_SCANNER_NET_PASSWORD");
        if (!string.IsNullOrWhiteSpace(envPwd))
        {
            text = text.Replace(envPwd.Trim(), "***REDACTED***", StringComparison.OrdinalIgnoreCase);
        }
        string? authTok = Environment.GetEnvironmentVariable("SAM_ATT_SYNCTIME_AUTH_TOKEN");
        if (!string.IsNullOrWhiteSpace(authTok))
        {
            text = text.Replace(authTok.Trim(), "***REDACTED***", StringComparison.OrdinalIgnoreCase);
        }
        string? hmacKey = Environment.GetEnvironmentVariable("SAM_ATT_SYNCTIME_HMAC_KEY");
        if (!string.IsNullOrWhiteSpace(hmacKey))
        {
            text = text.Replace(hmacKey.Trim(), "***REDACTED***", StringComparison.OrdinalIgnoreCase);
        }
        string? ownerTok = Environment.GetEnvironmentVariable("SAM_ATT_LOCK_OWNERSHIP_TOKEN");
        if (!string.IsNullOrWhiteSpace(ownerTok))
        {
            text = text.Replace(ownerTok.Trim(), "***REDACTED***", StringComparison.OrdinalIgnoreCase);
        }
        return text;
    }

    private static int FailInvalidArgs(
        Stopwatch sw,
        string mode,
        int machineNo,
        string ipAddress,
        int port,
        string errorCode,
        string message)
    {
        return WriteResult(new CliOutputPayload
        {
            Ok = false,
            Success = false,
            Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
            Status = "INVALID_ARGUMENTS",
            ErrorCode = errorCode,
            ErrorMessage = message,
            Message = message,
            ExitCode = ExitCodes.InvalidArguments,
            MachineNo = machineNo,
            Ip = ipAddress,
            IpAddress = ipAddress,
            Port = port,
            DurationMs = sw.ElapsedMilliseconds
        });
    }

    private static int WriteResult(CliOutputPayload payload)
    {
        string json = JsonSerializer.Serialize(payload, JsonOptions);
        Console.Out.WriteLine(json);
        Console.Out.Flush();
        return payload.ExitCode;
    }
}
