using System.Runtime.InteropServices;

namespace AgentSpace.Connector;

/// <summary>The few POSIX calls .NET doesn't wrap.</summary>
internal static partial class Native
{
    [LibraryImport("libc", EntryPoint = "getuid")]
    private static partial uint GetUid();

    [LibraryImport("libc", EntryPoint = "getgid")]
    private static partial uint GetGid();

    [LibraryImport("libc", EntryPoint = "getloadavg")]
    private static partial int GetLoadAvg([Out] double[] loadavg, int nelem);

    [StructLayout(LayoutKind.Sequential)]
    private struct CGRect { public double X, Y, Width, Height; }

    private const string CoreGraphics = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics";

    [LibraryImport(CoreGraphics)]
    private static partial uint CGMainDisplayID();

    [LibraryImport(CoreGraphics)]
    private static partial CGRect CGDisplayBounds(uint display);

    /// <summary>The main display's size in points (what mouse events use) on macOS; null elsewhere or on failure. Needs no permission.</summary>
    public static (int Width, int Height)? MainDisplayPoints()
    {
        if (!OperatingSystem.IsMacOS()) return null;
        try
        {
            var bounds = CGDisplayBounds(CGMainDisplayID());
            return bounds.Width > 0 && bounds.Height > 0 ? ((int)bounds.Width, (int)bounds.Height) : null;
        }
        catch
        {
            return null;
        }
    }

    [LibraryImport(CoreGraphics)]
    [return: MarshalAs(UnmanagedType.U1)]
    private static partial bool CGPreflightScreenCaptureAccess();

    [LibraryImport("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")]
    [return: MarshalAs(UnmanagedType.U1)]
    private static partial bool AXIsProcessTrusted();

    /// <summary>
    /// macOS privacy permissions as this process sees them (no prompt), or null elsewhere. macOS checks the
    /// "responsible" process: for computer-server started by the msc service that is msc itself, so these
    /// answer for it too.
    /// </summary>
    public static (bool ScreenRecording, bool Accessibility)? MacPermissions()
    {
        if (!OperatingSystem.IsMacOS()) return null;
        try
        {
            return (CGPreflightScreenCaptureAccess(), AXIsProcessTrusted());
        }
        catch
        {
            return null;
        }
    }

    public static uint Uid => OperatingSystem.IsWindows() ? 0 : GetUid();
    public static uint Gid => OperatingSystem.IsWindows() ? 0 : GetGid();

    /// <summary>1, 5 and 15 minute load averages; null on Windows.</summary>
    public static double[]? LoadAverage()
    {
        if (OperatingSystem.IsWindows()) return null;
        try
        {
            var values = new double[3];
            return GetLoadAvg(values, 3) == 3 ? values.Select(v => Math.Round(v, 2)).ToArray() : null;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>chmod with an octal-style mode (e.g. 0b110_000_000 = 0600); no-op on Windows.</summary>
    public static void Chmod(string path, int mode)
    {
        if (OperatingSystem.IsWindows()) return;
        try
        {
            File.SetUnixFileMode(path, (UnixFileMode)mode);
        }
        catch
        {
            // Not ours (e.g. created by the container's uid): leave it.
        }
    }

    public static int? UnixMode(string path)
    {
        if (OperatingSystem.IsWindows()) return null;
        try
        {
            return (int)File.GetUnixFileMode(path);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>Free memory in MB where the OS makes it cheap to read (Linux); null elsewhere.</summary>
    public static long? FreeMemoryMb()
    {
        if (!OperatingSystem.IsLinux()) return null;
        try
        {
            var line = File.ReadLines("/proc/meminfo").FirstOrDefault(l => l.StartsWith("MemAvailable:"));
            var kb = long.Parse(line!.Split(' ', StringSplitOptions.RemoveEmptyEntries)[1]);
            return kb / 1024;
        }
        catch
        {
            return null;
        }
    }

    public static long TotalMemoryMb => GC.GetGCMemoryInfo().TotalAvailableMemoryBytes / 1048576;
}
