using System.Diagnostics;
using System.Text;

namespace AgentSpace.Connector;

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

        using var process = new Process { StartInfo = info };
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
            await process.WaitForExitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            try { process.Kill(entireProcessTree: true); } catch { /* already gone */ }
            return new ProcResult(-1, Text(stdout), Text(stderr) + "\n(timed out)");
        }
        process.WaitForExit(); // flush the async readers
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

    /// <summary>The full path of a program on PATH, or null.</summary>
    public static string? Which(string name)
    {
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
