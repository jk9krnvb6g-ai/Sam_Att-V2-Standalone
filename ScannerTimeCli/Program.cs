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

    [JsonPropertyName("serverTimeTrusted")]
    public bool ServerTimeTrusted { get; set; }

    [JsonPropertyName("tokenSha256")]
    public string TokenSha256 { get; set; } = "";

    [JsonPropertyName("expiresAtEpochMs")]
    public long ExpiresAtEpochMs { get; set; }
}

internal sealed class CrossProcessDeviceLockPayload
{
    [JsonPropertyName("key")]
    public string Key { get; set; } = "";

    [JsonPropertyName("operation")]
    public string Operation { get; set; } = "";

    [JsonPropertyName("actorUsername")]
    public string ActorUsername { get; set; } = "";

    [JsonPropertyName("pid")]
    public int Pid { get; set; }

    [JsonPropertyName("requestId")]
    public string RequestId { get; set; } = "";

    [JsonPropertyName("startedAtMs")]
    public long StartedAtMs { get; set; }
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
    public string Version { get; set; } = "2.1.17-hf24.1";

    [JsonPropertyName("runtimeFramework")]
    public string? RuntimeFramework { get; set; }

    [JsonPropertyName("targetArchitecture")]
    public string TargetArchitecture { get; set; } = "x86";

    [JsonPropertyName("sdkDependenciesVerified")]
    public bool? SdkDependenciesVerified { get; set; }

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
    private const string CliVersion = "2.1.17-hf24.1";

    private static readonly string[] RequiredSdkPeFiles =
    [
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

            string resolvedLockDir = ResolveScannerLockDirectory(lockDir);

            // Module 06: Direct CLI Security — Check shared cross-process device locks (protects ScannerSyncCli from direct GetTime/SyncTime interference)
            if (IsDeviceLockedByAnotherProcess(resolvedLockDir, machineNo, requestId, out string busyReason))
            {
                return WriteResult(new CliOutputPayload
                {
                    Ok = false,
                    Success = false,
                    Mode = mode,
                    Status = "DEVICE_BUSY",
                    ErrorCode = "SCANNER_DEVICE_BUSY",
                    ErrorMessage = busyReason,
                    Message = busyReason,
                    ExitCode = ExitCodes.DeviceBusy,
                    MachineNo = machineNo,
                    Ip = ipAddress,
                    IpAddress = ipAddress,
                    Port = port,
                    ToleranceSeconds = toleranceSeconds,
                    ServerTime = FormatBangkokTime(GetCurrentBangkokTime()),
                    DurationMs = sw.ElapsedMilliseconds
                });
            }

            // Module 06: Direct CLI Security — SyncTime is strictly forbidden unless authorized by Backend ticket
            if (mode == "SyncTime")
            {
                if (!VerifyAndConsumeBackendSyncTimeTicket(resolvedLockDir, requestId, machineNo, ipAddress, port, out string authError))
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Ok = false,
                        Success = false,
                        Mode = mode,
                        Status = "SECURITY_VIOLATION",
                        ErrorCode = "DIRECT_CLI_SYNCTIME_FORBIDDEN",
                        ErrorMessage = authError,
                        Message = authError,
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

            if (IntPtr.Size != 4)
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

                // Module 04: Internal Backward Time Adjustment Safety Guard before SetDeviceTime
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

                // Obtain fresh Bangkok server time immediately prior to setting device clock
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

                // Mandatory Read-back Verification after SetDeviceTime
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

        bool sdkVerified = missingOrInvalid.Count == 0;
        bool ok = sdkVerified;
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
            SdkDependenciesVerified = sdkVerified,
            ErrorCode = ok ? null : "RUNTIME_DEPENDENCY_MISSING_OR_INVALID",
            ErrorMessage = ok ? null : $"ตรวจพบไฟล์ Runtime หรือ Native SDK ไม่ครบหรือไม่ใช่ 32-bit x86: {string.Join(", ", missingOrInvalid)}",
            Message = ok
                ? $"ScannerTimeCli {CliVersion} ({runtimeDesc}, target=win-x86, flag={flag}) พร้อมใช้งาน และตรวจสอบ Native SDK ครบถ้วน"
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

    private static string ResolveScannerLockDirectory(string explicitLockDir)
    {
        if (!string.IsNullOrWhiteSpace(explicitLockDir))
        {
            return Path.GetFullPath(explicitLockDir.Trim());
        }
        string? envLockDir = Environment.GetEnvironmentVariable("SAM_ATT_SCANNER_LOCK_DIR");
        if (!string.IsNullOrWhiteSpace(envLockDir))
        {
            return Path.GetFullPath(envLockDir.Trim());
        }
        return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".locks");
    }

    private static bool IsDeviceLockedByAnotherProcess(
        string lockDir,
        int machineNo,
        string requestId,
        out string busyReason)
    {
        busyReason = "";
        try
        {
            if (!Directory.Exists(lockDir))
            {
                return false;
            }

            string[] candidateLockFiles =
            [
                Path.Combine(lockDir, "scanner-device-ALL.lock"),
                Path.Combine(lockDir, $"scanner-device-{machineNo}.lock")
            ];

            foreach (string lockFile in candidateLockFiles)
            {
                if (!File.Exists(lockFile))
                {
                    continue;
                }

                string rawJson = File.ReadAllText(lockFile, Encoding.UTF8);
                CrossProcessDeviceLockPayload? lockPayload = JsonSerializer.Deserialize<CrossProcessDeviceLockPayload>(rawJson);
                if (lockPayload == null)
                {
                    busyReason = $"SCANNER_DEVICE_BUSY: พบไฟล์ล็อกเครื่องสแกนที่กำลังทำงานอยู่ ({Path.GetFileName(lockFile)})";
                    return true;
                }

                if (!string.IsNullOrWhiteSpace(requestId) &&
                    string.Equals(lockPayload.RequestId, requestId, StringComparison.Ordinal))
                {
                    continue;
                }

                if (IsProcessAlive(lockPayload.Pid))
                {
                    busyReason = $"SCANNER_DEVICE_BUSY: เครื่องสแกน #{machineNo} กำลังถูกใช้งานโดยโปรเซส {lockPayload.Operation} (PID={lockPayload.Pid}, ผู้ใช้={lockPayload.ActorUsername}) กรุณารอให้เสร็จสิ้นก่อน";
                    return true;
                }
            }
        }
        catch
        {
            // If lock file is actively contended by writer, fail closed
            busyReason = $"SCANNER_DEVICE_BUSY: เครื่องสแกน #{machineNo} กำลังดำเนินการอยู่ กรุณารอให้เสร็จสิ้นก่อน";
            return true;
        }

        return false;
    }

    private static bool IsProcessAlive(int pid)
    {
        if (pid <= 0) return false;
        try
        {
            using Process proc = Process.GetProcessById(pid);
            return !proc.HasExited;
        }
        catch
        {
            return false;
        }
    }

    private static bool VerifyAndConsumeBackendSyncTimeTicket(
        string lockDir,
        string requestId,
        int machineNo,
        string ipAddress,
        int port,
        out string errorReason)
    {
        errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ไม่อนุญาตให้เรียกใช้โหมด SyncTime โดยตรงผ่าน Command Line เพื่อป้องกันการข้ามขั้นตอนตรวจสอบเวลา Server, การยืนยันปรับเวลาย้อนหลัง และระบบบันทึก Audit Log (อนุญาตเฉพาะการเรียกผ่านระบบ Backend ที่ได้รับอนุญาตเท่านั้น)";

        if (string.IsNullOrWhiteSpace(requestId))
        {
            return false;
        }

        string? rawAuthToken = Environment.GetEnvironmentVariable("SAM_ATT_SYNCTIME_AUTH_TOKEN");
        if (string.IsNullOrWhiteSpace(rawAuthToken))
        {
            return false;
        }

        string safeReqId = new(requestId.Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').ToArray());
        if (string.IsNullOrWhiteSpace(safeReqId) || safeReqId != requestId)
        {
            return false;
        }

        string ticketPath = Path.Combine(lockDir, $"synctime-ticket-{machineNo}-{safeReqId}.json");
        if (!File.Exists(ticketPath))
        {
            return false;
        }

        try
        {
            string ticketJson = File.ReadAllText(ticketPath, Encoding.UTF8);
            File.Delete(ticketPath);

            SyncTimeAuthTicket? ticket = JsonSerializer.Deserialize<SyncTimeAuthTicket>(ticketJson);
            if (ticket == null)
            {
                return false;
            }

            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (nowMs > ticket.ExpiresAtEpochMs)
            {
                errorReason = "DIRECT_CLI_SYNCTIME_FORBIDDEN: ตั๋วอนุญาตปรับเวลา (SyncTime Authorization Ticket) หมดอายุแล้ว กรุณาสั่งปรับเวลาผ่านระบบ Backend ใหม่อีกครั้ง";
                return false;
            }

            if (!ticket.ServerTimeTrusted ||
                ticket.MachineNo != machineNo ||
                !string.Equals(ticket.IpAddress, ipAddress, StringComparison.OrdinalIgnoreCase) ||
                ticket.Port != port ||
                !string.Equals(ticket.RequestId, requestId, StringComparison.Ordinal))
            {
                return false;
            }

            byte[] tokenBytes = Encoding.UTF8.GetBytes(rawAuthToken.Trim());
            string computedHash = Convert.ToHexString(SHA256.HashData(tokenBytes)).ToLowerInvariant();
            return CryptographicOperations.FixedTimeEquals(
                Encoding.ASCII.GetBytes(computedHash),
                Encoding.ASCII.GetBytes((ticket.TokenSha256 ?? "").Trim().ToLowerInvariant())
            );
        }
        catch
        {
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
