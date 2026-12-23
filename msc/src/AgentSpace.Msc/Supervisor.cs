// The service's msc run: one child process per instance (msc run with AGENT_SPACE_INSTANCE), started as instances
// are paired, stopped as they are removed, restarted when one fails. Each child serves one machine, so a problem in
// one instance doesn't reach the others, and everything shared (the binary, the caches, the log) stays one.
using System.Diagnostics;

namespace AgentSpace.Msc;

public sealed class Supervisor
{
    private const string ChildVariable = "AGENT_SPACE_CHILD";

    /// <summary>This process is one of the service's instances.</summary>
    public static bool IsChild => Environment.GetEnvironmentVariable(ChildVariable) == "1";

    /// <summary>
    /// A child ends when the service does, however the service ended (even killed): its stdin is a pipe from the
    /// service, and the pipe closes when the service is gone.
    /// </summary>
    public static void StopWithParent(CancellationTokenSource cts)
    {
        var thread = new Thread(() =>
        {
            try
            {
                using var stdin = Console.OpenStandardInput();
                var buffer = new byte[64];
                while (stdin.Read(buffer, 0, buffer.Length) > 0) { }
            }
            catch
            {
                // Closed one way or another.
            }
            Log.Write("asked to stop by the service (or it ended); stopping");
            cts.Cancel();
        }) { IsBackground = true, Name = "parent" };
        thread.Start();
    }

    private sealed class Child(string name, Process process, DateTime configTime)
    {
        public string Name { get; } = name;
        public Process Process { get; } = process;
        public DateTime ConfigTime { get; } = configTime;
    }

    private readonly Dictionary<string, Child> children = [];
    /// <summary>Instances whose child failed: not started again before this time.</summary>
    private readonly Dictionary<string, DateTime> backoff = [];
    /// <summary>Instances whose child ended cleanly (removed from its space): not started again until their config changes.</summary>
    private readonly Dictionary<string, DateTime> done = [];

    public static TimeSpan Poll { get; set; } = TimeSpan.FromSeconds(3);
    public static TimeSpan Retry { get; set; } = TimeSpan.FromSeconds(10);

    public async Task Run(CancellationToken ct)
    {
        Log.Write($"msc {Versions.Connector} running this computer's instances");
        try
        {
            while (!ct.IsCancellationRequested)
            {
                Step();
                try { await Task.Delay(Poll, ct); } catch (OperationCanceledException) { }
            }
        }
        finally
        {
            await StopAll();
        }
    }

    private static DateTime ConfigTime(string name)
    {
        try { return File.GetLastWriteTimeUtc(Path.Combine(Paths.InstanceDir(name), "config.json")); } catch { return default; }
    }

    /// <summary>One look: reap ended children, stop those whose instance went, start the missing ones.</summary>
    internal void Step()
    {
        var wanted = Instances.List().Where(i => !i.Config.IsRemoved).Select(i => i.Name).ToHashSet();
        foreach (var child in children.Values.ToList())
        {
            if (child.Process.HasExited)
            {
                children.Remove(child.Name);
                var code = child.Process.ExitCode;
                child.Process.Dispose();
                if (code == 0) done[child.Name] = child.ConfigTime;
                else
                {
                    Log.Write($"[{child.Name}] ended with exit code {code}; starting it again in {Retry.TotalSeconds:0} s");
                    backoff[child.Name] = DateTime.UtcNow + Retry;
                }
                continue;
            }
            // Removed, renamed, or paired again (a new secret): stop it; a new one starts below if still wanted.
            if (!wanted.Contains(child.Name) || ConfigTime(child.Name) != child.ConfigTime && Repaired(child))
            {
                Log.Write($"[{child.Name}] {(wanted.Contains(child.Name) ? "paired again" : "removed")}; stopping it");
                _ = Stop(child);
                children.Remove(child.Name);
            }
        }
        foreach (var name in wanted)
        {
            if (children.ContainsKey(name)) continue;
            if (backoff.TryGetValue(name, out var until) && DateTime.UtcNow < until) continue;
            if (done.TryGetValue(name, out var at) && at == ConfigTime(name)) continue;
            backoff.Remove(name);
            done.Remove(name);
            if (Start(name) is { } child) children[name] = child;
        }
    }

    /// <summary>The config changed in a way the running child can't pick up: a new pairing (another machine or secret).</summary>
    private static bool Repaired(Child child)
    {
        var now = ConfigStore.LoadFrom(Path.Combine(Paths.InstanceDir(child.Name), "config.json"));
        var env = child.Process.StartInfo.Environment;
        return now is not null && env.TryGetValue("AGENT_SPACE_MACHINE", out var machine) && machine != now.MachineId;
    }

    private Child? Start(string name)
    {
        var self = Environment.ProcessPath!;
        var info = new ProcessStartInfo(self, "run")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
        };
        info.Environment["AGENT_SPACE_INSTANCE"] = name;
        info.Environment[ChildVariable] = "1";
        info.Environment["AGENT_SPACE_MACHINE"] = ConfigStore.LoadFrom(Path.Combine(Paths.InstanceDir(name), "config.json"))?.MachineId ?? "";
        try
        {
            Proc.RefreshPath();
            var process = Process.Start(info);
            if (process is null) return null;
            Log.Write($"[{name}] started (pid {process.Id})");
            return new Child(name, process, ConfigTime(name));
        }
        catch (Exception error)
        {
            Log.Write($"[{name}] couldn't start: {error.Message}");
            backoff[name] = DateTime.UtcNow + Retry;
            return null;
        }
    }

    /// <summary>Asks a child to stop (closes its stdin), and kills it if it hasn't within 15 s.</summary>
    private static async Task Stop(Child child)
    {
        try
        {
            child.Process.StandardInput.Close();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            try { await child.Process.WaitForExitAsync(timeout.Token); }
            catch (OperationCanceledException) { child.Process.Kill(entireProcessTree: true); }
        }
        catch
        {
            // Gone already.
        }
        finally
        {
            child.Process.Dispose();
        }
    }

    private async Task StopAll()
    {
        await Task.WhenAll(children.Values.Select(Stop));
        children.Clear();
    }
}
