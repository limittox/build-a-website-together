param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("Run", "Terminate")]
  [string]$Mode,

  [string]$Payload,
  [Parameter(Mandatory = $true)]
  [string]$JobName,
  [Parameter(Mandatory = $true)]
  [string]$ReadyEventName,
  [int]$TimeoutMilliseconds = 10000
)

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class SmokeWindowsJob
{
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint JOB_OBJECT_QUERY = 0x0004;
    private const uint JOB_OBJECT_TERMINATE = 0x0008;
    private const uint SYNCHRONIZE = 0x00100000;
    private const uint EVENT_MODIFY_STATE = 0x0002;
    private const uint WAIT_OBJECT_0 = 0x00000000;
    private const uint WAIT_TIMEOUT = 0x00000102;
    private const uint INFINITE = 0xffffffff;
    private const int JobObjectBasicAccountingInformation = 1;
    private const int JobObjectExtendedLimitInformation = 9;

    [StructLayout(LayoutKind.Sequential)]
    private struct STARTUPINFO
    {
        public int cb;
        public IntPtr lpReserved;
        public IntPtr lpDesktop;
        public IntPtr lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public uint dwFlags;
        public ushort wShowWindow;
        public ushort cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr jobAttributes, string name);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenJobObject(uint desiredAccess, bool inheritHandle, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr job,
        int informationClass,
        IntPtr information,
        uint informationLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(
        IntPtr job,
        int informationClass,
        out JOBOBJECT_BASIC_ACCOUNTING_INFORMATION information,
        uint informationLength,
        IntPtr returnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(
        string applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref STARTUPINFO startupInfo,
        out PROCESS_INFORMATION processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int standardHandle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateEvent(
        IntPtr eventAttributes,
        bool manualReset,
        bool initialState,
        string name);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenEvent(uint desiredAccess, bool inheritHandle, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetEvent(IntPtr eventHandle);

    private static void ThrowLastError(string operation)
    {
        throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }

    private static void ConfigureKillOnClose(IntPtr job)
    {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION information =
            new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(information, buffer, false);
            if (!SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                buffer,
                (uint)size))
            {
                ThrowLastError("SetInformationJobObject failed");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static uint ActiveProcessCount(IntPtr job)
    {
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION information;
        uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        if (!QueryInformationJobObject(
            job,
            JobObjectBasicAccountingInformation,
            out information,
            size,
            IntPtr.Zero))
        {
            ThrowLastError("QueryInformationJobObject failed");
        }
        return information.ActiveProcesses;
    }

    private static void WaitForEmptyJob(IntPtr job, int timeoutMilliseconds)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMilliseconds);
        while (ActiveProcessCount(job) != 0)
        {
            if (DateTime.UtcNow >= deadline)
            {
                throw new TimeoutException("Timed out waiting for every Windows job process to exit.");
            }
            Thread.Sleep(25);
        }
    }

    private static string QuoteArgument(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0)
        {
            return value;
        }

        StringBuilder quoted = new StringBuilder();
        quoted.Append('"');
        int backslashes = 0;
        foreach (char character in value)
        {
            if (character == '\\')
            {
                backslashes++;
                continue;
            }
            if (character == '"')
            {
                quoted.Append('\\', backslashes * 2 + 1);
                quoted.Append('"');
                backslashes = 0;
                continue;
            }
            quoted.Append('\\', backslashes);
            backslashes = 0;
            quoted.Append(character);
        }
        quoted.Append('\\', backslashes * 2);
        quoted.Append('"');
        return quoted.ToString();
    }

    private static StringBuilder BuildCommandLine(string application, string[] arguments)
    {
        StringBuilder commandLine = new StringBuilder(QuoteArgument(application));
        foreach (string argument in arguments)
        {
            commandLine.Append(' ');
            commandLine.Append(QuoteArgument(argument));
        }
        return commandLine;
    }

    public static int Run(
        string application,
        string[] arguments,
        string currentDirectory,
        string jobName,
        string readyEventName,
        int timeoutMilliseconds)
    {
        IntPtr job = IntPtr.Zero;
        IntPtr readyEvent = IntPtr.Zero;
        PROCESS_INFORMATION process = new PROCESS_INFORMATION();
        bool processCreated = false;
        try
        {
            job = CreateJobObject(IntPtr.Zero, jobName);
            if (job == IntPtr.Zero) ThrowLastError("CreateJobObject failed");
            ConfigureKillOnClose(job);

            readyEvent = CreateEvent(IntPtr.Zero, true, false, readyEventName);
            if (readyEvent == IntPtr.Zero) ThrowLastError("CreateEvent failed");

            STARTUPINFO startup = new STARTUPINFO();
            startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            startup.dwFlags = STARTF_USESTDHANDLES;
            startup.hStdInput = GetStdHandle(-10);
            startup.hStdOutput = GetStdHandle(-11);
            startup.hStdError = GetStdHandle(-12);

            if (!CreateProcess(
                application,
                BuildCommandLine(application, arguments),
                IntPtr.Zero,
                IntPtr.Zero,
                true,
                CREATE_SUSPENDED,
                IntPtr.Zero,
                currentDirectory,
                ref startup,
                out process))
            {
                ThrowLastError("CreateProcess failed");
            }
            processCreated = true;

            if (!AssignProcessToJobObject(job, process.hProcess))
            {
                ThrowLastError("AssignProcessToJobObject failed");
            }
            if (!SetEvent(readyEvent)) ThrowLastError("SetEvent failed");
            if (ResumeThread(process.hThread) == UInt32.MaxValue)
            {
                ThrowLastError("ResumeThread failed");
            }

            uint waitResult = WaitForSingleObject(process.hProcess, INFINITE);
            if (waitResult != WAIT_OBJECT_0) ThrowLastError("Waiting for target process failed");
            uint targetExitCode;
            if (!GetExitCodeProcess(process.hProcess, out targetExitCode))
            {
                ThrowLastError("GetExitCodeProcess failed");
            }

            if (!TerminateJobObject(job, targetExitCode))
            {
                ThrowLastError("TerminateJobObject failed after target exit");
            }
            WaitForEmptyJob(job, timeoutMilliseconds);
            return unchecked((int)targetExitCode);
        }
        catch
        {
            if (processCreated && process.hProcess != IntPtr.Zero)
            {
                TerminateProcess(process.hProcess, 125);
            }
            if (job != IntPtr.Zero)
            {
                TerminateJobObject(job, 125);
                try { WaitForEmptyJob(job, timeoutMilliseconds); } catch { }
            }
            throw;
        }
        finally
        {
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            if (readyEvent != IntPtr.Zero) CloseHandle(readyEvent);
            if (job != IntPtr.Zero) CloseHandle(job);
        }
    }

    public static int Terminate(
        string jobName,
        string readyEventName,
        int timeoutMilliseconds)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMilliseconds);
        IntPtr readyEvent = IntPtr.Zero;
        while (readyEvent == IntPtr.Zero && DateTime.UtcNow < deadline)
        {
            readyEvent = OpenEvent(SYNCHRONIZE | EVENT_MODIFY_STATE, false, readyEventName);
            if (readyEvent == IntPtr.Zero) Thread.Sleep(25);
        }
        if (readyEvent == IntPtr.Zero) return 3;

        try
        {
            int remaining = Math.Max(1, (int)(deadline - DateTime.UtcNow).TotalMilliseconds);
            uint ready = WaitForSingleObject(readyEvent, (uint)remaining);
            if (ready == WAIT_TIMEOUT) return 3;
            if (ready != WAIT_OBJECT_0) ThrowLastError("Waiting for job readiness failed");

            IntPtr job = OpenJobObject(JOB_OBJECT_QUERY | JOB_OBJECT_TERMINATE, false, jobName);
            if (job == IntPtr.Zero) return 3;
            try
            {
                if (!TerminateJobObject(job, 1)) ThrowLastError("TerminateJobObject failed");
                remaining = Math.Max(1, (int)(deadline - DateTime.UtcNow).TotalMilliseconds);
                WaitForEmptyJob(job, remaining);
                return 0;
            }
            finally
            {
                CloseHandle(job);
            }
        }
        finally
        {
            CloseHandle(readyEvent);
        }
    }
}
'@

try {
  if ($Mode -eq "Run") {
    if ([string]::IsNullOrWhiteSpace($Payload)) {
      throw "Run mode requires a payload."
    }
    $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload))
    $target = $json | ConvertFrom-Json
    $arguments = @($target.arguments | ForEach-Object { [string]$_ })
    $exitCode = [SmokeWindowsJob]::Run(
      [string]$target.command,
      [string[]]$arguments,
      (Get-Location).Path,
      $JobName,
      $ReadyEventName,
      $TimeoutMilliseconds
    )
    exit $exitCode
  }

  exit [SmokeWindowsJob]::Terminate($JobName, $ReadyEventName, $TimeoutMilliseconds)
} catch {
  [Console]::Error.WriteLine("Windows job runner failed: " + $_.Exception.Message)
  exit 125
}
