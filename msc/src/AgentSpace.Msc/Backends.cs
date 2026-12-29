// Execution backends: where a machine's commands run. The server only speaks exec / exec_kill /
// power; the connector decides how. Every backend runs jobs with msc jobrun (job files
// in a jobs folder: meta.json + out), so Jobs, the protocol and the server stay the same.
// Today: "docker" (container mode: one hardened Linux container per machine, the default, with its own desktop
// and browser) and "host" (host mode: directly on the computer, no container; commands only while the person at
// the computer turns shell on with msc set shell on; for a VM or a dedicated computer). Planned (issue #78): "host-sandbox" (native, sandboxed on the host OS).
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AgentSpace.Msc;

public sealed record BackendStatus(string State, bool Ready, JsonObject Details);

public interface IExecutionBackend
{
    /// <summary>The settings value that selects it ("docker").</summary>
    string Id { get; }

    /// <summary>Where a job's folder is, as the command sees it (msc jobrun gets this path).</summary>
    string JobPath(string jobId);

    /// <summary>The working directory when exec gives none, and the base for relative ones.</summary>
    string Workspace { get; }

    /// <summary>Starts or adjusts the environment for these settings. Returns true when it (re)started, which ends running jobs.</summary>
    Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null);

    /// <summary>Whether the environment is up right now (cheap; called before every exec).</summary>
    Task<bool> IsRunning(ConnectorConfig config);

    /// <summary>Starts msc jobrun for one job, detached.</summary>
    Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command);

    /// <summary>Sends TERM or KILL to a job's process group. startedAt (0: unknown) is the job's, to tell a reused pid.</summary>
    Task Signal(ConnectorConfig config, long pid, string signal, long startedAt = 0);

    /// <summary>The ids of the jobs whose msc jobrun still runs, at least those among `jobs` (their meta.json); null when that can't be told now.</summary>
    Task<HashSet<string>?> LiveJobs(ConnectorConfig config, IReadOnlyList<JsonObject> jobs);

    /// <summary>Ends a job's msc jobrun itself, when signalling its command didn't end the job.</summary>
    Task EndRunner(ConnectorConfig config, JsonObject job);

    Task<BackendStatus> Status(ConnectorConfig config);

    /// <summary>Removes the environment (uninstall, pairing with another machine). The workspace folder stays.</summary>
    Task Remove(string machineId);

    /// <summary>Backend-specific checks for doctor and diagnose.</summary>
    Task<List<Check>> Diagnose(ConnectorConfig config, MachineSettings settings);

    /// <summary>
    /// A backend may handle power actions itself (a host-sandbox restart restarts the connector, not the host).
    /// Null means the fixed host actions in Power apply.
    /// </summary>
    Task<JsonObject?> Power(string action) => Task.FromResult<JsonObject?>(null);

    /// <summary>Mouse, keyboard and screen inside the environment, when it has a desktop (a VM). Null: none.</summary>
    IComputerUse? Computer => null;

    /// <summary>A browser inside the environment (ego lite in a macOS or Windows VM). Null: none.</summary>
    IBrowserUse? Browser => null;

    /// <summary>Where a remote desktop can be opened ("container"), for hello; null: none.</summary>
    string? Desktop => null;
}

public static class Backends
{
    public const string Default = "docker";

    /// <summary>What this connector can run; reported to the server in hello.</summary>
    public static readonly string[] Supported = [Default, HostBackend.Name];

    public static IExecutionBackend For(MachineSettings settings) => For(settings.BackendId);

    public static IExecutionBackend For(string? id) => (id ?? Default) switch
    {
        "docker" => DockerBackend.Instance,
        HostBackend.Name => HostBackend.Instance,
        var other => throw new JobError("unsupported", $"This connector ({Versions.Connector}) can't run the \"{other}\" backend; it supports {string.Join(", ", Supported)}. Update the connector or switch the machine back to docker."),
    };
}

/// <summary>
/// Container mode: one Linux container per machine, hardened (see Docker.RunArgs), with a desktop (computer use and
/// the remote desktop) and Chrome on it (browser use) always there. The desktop starts on first use; Chrome is
/// downloaded on this computer the first time the browser is used and mounted read-only (Chrome.cs).
/// </summary>
public sealed partial class DockerBackend : IExecutionBackend
{
    public static readonly DockerBackend Instance = new();

    public string Id => "docker";
    public string Workspace => "/workspace";
    public string JobPath(string jobId) => $"/jobs/{jobId}";

    /// <summary>The machine whose container the last Ensure set up; null before that (or when it failed).</summary>
    private string? applied;

    public IComputerUse? Computer => applied is { } id ? computer ??= new ContainerComputer(id) : null;
    private ContainerComputer? computer;

    public IBrowserUse? Browser => applied is { } id ? browser ??= new ContainerBrowser(id) : null;
    private ContainerBrowser? browser;

    public string? Desktop => applied is null ? null : "container";

    public async Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null)
    {
        if (progress is not null) await Docker.EnsureImage(config.Server, settings, progress);
        var restarted = await Docker.EnsureContainer(config, settings);
        Stopped = false;
        if (applied != config.MachineId) { computer = null; browser = null; }
        applied = config.MachineId;
        return restarted;
    }

    public async Task<bool> IsRunning(ConnectorConfig config) => (await Docker.Inspect(config.MachineId))?.Running == true;

    /// <summary>
    /// Stopped by power shutdown: the connection starts it again on the next command, computer or browser call or
    /// remote desktop. Ensure clears it.
    /// </summary>
    public bool Stopped { get; private set; }

    /// <summary>
    /// Power acts on the work container only, never the computer: other work on it (another space's machine, the
    /// person using it) isn't the space's. reboot restarts the container, shutdown stops it; sleep and lock are the
    /// computer's own, so only host mode has them.
    /// </summary>
    public Task<JsonObject?> Power(string action)
    {
        if (action is not ("reboot" or "shutdown"))
            throw new JobError("unsupported", $"In container mode, power acts on the work container only: reboot restarts it and shutdown stops it (it starts again on the next command). {action} acts on the computer itself, which only host mode allows (msc set mode host, at the computer).");
        if (applied is not { } machineId)
            throw new JobError("container", "This computer's work container isn't ready yet; status shows why.");
        var name = Docker.ContainerName(machineId);
        if (action == "shutdown") Stopped = true;
        _ = Task.Run(async () =>
        {
            await Task.Delay(Msc.Power.DelayMs);
            Log.Write($"power: {action} the work container");
            var at = Jobs.Now;
            var result = await Docker.Run(action == "reboot" ? ["restart", "-t", "10", name] : ["stop", "-t", "10", name], TimeSpan.FromSeconds(60));
            if (!result.Ok) Log.Write($"power {action} failed ({result.Code}): {result.Stderr}");
            // Everything in the container ended: its jobs, the desktop and Chrome (both start again on first use).
            Jobs.MarkLost(at + 1);
            computer = null;
            browser = null;
        });
        return Task.FromResult<JsonObject?>(new JsonObject
        {
            ["accepted"] = true,
            ["action"] = action,
            ["scope"] = "container",
            ["inSeconds"] = Msc.Power.DelayMs / 1000,
            ["note"] = action == "reboot"
                ? "Restarts the work container (its jobs end; the desktop and Chrome start again on first use). The computer itself isn't restarted."
                : "Stops the work container (its jobs end); it starts again on the next command, computer or browser call or remote desktop. The computer itself stays on.",
        });
    }

    public Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command) =>
        Docker.Run(["exec", "-d", Docker.ContainerName(config.MachineId), "/opt/agentspace/msc", "jobrun", JobPath(jobId), cwd, command], TimeSpan.FromSeconds(30));

    /// <summary>procps kill needs "--" before a negative pid.</summary>
    public async Task Signal(ConnectorConfig config, long pid, string signal, long startedAt = 0)
    {
        // A job from before the container last started is gone, and its pid may be another job's now.
        if (startedAt > 0 && await Docker.Inspect(config.MachineId) is { } container && container.StartedAt > startedAt) return;
        await Docker.Run(["exec", Docker.ContainerName(config.MachineId), "kill", $"-{signal}", "--", $"-{pid}"], TimeSpan.FromSeconds(15));
    }

    public async Task<HashSet<string>?> LiveJobs(ConnectorConfig config, IReadOnlyList<JsonObject> jobs)
    {
        if (await Docker.Inspect(config.MachineId) is not { } container) return null; // Docker is down, or not set up yet
        if (!container.Running) return [];
        var listed = await Docker.Run(["exec", Docker.ContainerName(config.MachineId), "ps", "-ww", "-eo", "args"], TimeSpan.FromSeconds(15));
        return listed.Ok ? RunnersIn(listed.Stdout) : null;
    }

    /// <summary>The jobs whose msc jobrun is in a `ps -eo args` listing.</summary>
    internal static HashSet<string> RunnersIn(string listing) =>
        [.. RunnerLine().Matches(listing).Select(m => m.Groups[1].Value)];

    [GeneratedRegex(@"^/opt/agentspace/msc jobrun /jobs/([a-z0-9-]+) ", RegexOptions.Multiline)]
    private static partial Regex RunnerLine();

    public Task EndRunner(ConnectorConfig config, JsonObject job) =>
        Docker.Run(["exec", Docker.ContainerName(config.MachineId), "pkill", "-KILL", "-f", "--", $"^/opt/agentspace/msc jobrun /jobs/{(string?)job["id"]} "], TimeSpan.FromSeconds(15));

    public async Task<BackendStatus> Status(ConnectorConfig config)
    {
        var container = await Docker.Inspect(config.MachineId);
        var details = container is null
            ? new JsonObject { ["status"] = "missing" }
            : new JsonObject { ["status"] = container.Status, ["startedAt"] = container.StartedAt, ["image"] = container.Image };
        if (Docker.GpuSkipped is { } skipped) details["gpu"] = $"off: {skipped}";
        return new BackendStatus(container?.Status ?? "missing", container?.Running == true, details);
    }

    public Task Remove(string machineId) => Docker.RemoveContainer(machineId);

    public async Task<List<Check>> Diagnose(ConnectorConfig config, MachineSettings settings)
    {
        var checks = new List<Check>();
        var dockerPath = Proc.Which("docker");
        var version = await Docker.ServerVersion();
        if (version is null)
        {
            checks.Add(Check.Fail("docker", "Docker", dockerPath is null ? "The docker command is not on PATH." : "Docker is installed but not running.",
                dockerPath is null ? "Install Docker (Docker Desktop on macOS and Windows)." : "Start Docker (Docker Desktop on macOS and Windows) and wait until it says it is running."));
            return checks;
        }
        checks.Add(Check.Ok("docker", "Docker", $"Docker {version} ({dockerPath ?? "docker"})"));

        var tag = Docker.TagFor(settings);
        checks.Add(await Docker.ImageExists(tag)
            ? Check.Ok("image", "Work image", tag)
            : Check.Warn("image", "Work image", $"{tag} is not built yet.", "The connector builds it on start; or run: msc install"));

        var effective = await Docker.Effective(settings);
        var container = await Docker.Inspect(config.MachineId);
        var name = Docker.ContainerName(config.MachineId);
        if (container is null)
        {
            checks.Add(Check.Warn("container", "Work container", $"{name} does not exist.", "It is created when the connector starts. Restart the service."));
        }
        else if (!container.Running)
        {
            checks.Add(Check.Fail("container", "Work container", $"{name} is {container.Status}.", $"See why with: docker logs {name}"));
        }
        else
        {
            var wanted = Docker.ConfigHash(config, effective, tag);
            checks.Add(container.ConfigHash == wanted
                ? Check.Ok("container", "Work container", $"{name} running since {DateTimeOffset.FromUnixTimeMilliseconds(container.StartedAt).LocalDateTime:g}")
                : Check.Warn("container", "Work container", $"{name} runs with older settings or shares.", "It is recreated once no job is running."));
            var probe = await Docker.Run(["exec", name, "sh", "-c", "echo ok && test -w /workspace && test -w /jobs"], TimeSpan.FromSeconds(20));
            checks.Add(probe.Ok
                ? Check.Ok("container-exec", "Run a command", "echo works; /workspace and /jobs are writable")
                : Check.Fail("container-exec", "Run a command", probe.Stderr.Length > 0 ? probe.Stderr : $"exit code {probe.Code}", "Restart the service; if it persists, run: msc uninstall, then pair again."));
            if (settings.Network)
            {
                var net = await Docker.Run(["exec", name, "sh", "-c", "curl -fsS -o /dev/null -m 8 https://pypi.org/simple/ && echo ok"], TimeSpan.FromSeconds(15));
                checks.Add(net.Ok
                    ? Check.Ok("container-network", "Container network", "Reaches the internet")
                    : Check.Warn("container-network", "Container network", "Network is on, but the container can't reach https://pypi.org.", "Check Docker's DNS/proxy settings or a firewall."));
            }
        }

        if (settings.Gpu)
        {
            if (OperatingSystem.IsMacOS())
                checks.Add(Check.Warn("gpu", "GPU", "The GPU setting is on, but Docker on macOS can't pass a GPU into containers; the container runs without it.", "Turn GPU off: msc set gpu off"));
            else if (OperatingSystem.IsWindows())
                checks.Add(Check.Ok("gpu", "GPU", "Passed through by Docker Desktop (needs WSL 2 and an NVIDIA driver)"));
            else
                checks.Add(await Docker.HasNvidiaRuntime() switch
                {
                    true => Check.Ok("gpu", "GPU", "Docker has the NVIDIA runtime"),
                    false => Check.Warn("gpu", "GPU", "The GPU setting is on, but Docker has no NVIDIA runtime; the container runs without it.", "Install the NVIDIA Container Toolkit and restart the service, or turn GPU off: msc set gpu off"),
                    null => Check.Warn("gpu", "GPU", "Couldn't read Docker's runtimes."),
                });
        }
        return checks;
    }
}
