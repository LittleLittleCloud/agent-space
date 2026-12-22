// Execution backends: where a machine's commands run. The server only speaks exec / exec_kill /
// power; the connector decides how. Every backend runs jobs with msc jobrun (job files
// in a jobs folder: meta.json + out), so Jobs, the protocol and the server stay the same.
// Today: "docker" (one hardened Linux container per machine, the default) and "host" (directly on the
// computer, no container, only while the person at the computer allows it with msc allow shell; for a VM
// or a dedicated computer). Planned (issue #78): "host-sandbox" (native, sandboxed on the host OS).
using System.Text.Json.Nodes;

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

    /// <summary>Sends TERM or KILL to a job's process group.</summary>
    Task Signal(ConnectorConfig config, long pid, string signal);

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

    public static IExecutionBackend For(MachineSettings settings) => For(settings.Backend);

    public static IExecutionBackend For(string? id) => (id ?? Default) switch
    {
        "docker" => DockerBackend.Instance,
        HostBackend.Name => HostBackend.Instance,
        var other => throw new JobError("unsupported", $"This connector ({Versions.Connector}) can't run the \"{other}\" backend; it supports {string.Join(", ", Supported)}. Update the connector or switch the machine back to docker."),
    };
}

/// <summary>One Linux container per machine, single image, hardened (see Docker.RunArgs).</summary>
public sealed class DockerBackend : IExecutionBackend
{
    public static readonly DockerBackend Instance = new();

    public string Id => "docker";
    public string Workspace => "/workspace";
    public string JobPath(string jobId) => $"/jobs/{jobId}";

    /// <summary>The machine, and whether its container has the desktop and Chrome on it, from the last Ensure.</summary>
    private (string MachineId, bool Desktop, bool Browser)? applied;

    public IComputerUse? Computer => applied is { Desktop: true } a ? computer ??= new ContainerComputer(a.MachineId) : null;
    private ContainerComputer? computer;

    public IBrowserUse? Browser => applied is { Browser: true } a ? browser ??= new ContainerBrowser(a.MachineId) : null;
    private ContainerBrowser? browser;

    public string? Desktop => applied is { Desktop: true } ? "container" : null;

    public async Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null)
    {
        if (progress is not null) await Docker.EnsureImage(config.Server, settings, progress);
        var restarted = await Docker.EnsureContainer(config, settings);
        if (applied?.MachineId != config.MachineId) { computer = null; browser = null; }
        applied = (config.MachineId, settings.Desktop, settings.ContainerBrowser);
        return restarted;
    }

    public async Task<bool> IsRunning(ConnectorConfig config) => (await Docker.Inspect(config.MachineId))?.Running == true;

    public Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command) =>
        Docker.Run(["exec", "-d", Docker.ContainerName(config.MachineId), "/opt/agentspace/msc", "jobrun", JobPath(jobId), cwd, command], TimeSpan.FromSeconds(30));

    public Task Signal(ConnectorConfig config, long pid, string signal) =>
        Docker.Run(["exec", Docker.ContainerName(config.MachineId), "kill", $"-{signal}", "--", $"-{pid}"], TimeSpan.FromSeconds(15));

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
            if (settings.Desktop)
            {
                var desktop = await Docker.Run(["exec", name, "sh", "-c", "test -S /tmp/.X11-unix/X1 && socat -u OPEN:/dev/null TCP:127.0.0.1:5900 && socat -u OPEN:/dev/null TCP:127.0.0.1:5901 && test -S /tmp/pulse/native"], TimeSpan.FromSeconds(15));
                checks.Add(desktop.Ok
                    ? Check.Ok("desktop", "Desktop", "The container's display, both VNC servers (control, view only) and the sound server are up")
                    : Check.Warn("desktop", "Desktop", "The desktop is on, but the container's display, a VNC server or the sound server isn't running.", "It starts again on the next computer action or remote desktop session; logs are in the container's /tmp/desktop."));
            }
            else if (settings.Browser)
                checks.Add(Check.Warn("browser", "Browser", "The browser is on, but it runs on the container's desktop, which is off.", "msc set desktop on"));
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
                checks.Add(Check.Warn("gpu", "GPU", "The GPU setting is on, but Docker on macOS can't pass a GPU into containers; the container runs without it.", "Turn GPU off for this computer on the space page."));
            else if (OperatingSystem.IsWindows())
                checks.Add(Check.Ok("gpu", "GPU", "Passed through by Docker Desktop (needs WSL 2 and an NVIDIA driver)"));
            else
                checks.Add(await Docker.HasNvidiaRuntime() switch
                {
                    true => Check.Ok("gpu", "GPU", "Docker has the NVIDIA runtime"),
                    false => Check.Warn("gpu", "GPU", "The GPU setting is on, but Docker has no NVIDIA runtime; the container runs without it.", "Install the NVIDIA Container Toolkit and restart the service, or turn GPU off on the space page."),
                    null => Check.Warn("gpu", "GPU", "Couldn't read Docker's runtimes."),
                });
        }
        return checks;
    }
}
