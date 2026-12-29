// The "host" backend: commands run directly on the computer as the user msc runs as, with no container.
// Meant for a VM or a dedicated computer, where the machine itself is the sandbox (host mode). Like computer
// use it is off until the person at the computer runs msc set shell on (the space can never turn it on), and
// while off the computer runs no commands. Jobs use the same files as in the container (meta.json + out in ~/.agent-space/jobs/<id>),
// written by msc jobrun instead of jobrun.py, so Jobs, the protocol and the server stay the same.
// Commands are bash on macOS and Linux and PowerShell 7 (pwsh) on Windows.
using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public sealed class HostBackend : IExecutionBackend
{
    public const string Name = "host";
    public static readonly HostBackend Instance = new();

    public string Id => Name;

    public string JobPath(string jobId) => Path.Combine(Paths.JobsDir, jobId);

    /// <summary>The computer's shared folder (~/AgentSpace/&lt;name&gt;); commands start there.</summary>
    public string Workspace => ConfigStore.Load() is { } config ? Paths.WorkspaceDir(config.Name) : Paths.UserHome;

    private static bool Allowed(ConnectorConfig config) => Grants.Active(Grants.Shell, config.MachineId) is not null;

    public static string OffMessage =>
        "This computer doesn't run commands: it is in host mode with shell off. Only the person at the computer can turn it on, with: msc set shell on (meant for a VM or a dedicated computer).";

    /// <summary>Nothing to start: with shell off the computer simply runs no commands (exec says so).</summary>
    public Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null)
    {
        Directory.CreateDirectory(Workspace);
        return Task.FromResult(false);
    }

    public Task<bool> IsRunning(ConnectorConfig config) => Task.FromResult(Allowed(config));

    public Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command)
    {
        if (!Allowed(config)) return Task.FromResult(new ProcResult(1, "", OffMessage));
        try
        {
            Proc.RefreshPath(); // the job's shell gets programs installed since logon too
            var info = new ProcessStartInfo(Environment.ProcessPath ?? "msc") { UseShellExecute = false, CreateNoWindow = true };
            foreach (var arg in new[] { "jobrun", JobPath(jobId), cwd, command }) info.ArgumentList.Add(arg);
            using var process = Process.Start(info) ?? throw new InvalidOperationException("msc jobrun did not start");
            return Task.FromResult(new ProcResult(0, "", ""));
        }
        catch (Exception error)
        {
            return Task.FromResult(new ProcResult(1, "", error.Message));
        }
    }

    public Task Signal(ConnectorConfig config, long pid, string signal, long startedAt = 0)
    {
        if (startedAt > 0 && Belongs(pid, startedAt) == false) return Task.CompletedTask; // someone else's process now
        if (!OperatingSystem.IsWindows()) return Proc.Run("kill", [$"-{signal}", "--", $"-{pid}"], TimeSpan.FromSeconds(15));
        // Windows has no signals or process groups: end pwsh and everything it started (TERM and KILL alike).
        try
        {
            using var process = Process.GetProcessById((int)pid);
            process.Kill(entireProcessTree: true);
        }
        catch
        {
            // Already gone.
        }
        return Task.CompletedTask;
    }

    /// <summary>
    /// Whether the process with this pid is a job's: systems reuse pids (after a restart above all), and a job's own
    /// processes start right after the job. Null when there is no such process.
    /// </summary>
    internal static bool? Belongs(long pid, long startedAt)
    {
        try
        {
            using var process = Process.GetProcessById((int)pid);
            if (process.HasExited) return null;
            var started = new DateTimeOffset(process.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();
            return Math.Abs(started - startedAt) < 120_000;
        }
        catch (ArgumentException)
        {
            return null;
        }
        catch (InvalidOperationException)
        {
            return null; // ended while we looked
        }
        catch
        {
            return false; // another user's process: not one msc started
        }
    }

    /// <summary>The runner's pid, or the command's for a job from before msc 0.27.2, which recorded only that.</summary>
    private static bool Alive(JsonObject job) =>
        ((long?)job["runner"] ?? (long?)job["pid"]) is { } pid && Belongs(pid, (long?)job["startedAt"] ?? 0) == true;

    public Task<HashSet<string>?> LiveJobs(ConnectorConfig config, IReadOnlyList<JsonObject> jobs) =>
        Task.FromResult<HashSet<string>?>([.. jobs.Where(Alive).Select(j => (string)j["id"]!)]);

    public Task EndRunner(ConnectorConfig config, JsonObject job)
    {
        if ((long?)job["runner"] is { } runner && Belongs(runner, (long?)job["startedAt"] ?? 0) == true)
        {
            try
            {
                using var process = Process.GetProcessById((int)runner);
                process.Kill(entireProcessTree: true);
            }
            catch
            {
                // Already gone.
            }
        }
        return Task.CompletedTask;
    }

    public Task<BackendStatus> Status(ConnectorConfig config)
    {
        var allowed = Allowed(config);
        var details = new JsonObject
        {
            ["status"] = allowed ? "running" : "off",
            ["workspace"] = Workspace,
            ["user"] = Environment.UserName,
            ["shell"] = OperatingSystem.IsWindows() ? "pwsh" : "bash",
        };
        if (!allowed) details["hint"] = OffMessage;
        return Task.FromResult(new BackendStatus(allowed ? "running" : "off", allowed, details));
    }

    public Task Remove(string machineId) => Task.CompletedTask;

    public Task<List<Check>> Diagnose(ConnectorConfig config, MachineSettings settings)
    {
        var checks = new List<Check>
        {
            Allowed(config)
                ? Check.Ok("host", "Commands", $"Run directly on this computer as {Environment.UserName}, starting in {Workspace}")
                : Check.Ok("host", "Commands", "Off: this computer runs no commands (host mode, shell off). To turn them on: msc set shell on; to run them in a container instead: msc set mode container"),
        };
        if (OperatingSystem.IsWindows())
        {
            checks.Add(HostJob.PowerShell is { } pwsh
                ? Check.Ok("host-pwsh", "PowerShell", $"Commands run with {pwsh}")
                : Check.Fail("host-pwsh", "PowerShell", "PowerShell 7 (pwsh) is missing; commands run with it on Windows.", HostJob.InstallPowerShell));
        }
        else if (!File.Exists("/bin/bash"))
        {
            checks.Add(Check.Fail("host-bash", "bash", "/bin/bash is missing; commands run with bash -c.", "Install bash."));
        }
        return Task.FromResult(checks);
    }
}

/// <summary>
/// msc jobrun &lt;job dir&gt; &lt;cwd&gt; &lt;command&gt;: jobrun.py for the host backend. On macOS and Linux, bash
/// with job control (set -m) puts the command in its own process group, whose id is its pid, so exec_kill
/// signals all of it. On Windows the command runs as a script under pwsh, and exec_kill ends pwsh's process
/// tree. Output goes to `out`; past the cap only the tail is kept and `base` says where the file starts.
/// </summary>
public static class HostJob
{
    public static long Cap => long.TryParse(Environment.GetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP"), out var cap) ? cap : 50L * 1024 * 1024;

    private const int DrainMs = 3000;

    public const string InstallPowerShell = "Install PowerShell 7: winget install --id Microsoft.PowerShell --source winget";

    /// <summary>PowerShell 7 on PATH or where its installer puts it; null if it isn't there.</summary>
    public static string? PowerShell
    {
        get
        {
            if (Proc.Which("pwsh") is { } found) return found;
            var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            var installed = Path.Combine(programFiles, "PowerShell", "7", "pwsh.exe");
            return File.Exists(installed) ? installed : null;
        }
    }

    /// <summary>
    /// The .ps1 a Windows job runs: UTF-8 output, no progress bars, then the command, then an exit code that
    /// follows the last statement the way bash's does (its own exit code if it was a program, 1 if a cmdlet failed).
    /// </summary>
    internal static string PowerShellScript(string command) => $$"""
        $ProgressPreference = 'SilentlyContinue'
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        $OutputEncoding = [System.Text.Encoding]::UTF8
        {{command}}
        if ($?) { exit 0 } elseif ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 }

        """.ReplaceLineEndings("\n"); // the same script whatever line endings the checkout used

    public static async Task<int> Run(string[] args)
    {
        // args after "jobrun", as the CLI passes them.
        if (args.Length < 3) throw new UserError("Usage: msc jobrun <job dir> <cwd> <command> (started by the connector)");
        var (dir, cwd, command) = (args[0], args[1], args[2]);
        var metaPath = Path.Combine(dir, "meta.json");
        var outPath = Path.Combine(dir, "out");
        var meta = JobFile.Read(metaPath);
        void Save(params (string Key, JsonNode? Value)[] changes)
        {
            lock (meta)
            {
                foreach (var (key, value) in changes) meta[key] = value;
                JobFile.Write(metaPath, meta, "jobrun");
            }
        }
        long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        Save(("runner", Environment.ProcessId)); // how the host backend tells whether the job still runs

        if (!Directory.Exists(cwd))
        {
            await File.WriteAllTextAsync(outPath, $"cannot start in {cwd}: no such directory\n");
            Save(("status", "exited"), ("exitCode", 127), ("finishedAt", Now()));
            return 0;
        }

        Process process;
        long? pid = null;
        if (OperatingSystem.IsWindows())
        {
            var pwsh = PowerShell;
            if (pwsh is null)
            {
                await File.WriteAllTextAsync(outPath, $"PowerShell 7 (pwsh) is not on this computer. {InstallPowerShell}\n");
                Save(("status", "exited"), ("exitCode", 127), ("finishedAt", Now()));
                return 0;
            }
            var script = Path.Combine(dir, "command.ps1");
            await File.WriteAllTextAsync(script, PowerShellScript(command), new UTF8Encoding(encoderShouldEmitUTF8Identifier: true));
            var info = new ProcessStartInfo(pwsh)
            {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = cwd,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            };
            foreach (var arg in new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script }) info.ArgumentList.Add(arg);
            process = Process.Start(info)!;
            process.StandardInput.Close(); // no stdin, like </dev/null
            pid = process.Id;
        }
        else
        {
            var pidFile = Path.Combine(dir, "pid");
            var info = new ProcessStartInfo("/bin/bash") { UseShellExecute = false, RedirectStandardOutput = true, WorkingDirectory = cwd };
            foreach (var arg in new[] { "-c", "set -m; /bin/bash -c \"$1\" </dev/null 2>&1 & echo \"$!\" > \"$2\"; exec 2>/dev/null; wait \"$!\"", "jobrun", command, pidFile })
                info.ArgumentList.Add(arg);
            process = Process.Start(info)!;
            // The file is there a moment before the pid is in it, and a busy computer takes its time.
            for (var i = 0; i < 600 && pid is null; i++)
            {
                var ended = process.HasExited;
                if (long.TryParse((await TryRead(pidFile))?.Trim(), out var group)) pid = group;
                else if (ended) break;
                else await Task.Delay(50);
            }
        }
        using var _ = process;
        if (pid is { } started) Save(("status", "running"), ("pid", started));
        else Save(("status", "running"));

        await using (var output = new CappedOutput(outPath, Cap, @base => Save(("base", @base))))
        {
            var pumps = new List<Task> { output.Pump(process.StandardOutput.BaseStream) };
            if (OperatingSystem.IsWindows())
            {
                pumps.Add(output.Pump(process.StandardError.BaseStream));
                // The pipes close only when every process that inherited them has ended, and a command may leave one
                // running for good (dotnet dev-certs does). pwsh's end is the job's end: read what's left, don't wait.
                await process.WaitForExitAsync();
                await Task.WhenAny(Task.WhenAll(pumps), Task.Delay(DrainMs));
            }
            else
            {
                await Task.WhenAll(pumps);
            }
        }
        await process.WaitForExitAsync();
        var killed = File.Exists(Path.Combine(dir, "kill"));
        Save(("status", killed ? "killed" : "exited"), ("exitCode", process.ExitCode), ("finishedAt", Now()));
        return 0;
    }

    private static async Task<string?> TryRead(string path)
    {
        try { return await File.ReadAllTextAsync(path); } catch { return null; }
    }

    /// <summary>
    /// The job's `out` file, written from one or more streams (stdout and stderr on Windows). Past the cap it
    /// keeps the last half and reports how many bytes it dropped in all.
    /// </summary>
    private sealed class CappedOutput(string path, long cap, Action<long> onBase) : IAsyncDisposable
    {
        private readonly SemaphoreSlim gate = new(1, 1);
        private FileStream file = new(path, FileMode.Create, FileAccess.Write, FileShare.ReadWrite);
        private long @base, size;
        private bool closed; // a leftover process may still write to the pipes after the job ended

        public async Task Pump(Stream source)
        {
            var buffer = new byte[65536];
            int read;
            while ((read = await source.ReadAsync(buffer)) > 0) await Write(buffer.AsMemory(0, read));
        }

        private async Task Write(ReadOnlyMemory<byte> data)
        {
            await gate.WaitAsync();
            try
            {
                if (closed) return;
                await file.WriteAsync(data);
                await file.FlushAsync();
                size += data.Length;
                if (size > cap) await Trim();
            }
            finally
            {
                gate.Release();
            }
        }

        private async Task Trim()
        {
            var keep = cap / 2;
            await file.DisposeAsync();
            byte[] tail;
            await using (var reader = File.OpenRead(path))
            {
                reader.Seek(size - keep, SeekOrigin.Begin);
                tail = new byte[keep];
                int got = 0, read;
                while (got < keep && (read = await reader.ReadAsync(tail.AsMemory(got))) > 0) got += read;
                if (got < keep) Array.Resize(ref tail, got);
            }
            var tmp = path + ".tmp";
            await File.WriteAllBytesAsync(tmp, tail);
            File.Move(tmp, path, overwrite: true);
            @base += size - tail.Length;
            size = tail.Length;
            onBase(@base);
            file = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
        }

        public async ValueTask DisposeAsync()
        {
            await gate.WaitAsync();
            closed = true;
            await file.DisposeAsync();
            gate.Release();
        }
    }
}
