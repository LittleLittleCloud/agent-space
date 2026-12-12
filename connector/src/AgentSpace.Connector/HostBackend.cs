// The "host" backend: commands run directly on the computer as the user msc runs as, with no container.
// Meant for a VM or a dedicated computer, where the machine itself is the sandbox. Like computer use it is
// off until the person at the computer runs msc allow shell (the space can choose the backend, never the
// grant). Jobs use the same files as in the container (meta.json + out in ~/.agent-space/jobs/<id>),
// written by msc jobrun instead of jobrun.py, so Jobs, the protocol and the server stay the same.
using System.Diagnostics;
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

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
        "Running commands directly on this computer is off. Only the person at the computer can turn it on, with: msc allow shell (meant for a VM or a dedicated computer).";

    public Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null)
    {
        if (!Allowed(config)) throw new UserError(OffMessage);
        Directory.CreateDirectory(Workspace);
        return Task.FromResult(false);
    }

    public Task<bool> IsRunning(ConnectorConfig config) => Task.FromResult(Allowed(config));

    public Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command)
    {
        if (!Allowed(config)) return Task.FromResult(new ProcResult(1, "", OffMessage));
        try
        {
            var info = new ProcessStartInfo(Environment.ProcessPath ?? "msc") { UseShellExecute = false };
            foreach (var arg in new[] { "jobrun", JobPath(jobId), cwd, command }) info.ArgumentList.Add(arg);
            using var process = Process.Start(info) ?? throw new InvalidOperationException("msc jobrun did not start");
            return Task.FromResult(new ProcResult(0, "", ""));
        }
        catch (Exception error)
        {
            return Task.FromResult(new ProcResult(1, "", error.Message));
        }
    }

    public Task Signal(ConnectorConfig config, long pid, string signal) =>
        Proc.Run("kill", [$"-{signal}", "--", $"-{pid}"], TimeSpan.FromSeconds(15));

    public Task<BackendStatus> Status(ConnectorConfig config)
    {
        var allowed = Allowed(config);
        var details = new JsonObject
        {
            ["status"] = allowed ? "running" : "off",
            ["workspace"] = Workspace,
            ["user"] = Environment.UserName,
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
                : Check.Fail("host", "Commands", "The space runs commands directly on this computer, but that is off here.", "In a VM or on a dedicated computer: msc allow shell. Otherwise choose Docker for this computer on the space page."),
        };
        if (!File.Exists("/bin/bash")) checks.Add(Check.Fail("host-bash", "bash", "/bin/bash is missing; commands run with bash -c.", "Install bash."));
        return Task.FromResult(checks);
    }
}

/// <summary>
/// msc jobrun &lt;job dir&gt; &lt;cwd&gt; &lt;command&gt;: jobrun.py for the host backend. bash with job control
/// (set -m) puts the command in its own process group, whose id is its pid, so exec_kill signals all of it.
/// Output goes to `out`; past the cap only the tail is kept and `base` says where the file starts.
/// </summary>
public static class HostJob
{
    public static long Cap => long.TryParse(Environment.GetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP"), out var cap) ? cap : 50L * 1024 * 1024;

    public static async Task<int> Run(string[] args)
    {
        // args after "jobrun", as the CLI passes them.
        if (args.Length < 3) throw new UserError("Usage: msc jobrun <job dir> <cwd> <command> (started by the connector)");
        var (dir, cwd, command) = (args[0], args[1], args[2]);
        var metaPath = Path.Combine(dir, "meta.json");
        var outPath = Path.Combine(dir, "out");
        var meta = JsonNode.Parse(await File.ReadAllTextAsync(metaPath)) as JsonObject ?? [];
        void Save(params (string Key, JsonNode? Value)[] changes)
        {
            foreach (var (key, value) in changes) meta[key] = value;
            var tmp = metaPath + ".tmp";
            File.WriteAllText(tmp, meta.ToJsonString());
            File.Move(tmp, metaPath, overwrite: true);
        }
        long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        if (!Directory.Exists(cwd))
        {
            await File.WriteAllTextAsync(outPath, $"cannot start in {cwd}: no such directory\n");
            Save(("status", "exited"), ("exitCode", 127), ("finishedAt", Now()));
            return 0;
        }

        var pidFile = Path.Combine(dir, "pid");
        var info = new ProcessStartInfo("/bin/bash") { UseShellExecute = false, RedirectStandardOutput = true, WorkingDirectory = cwd };
        foreach (var arg in new[] { "-c", "set -m; /bin/bash -c \"$1\" </dev/null 2>&1 & echo \"$!\" > \"$2\"; exec 2>/dev/null; wait \"$!\"", "jobrun", command, pidFile })
            info.ArgumentList.Add(arg);
        using var process = Process.Start(info)!;

        for (var i = 0; i < 100 && !File.Exists(pidFile); i++) await Task.Delay(50);
        if (long.TryParse((await TryRead(pidFile))?.Trim(), out var pid)) Save(("status", "running"), ("pid", pid));

        var keep = Cap / 2;
        long @base = 0, size = 0;
        var output = new FileStream(outPath, FileMode.Create, FileAccess.Write, FileShare.ReadWrite);
        var buffer = new byte[65536];
        var stream = process.StandardOutput.BaseStream;
        int read;
        while ((read = await stream.ReadAsync(buffer)) > 0)
        {
            await output.WriteAsync(buffer.AsMemory(0, read));
            await output.FlushAsync();
            size += read;
            if (size > Cap)
            {
                await output.DisposeAsync();
                byte[] tail;
                await using (var file = File.OpenRead(outPath))
                {
                    file.Seek(size - keep, SeekOrigin.Begin);
                    tail = new byte[keep];
                    var got = 0;
                    while (got < keep && (read = await file.ReadAsync(tail.AsMemory(got))) > 0) got += read;
                    if (got < keep) Array.Resize(ref tail, got);
                }
                var tmp = outPath + ".tmp";
                await File.WriteAllBytesAsync(tmp, tail);
                File.Move(tmp, outPath, overwrite: true);
                @base += size - tail.Length;
                size = tail.Length;
                Save(("base", @base));
                output = new FileStream(outPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
            }
        }
        await output.DisposeAsync();
        await process.WaitForExitAsync();
        var killed = File.Exists(Path.Combine(dir, "kill"));
        Save(("status", killed ? "killed" : "exited"), ("exitCode", process.ExitCode), ("finishedAt", Now()));
        return 0;
    }

    private static async Task<string?> TryRead(string path)
    {
        try { return await File.ReadAllTextAsync(path); } catch { return null; }
    }
}
