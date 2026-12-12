// The work container: built from the embedded image files, started hardened, recreated when its settings change.
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public sealed record ContainerInfo(bool Running, string Status, long StartedAt, string Image, string? ConfigHash);

public static class Docker
{
    private const string Repo = "agentspace-work";
    private static readonly string[] ImageFiles = ["Dockerfile", "setup.sh", "jobrun.py"];

    public static Task<ProcResult> Run(IEnumerable<string> args, TimeSpan? timeout = null, Action<string>? onLine = null) =>
        Proc.Run("docker", args, timeout, onLine);

    /// <summary>The Docker server version, or null when Docker is missing or not running.</summary>
    public static async Task<string?> ServerVersion()
    {
        var result = await Run(["version", "--format", "{{.Server.Version}}"], TimeSpan.FromSeconds(15));
        return result.Ok && result.Stdout.Length > 0 ? result.Stdout : null;
    }

    internal static byte[] ImageFile(string name)
    {
        using var stream = typeof(Docker).Assembly.GetManifestResourceStream($"image/{name}") ?? throw new InvalidOperationException($"image/{name} is not embedded");
        using var memory = new MemoryStream();
        stream.CopyTo(memory);
        return memory.ToArray();
    }

    /// <summary>Changes whenever the Dockerfile, the setup script or the job runner changes (same tag as the npx connector built).</summary>
    public static string ImageTag()
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var file in ImageFiles) hash.AppendData(ImageFile(file));
        return $"{Repo}:{Convert.ToHexStringLower(hash.GetHashAndReset())[..12]}";
    }

    public static async Task<bool> ImageExists(string tag) => (await Run(["image", "inspect", tag], TimeSpan.FromSeconds(15))).Ok;

    public static async Task<string> EnsureImage(Action<string>? progress = null)
    {
        var tag = ImageTag();
        if (await ImageExists(tag)) return tag;
        Log.Write($"building {tag} (first run takes a few minutes)");
        var context = Path.Combine(Paths.ImageCacheDir, tag.Split(':')[1]);
        Directory.CreateDirectory(context);
        foreach (var file in ImageFiles) File.WriteAllBytes(Path.Combine(context, file), ImageFile(file));
        var built = await Run(["build", "--progress", "plain", "-t", tag, "-f", Path.Combine(context, "Dockerfile"), context], TimeSpan.FromHours(1), progress);
        if (!built.Ok)
        {
            var tail = built.Stderr.Length > 2000 ? built.Stderr[^2000..] : built.Stderr;
            throw new UserError($"docker build failed: {tail}");
        }
        try { Directory.Delete(context, recursive: true); } catch { /* cache only */ }
        return tag;
    }

    public static string ContainerName(string machineId) => $"agentspace-{machineId[..Math.Min(8, machineId.Length)]}";

    internal static List<string> RunArgs(ConnectorConfig config, MachineSettings settings, string tag)
    {
        var name = ContainerName(config.MachineId);
        // Linux bind mounts keep host uids: run as the host user so files in the shared folder stay theirs.
        // Docker Desktop (macOS, Windows) maps ownership itself.
        var user = OperatingSystem.IsLinux() ? $"{Native.Uid}:{Native.Gid}" : "1000:1000";
        var memoryMb = Math.Max(1024, (long)(Native.TotalMemoryMb * 0.75));
        var cpus = Math.Max(1, Environment.ProcessorCount - 1);
        var args = new List<string>
        {
            "run", "-d", "--name", name, "--init", "--restart", "unless-stopped",
            "--user", user,
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
            "--tmpfs", "/tmp:rw,exec,size=8g",
            "-v", $"{Paths.WorkspaceDir(config.Name)}:/workspace",
            "-v", $"{Paths.JobsDir}:/jobs",
            "-v", $"{name}-home:/home/agent",
        };
        args.AddRange(Shares.Mounts(config.Shares));
        args.AddRange(["--pids-limit", "1024", "--memory", $"{memoryMb}m", "--cpus", cpus.ToString()]);
        if (!settings.Network) args.AddRange(["--network", "none"]);
        if (settings.Gpu) args.AddRange(["--gpus", "all", "--shm-size", "8g"]);
        args.AddRange(["--label", $"agentspace.machine={config.MachineId}", "--label", $"agentspace.config={ConfigHash(config, settings, tag)}", tag]);
        return args;
    }

    /// <summary>Same JSON and hash as the npx connector, so switching to this one doesn't recreate the container.</summary>
    internal static string ConfigHash(ConnectorConfig config, MachineSettings settings, string tag) =>
        ConfigHash(tag, Paths.WorkspaceDir(config.Name), settings, config.Shares);

    internal static string ConfigHash(string tag, string workspace, MachineSettings settings, IEnumerable<Share> shares)
    {
        var json = new StringBuilder("[");
        json.Append(JsString(tag)).Append(',').Append(JsString(workspace)).Append(',')
            .Append(settings.Network ? "true" : "false").Append(',').Append(settings.Gpu ? "true" : "false").Append(",[");
        json.AppendJoin(',', shares.Select(s => $"{{\"name\":{JsString(s.Name)},\"path\":{JsString(s.Path)},\"write\":{(s.Write ? "true" : "false")}}}"));
        json.Append("]]");
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json.ToString())))[..12];
    }

    /// <summary>A string as JavaScript's JSON.stringify writes it (System.Text.Json escapes more).</summary>
    internal static string JsString(string value)
    {
        var text = new StringBuilder("\"");
        foreach (var c in value)
        {
            text.Append(c switch
            {
                '"' => "\\\"",
                '\\' => "\\\\",
                '\b' => "\\b",
                '\f' => "\\f",
                '\n' => "\\n",
                '\r' => "\\r",
                '\t' => "\\t",
                < ' ' => $"\\u{(int)c:x4}",
                _ => c.ToString(),
            });
        }
        return text.Append('"').ToString();
    }

    public static async Task<ContainerInfo?> Inspect(string machineId)
    {
        var result = await Run(["inspect", ContainerName(machineId)], TimeSpan.FromSeconds(15));
        if (!result.Ok) return null;
        try
        {
            var info = JsonNode.Parse(result.Stdout)![0]!;
            var state = info["State"]!;
            var startedAt = DateTimeOffset.TryParse((string?)state["StartedAt"], out var started) ? started.ToUnixTimeMilliseconds() : 0;
            return new ContainerInfo(
                (bool?)state["Running"] ?? false,
                (string?)state["Status"] ?? "unknown",
                startedAt,
                (string?)info["Config"]?["Image"] ?? "",
                (string?)info["Config"]?["Labels"]?["agentspace.config"]);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>Makes sure the container runs with these settings. Returns whether it was (re)started, which ends any job in it.</summary>
    public static async Task<bool> EnsureContainer(ConnectorConfig config, MachineSettings settings)
    {
        if (await ServerVersion() is null) throw new UserError("Docker is not running on this computer");
        settings = await Effective(settings);
        var tag = await EnsureImage();
        var wanted = ConfigHash(config, settings, tag);
        var current = await Inspect(config.MachineId);
        var name = ContainerName(config.MachineId);
        if (current is not null && current.ConfigHash == wanted)
        {
            if (current.Running) return false;
            var started = await Run(["start", name]);
            if (!started.Ok) throw new UserError($"docker start failed: {started.Stderr}");
            return true;
        }
        if (current is not null) await Run(["rm", "-f", name]);
        Log.Write($"starting container {name} ({settings})");
        var created = await Run(RunArgs(config, settings, tag));
        if (!created.Ok) throw new UserError($"docker run failed: {created.Stderr}");
        return true;
    }

    public static Task RemoveContainer(string machineId) => Run(["rm", "-f", ContainerName(machineId)]);

    /// <summary>
    /// Whether --gpus can work here. Docker on macOS has no GPU passthrough at all; on Linux it needs NVIDIA's
    /// runtime (unknown counts as yes, so a failure still says why); Docker Desktop on Windows passes NVIDIA
    /// GPUs through WSL 2 without listing a runtime.
    /// </summary>
    public static async Task<bool> GpuUsable() =>
        !OperatingSystem.IsMacOS() && (OperatingSystem.IsWindows() || await HasNvidiaRuntime() != false);

    /// <summary>Why the GPU setting is not applied on this computer, or null when it is (or is off).</summary>
    public static string? GpuSkipped { get; private set; }

    /// <summary>
    /// The settings the container really gets: the space's GPU setting is dropped where --gpus can't work, so
    /// the container still starts (docker run would fail) and status and doctor say why.
    /// </summary>
    internal static async Task<MachineSettings> Effective(MachineSettings settings, Func<Task<bool>>? gpuUsable = null)
    {
        if (!settings.Gpu || await (gpuUsable ?? GpuUsable)())
        {
            GpuSkipped = null;
            return settings;
        }
        var reason = OperatingSystem.IsMacOS()
            ? "Docker on macOS can't pass a GPU into containers"
            : "Docker on this computer has no NVIDIA runtime";
        if (GpuSkipped != reason) Log.Write($"GPU is on for this computer in the space, but {reason}; the container runs without it");
        GpuSkipped = reason;
        var without = settings.Clone();
        without.Gpu = false;
        return without;
    }

    /// <summary>Whether Docker knows the NVIDIA runtime (needed for --gpus all).</summary>
    public static async Task<bool?> HasNvidiaRuntime()
    {
        var info = await Run(["info", "--format", "{{json .Runtimes}}"], TimeSpan.FromSeconds(15));
        return info.Ok ? info.Stdout.Contains("nvidia", StringComparison.OrdinalIgnoreCase) : null;
    }

    internal static string Sha(string text) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
}
