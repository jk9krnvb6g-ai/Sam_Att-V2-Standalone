using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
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
}

internal sealed class CliOutputPayload
{
    [JsonPropertyName("success")]
    public bool Success { get; set; }

    [JsonPropertyName("mode")]
    public string Mode { get; set; } = "";

    [JsonPropertyName("status")]
    public string Status { get; set; } = "";

    [JsonPropertyName("errorCode")]
    public string? ErrorCode { get; set; }

    [JsonPropertyName("message")]
    public string Message { get; set; } = "";

    [JsonPropertyName("exitCode")]
    public int ExitCode { get; set; }

    [JsonPropertyName("machineNo")]
    public int MachineNo { get; set; }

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

    [JsonPropertyName("isWithinTolerance")]
    public bool? IsWithinTolerance { get; set; }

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

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    public static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        var sw = System.Diagnostics.Stopwatch.StartNew();

        string mode = "";
        int machineNo = 0;
        string ipAddress = "";
        int port = 5005;
        int timeoutMs = NativeFk623Sdk.DefaultTimeoutMs;
        int toleranceSeconds = 5;
        bool readPasswordFromStdin = false;

        try
        {
            if (args == null || args.Length == 0)
            {
                return WriteResult(new CliOutputPayload
                {
                    Success = false,
                    Mode = "UNKNOWN",
                    Status = "INVALID_ARGUMENTS",
                    ErrorCode = "MISSING_ARGUMENTS",
                    Message = "กรุณาระบุโหมดการทำงาน (--mode GetTime หรือ --mode SyncTime) พร้อมพารามิเตอร์เครื่องสแกน",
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
                if (lower == "--password" ||
                    lower == "--net-password" ||
                    lower == "--pwd" ||
                    lower == "-p" ||
                    lower.StartsWith("--password=") ||
                    lower.StartsWith("--net-password=") ||
                    lower.StartsWith("--pwd=") ||
                    lower.StartsWith("password="))
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Success = false,
                        Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                        Status = "SECURITY_VIOLATION",
                        ErrorCode = "CLI_PASSWORD_ARGUMENT_FORBIDDEN",
                        Message = "ห้ามส่งรหัสผ่านเครื่องสแกนผ่าน Command Line Arguments เด็ดขาด",
                        ExitCode = ExitCodes.InvalidArguments,
                        MachineNo = machineNo,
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
                    Success = false,
                    Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                    Status = "UNSUPPORTED_COMMAND",
                    ErrorCode = "UNSUPPORTED_COMMAND",
                    Message = "ScannerTimeCli.exe รองรับเฉพาะคำสั่ง GetTime และ SyncTime เท่านั้น",
                    ExitCode = ExitCodes.InvalidArguments,
                    MachineNo = machineNo,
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

            if (IntPtr.Size != 4)
            {
                return WriteResult(new CliOutputPayload
                {
                    Success = false,
                    Mode = mode,
                    Status = "ARCHITECTURE_MISMATCH",
                    ErrorCode = "ARCHITECTURE_MISMATCH_X86_REQUIRED",
                    Message = "ScannerTimeCli.exe ต้องรันภายใต้ .NET 10 x86 (32-bit) เท่านั้นเพื่อให้เข้ากันได้กับ FK623Attend.dll",
                    ExitCode = ExitCodes.ArchitectureOrSdkError,
                    MachineNo = machineNo,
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
                    return WriteResult(new CliOutputPayload
                    {
                        Success = false,
                        Mode = mode,
                        Status = "UNREACHABLE",
                        ErrorCode = "CONNECT_FAILED",
                        Message = $"ไม่สามารถเชื่อมต่อเครื่องสแกน #{machineNo} ({ipAddress}:{port}) ได้ (FK_ConnectNet={handle})",
                        ExitCode = ExitCodes.ConnectFailed,
                        MachineNo = machineNo,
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
                        return WriteResult(new CliOutputPayload
                        {
                            Success = false,
                            Mode = mode,
                            Status = "READ_TIME_FAILED",
                            ErrorCode = "READ_TIME_FAILED",
                            Message = $"เชื่อมต่อเครื่องสแกน #{machineNo} สำเร็จ แต่ไม่สามารถอ่านเวลาเครื่องสแกนได้ (SDK Error={readErr})",
                            ExitCode = ExitCodes.ReadTimeFailed,
                            MachineNo = machineNo,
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
                    string direction = offsetSec == 0 ? "EXACT" : offsetSec > 0 ? "FAST" : "SLOW";
                    string status = withinTol ? "IN_SYNC" : "DRIFT_DETECTED";

                    return WriteResult(new CliOutputPayload
                    {
                        Success = true,
                        Mode = mode,
                        Status = status,
                        ErrorCode = null,
                        Message = withinTol
                            ? $"เวลาเครื่องสแกน #{machineNo} อยู่ในเกณฑ์ปกติ (คลาดเคลื่อน {FormatSignedSeconds(offsetSec)})"
                            : $"เวลาเครื่องสแกน #{machineNo} คลาดเคลื่อนจาก Server ({FormatSignedSeconds(offsetSec)})",
                        ExitCode = ExitCodes.Success,
                        MachineNo = machineNo,
                        IpAddress = ipAddress,
                        Port = port,
                        ToleranceSeconds = toleranceSeconds,
                        ServerTime = FormatBangkokTime(serverNow),
                        ScannerTime = FormatBangkokTime(scannerNow),
                        OffsetSeconds = offsetSec,
                        DriftDirection = direction,
                        IsWithinTolerance = withinTol,
                        DisconnectedSafely = true,
                        DurationMs = sw.ElapsedMilliseconds
                    });
                }

                // SyncTime Mode: Read Before -> Fresh Server Time -> Set Time -> Read-back After -> Verify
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
                    return WriteResult(new CliOutputPayload
                    {
                        Success = false,
                        Mode = mode,
                        Status = "READ_TIME_FAILED",
                        ErrorCode = "READ_TIME_FAILED",
                        Message = $"ไม่สามารถอ่านเวลาเครื่องสแกน #{machineNo} ก่อนทำการปรับเวลาได้ (SDK Error={beforeErr})",
                        ExitCode = ExitCodes.ReadTimeFailed,
                        MachineNo = machineNo,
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

                // Obtain fresh Bangkok server time immediately prior to setting device clock
                DateTime targetServerTime = GetCurrentBangkokTime();
                if (!TrySetScannerDeviceTime(handle, targetServerTime, out int setErr))
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Success = false,
                        Mode = mode,
                        Status = "SET_TIME_FAILED",
                        ErrorCode = "SET_TIME_FAILED",
                        Message = $"คำสั่งตั้งเวลาเครื่องสแกน #{machineNo} ไม่สำเร็จ (SDK Error={setErr})",
                        ExitCode = ExitCodes.SetTimeFailed,
                        MachineNo = machineNo,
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
                        DisconnectedSafely = true,
                        DurationMs = sw.ElapsedMilliseconds
                    });
                }

                // Mandatory Read-back Verification after SetDeviceTime
                if (!TryReadScannerDeviceTime(handle, out DateTime scannerAfter, out int afterErr))
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Success = false,
                        Mode = mode,
                        Status = "VERIFICATION_FAILED",
                        ErrorCode = "VERIFICATION_READBACK_FAILED",
                        Message = $"ส่งคำสั่งปรับเวลาเครื่องสแกน #{machineNo} แล้ว แต่ไม่สามารถอ่านเวลายืนยันหลังการปรับได้ (SDK Error={afterErr})",
                        ExitCode = ExitCodes.VerificationFailed,
                        MachineNo = machineNo,
                        IpAddress = ipAddress,
                        Port = port,
                        ToleranceSeconds = toleranceSeconds,
                        ServerTimeBefore = FormatBangkokTime(serverBefore),
                        ScannerTimeBefore = FormatBangkokTime(scannerBefore),
                        OffsetBeforeSeconds = offsetBeforeSec,
                        ServerTimeApplied = FormatBangkokTime(targetServerTime),
                        SdkLastError = afterErr,
                        DisconnectedSafely = true,
                        DurationMs = sw.ElapsedMilliseconds
                    });
                }

                DateTime serverAfter = GetCurrentBangkokTime();
                long offsetAfterSec = ComputeOffsetSeconds(scannerAfter, serverAfter);
                bool verifiedWithinTolerance = Math.Abs(offsetAfterSec) <= toleranceSeconds;
                string directionAfter = offsetAfterSec == 0 ? "EXACT" : offsetAfterSec > 0 ? "FAST" : "SLOW";

                if (!verifiedWithinTolerance)
                {
                    return WriteResult(new CliOutputPayload
                    {
                        Success = false,
                        Mode = mode,
                        Status = "VERIFICATION_FAILED",
                        ErrorCode = "VERIFICATION_DRIFT_EXCEEDED",
                        Message = $"อ่านเวลายืนยันหลังปรับเวลาเครื่อง #{machineNo} แล้วพบว่าเวลายังคลาดเคลื่อนเกินเกณฑ์ ({FormatSignedSeconds(offsetAfterSec)}, เกณฑ์ ±{toleranceSeconds} วินาที)",
                        ExitCode = ExitCodes.VerificationFailed,
                        MachineNo = machineNo,
                        IpAddress = ipAddress,
                        Port = port,
                        ToleranceSeconds = toleranceSeconds,
                        ServerTime = FormatBangkokTime(serverAfter),
                        ScannerTime = FormatBangkokTime(scannerAfter),
                        OffsetSeconds = offsetAfterSec,
                        DriftDirection = directionAfter,
                        IsWithinTolerance = false,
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
                    Success = true,
                    Mode = mode,
                    Status = "SYNCED_AND_VERIFIED",
                    ErrorCode = null,
                    Message = $"ปรับเวลาเครื่องสแกน #{machineNo} และอ่านเวลายืนยันสำเร็จ (ก่อนปรับ {FormatSignedSeconds(offsetBeforeSec)} -> หลังปรับ {FormatSignedSeconds(offsetAfterSec)})",
                    ExitCode = ExitCodes.Success,
                    MachineNo = machineNo,
                    IpAddress = ipAddress,
                    Port = port,
                    ToleranceSeconds = toleranceSeconds,
                    ServerTime = FormatBangkokTime(serverAfter),
                    ScannerTime = FormatBangkokTime(scannerAfter),
                    OffsetSeconds = offsetAfterSec,
                    DriftDirection = directionAfter,
                    IsWithinTolerance = true,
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
            return WriteResult(new CliOutputPayload
            {
                Success = false,
                Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                Status = "SDK_LOAD_ERROR",
                ErrorCode = "SDK_DLL_NOT_FOUND",
                Message = $"ไม่พบไฟล์ไลบรารี FK623Attend.dll สำหรับเชื่อมต่อเครื่องสแกน ({SanitizeMessage(dllEx.Message)})",
                ExitCode = ExitCodes.ArchitectureOrSdkError,
                MachineNo = machineNo,
                IpAddress = ipAddress,
                Port = port,
                ToleranceSeconds = toleranceSeconds,
                DurationMs = sw.ElapsedMilliseconds
            });
        }
        catch (BadImageFormatException imgEx)
        {
            return WriteResult(new CliOutputPayload
            {
                Success = false,
                Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                Status = "ARCHITECTURE_MISMATCH",
                ErrorCode = "BAD_IMAGE_FORMAT_X86_REQUIRED",
                Message = $"รูปแบบสถาปัตยกรรม DLL ไม่ตรงกับโปรเซส 32-bit x86 ({SanitizeMessage(imgEx.Message)})",
                ExitCode = ExitCodes.ArchitectureOrSdkError,
                MachineNo = machineNo,
                IpAddress = ipAddress,
                Port = port,
                ToleranceSeconds = toleranceSeconds,
                DurationMs = sw.ElapsedMilliseconds
            });
        }
        catch (Exception ex)
        {
            return WriteResult(new CliOutputPayload
            {
                Success = false,
                Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
                Status = "UNEXPECTED_ERROR",
                ErrorCode = "UNEXPECTED_CLI_ERROR",
                Message = $"เกิดข้อผิดพลาดในการทำงานของ ScannerTimeCli: {SanitizeMessage(ex.Message)}",
                ExitCode = ExitCodes.UnexpectedError,
                MachineNo = machineNo,
                IpAddress = ipAddress,
                Port = port,
                ToleranceSeconds = toleranceSeconds,
                DurationMs = sw.ElapsedMilliseconds
            });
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
        return text;
    }

    private static int FailInvalidArgs(
        System.Diagnostics.Stopwatch sw,
        string mode,
        int machineNo,
        string ipAddress,
        int port,
        string errorCode,
        string message)
    {
        return WriteResult(new CliOutputPayload
        {
            Success = false,
            Mode = string.IsNullOrEmpty(mode) ? "UNKNOWN" : mode,
            Status = "INVALID_ARGUMENTS",
            ErrorCode = errorCode,
            Message = message,
            ExitCode = ExitCodes.InvalidArguments,
            MachineNo = machineNo,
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
