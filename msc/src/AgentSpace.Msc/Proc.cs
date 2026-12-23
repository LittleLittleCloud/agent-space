using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using Microsoft.Win32;

namespace AgentSpace.Msc;

public sealed record ProcResult(int Code, string Stdout, string Stderr)
{
    public bool Ok => Code == 0;
}

/// <summary>Runs programs with an argument list (never through a shell).</summary>
public static class Proc
{
    public static async Task<ProcResult> Run(string file, IEnumerable<string> args, TimeSpan? timeout = null, Action<string>? onLine = null, CancellationToken ct = default, string? stdin = null)
    {
        var info = new ProcessStartInfo(file)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var arg in args) info.ArgumentList.Add(arg);

        using var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        var exited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        process.Exited += (_, _) => exited.TrySetResult();
        var stdout = new StringBuilder();
        var stderr = new StringBuilder();
        process.OutputDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            lock (stdout) stdout.AppendLine(e.Data);
            onLine?.Invoke(e.Data);
        };
        process.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            lock (stderr) stderr.AppendLine(e.Data);
            onLine?.Invoke(e.Data);
        };
        try
        {
            process.Start();
        }
        catch (Exception error)
        {
            return new ProcResult(-1, "", error.Message);
        }
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        if (stdin is not null)
        {
            try { await process.StandardInput.WriteAsync(stdin); } catch (IOException) { /* exited early */ }
        }
        process.StandardInput.Close();

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeout ?? TimeSpan.FromMinutes(2));
        try
        {
            // The program itself, not its pipes: see below.
            await exited.Task.WaitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            try { process.Kill(entireProcessTree: true); } catch { /* already gone */ }
            return new ProcResult(-1, Text(stdout), Text(stderr) + "\n(timed out)");
        }
        // Read what's left of its output. The pipes close only when every process holding them has, and a program
        // may leave one running: docker build leaves docker-credential-desktop, which can hang, and waiting for
        // that kept the connector from ever connecting after it built the image. So wait a little, not for them.
        using var drain = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        try { await process.WaitForExitAsync(drain.Token); } catch (OperationCanceledException) { /* a leftover holds them */ }
        return new ProcResult(process.ExitCode, Text(stdout), Text(stderr));
    }

    private static string Text(StringBuilder builder)
    {
        lock (builder) return builder.ToString().Trim();
    }

    /// <summary>Starts a program and doesn't wait for it.</summary>
    public static void Detached(string file, params string[] args)
    {
        var info = new ProcessStartInfo(file) { UseShellExecute = false, CreateNoWindow = true };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        Process.Start(info)?.Dispose();
    }

    /// <summary>
    /// On Windows the service keeps the environment from logon (it starts from the Startup folder), so a program
    /// installed later (ego lite, uv, pwsh) adds itself to the registry PATH but not to ours, and not to the jobs we
    /// start. Re-read PATH from the registry into this process, so lookups and every child see it.
    /// On macOS, add the folders Docker Desktop and Homebrew put programs in when they exist: launchd's PATH has none
    /// of them, and Docker Desktop installed for one user puts docker in ~/.docker/bin only, not in /usr/local/bin.
    /// No-op on Linux.
    /// </summary>
    public static void RefreshPath()
    {
        if (OperatingSystem.IsMacOS())
        {
            var path = Environment.GetEnvironmentVariable("PATH") ?? "/usr/bin:/bin";
            var merged = MacPath(path, Directory.Exists);
            if (merged != path) Environment.SetEnvironmentVariable("PATH", merged);
            return;
        }
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            var machine = RegistryPath(Registry.LocalMachine, @"SYSTEM\CurrentControlSet\Control\Session Manager\Environment");
            var user = RegistryPath(Registry.CurrentUser, "Environment");
            Environment.SetEnvironmentVariable("PATH", MergePath(machine, user, Environment.GetEnvironmentVariable("PATH")));
        }
        catch
        {
            // Keep the PATH we have.
        }
    }

    /// <summary>Where Docker Desktop and Homebrew put programs on macOS, in the order they are tried.</summary>
    internal static IEnumerable<string> MacProgramFolders(string home) =>
    [
        "/usr/local/bin",
        "/opt/homebrew/bin",
        Path.Combine(home, ".docker", "bin"),
        "/Applications/Docker.app/Contents/Resources/bin",
    ];

    /// <summary>PATH with the macOS program folders that exist added at the end, each once.</summary>
    internal static string MacPath(string path, Func<string, bool> exists, string? home = null)
    {
        home ??= Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var entries = path.Split(':', StringSplitOptions.RemoveEmptyEntries).ToList();
        foreach (var folder in MacProgramFolders(home))
        {
            if (!entries.Contains(folder) && exists(folder)) entries.Add(folder);
        }
        return string.Join(':', entries);
    }

    [SupportedOSPlatform("windows")]
    private static string? RegistryPath(RegistryKey root, string subKey)
    {
        using var key = root.OpenSubKey(subKey);
        return key?.GetValue("Path") as string; // REG_EXPAND_SZ comes back expanded
    }

    /// <summary>
    /// PATH lists joined in order (machine, user, then what this process already had, as Windows builds it at logon),
    /// without empty or repeated entries; Windows compares them case-insensitively and ignores a trailing slash.
    /// </summary>
    internal static string MergePath(params string?[] lists)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var merged = new List<string>();
        foreach (var list in lists)
        {
            foreach (var entry in (list ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                if (seen.Add(entry.TrimEnd('\\', '/'))) merged.Add(entry);
            }
        }
        return string.Join(';', merged);
    }

    /// <summary>The full path of a program on PATH, or null.</summary>
    public static string? Which(string name)
    {
        RefreshPath();
        var exts = OperatingSystem.IsWindows() ? new[] { ".exe", ".cmd", ".bat", "" } : new[] { "" };
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            foreach (var ext in exts)
            {
                var candidate = Path.Combine(dir, name + ext);
                if (File.Exists(candidate)) return candidate;
            }
        }
        return null;
    }
}
