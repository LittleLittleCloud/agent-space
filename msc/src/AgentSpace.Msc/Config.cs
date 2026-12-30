// Where the connector keeps its state on the host, and its saved pairing.
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace AgentSpace.Msc;

public static class Versions
{
    /// <summary>msc's version (msc/VERSION), set at build time.</summary>
    public static readonly string Connector =
        typeof(Versions).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0.0.0-dev";

    /// <summary>Must match PROTOCOL_VERSION in src/spaces/machine/protocol.ts.</summary>
    public const int Protocol = 1;
}

/// <summary>
/// ~/.agent-space: what the computer shares (the installed binary, caches, logs, computer.json) and one folder per
/// instance under instances/ (its pairing in config.json, 0600, its switches, state and job files). Each instance is
/// one machine in a space; the process works for one instance at a time (Instance), the service runs one process
/// per instance.
/// </summary>
public static class Paths
{
    public static string UserHome => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    public static string Home => Environment.GetEnvironmentVariable("AGENT_SPACE_HOME") is { Length: > 0 } h ? h : Path.Combine(UserHome, ".agent-space");

    /// <summary>The instance this process works for: AGENT_SPACE_INSTANCE (the service's child processes), -i, or the only one.</summary>
    public static string? Instance { get; set; } = Environment.GetEnvironmentVariable("AGENT_SPACE_INSTANCE") is { Length: > 0 } i ? i : null;

    public static string InstancesDir => Path.Combine(Home, "instances");
    public static string InstanceDir(string name) => Path.Combine(InstancesDir, name);
    /// <summary>The current instance's folder; before one is chosen (nothing paired yet), the root, where nothing is read.</summary>
    public static string Current => Instance is { } name ? InstanceDir(name) : Home;
    /// <summary>The stable id of this computer, shared by its instances (computer.json).</summary>
    public static string ComputerFile => Path.Combine(Home, "computer.json");

    public static string ConfigFile => Path.Combine(Current, "config.json");
    /// <summary>Before msc 0.27 the one pairing was here; Instances.Migrate moves it into instances/.</summary>
    public static string LegacyConfigFile => Path.Combine(Home, "config.json");
    public static string BinDir => Path.Combine(Home, "bin");
    public static string InstalledBinary => Path.Combine(BinDir, OperatingSystem.IsWindows() ? "msc.exe" : "msc");
    /// <summary>Where the npx connector used to be copied; removed when the native one installs.</summary>
    public static string LegacyInstallDir => Path.Combine(Home, "connector");
    public static string JobsDir => Path.Combine(Current, "jobs");
    public static string LogDir => Path.Combine(Home, "logs");
    public static string LogFile => Path.Combine(LogDir, "connector.log");
    /// <summary>Written by the running connector every few seconds; read by status, doctor and the TUI.</summary>
    public static string StateFile => Path.Combine(Current, "state.json");
    /// <summary>The instance's switches in host mode (shell, computer, browser).</summary>
    public static string LocalFile => Path.Combine(Current, "local.json");
    /// <summary>The running service's process id and version (Service.SaveRunning).</summary>
    public static string ServiceFile => Path.Combine(Home, "service.txt");
    public static string PidFile => Path.Combine(Home, "connector.pid");
    public static string ImageCacheDir => Path.Combine(Home, "image");
    /// <summary>Downloads kept between runs: the Linux msc that goes into the work image.</summary>
    public static string CacheDir => Path.Combine(Home, "cache");
    /// <summary>Chrome for the container's browser (one folder per version), mounted read-only into the container.</summary>
    public static string ChromeDir => Path.Combine(CacheDir, "chrome");

    /// <summary>The machine's shared folder, mounted at /workspace in the container.</summary>
    public static string WorkspaceDir(string name)
    {
        var chars = name.Select(c => "\\/:*?\"<>|".Contains(c) || c < 0x20 ? '-' : c).ToArray();
        var safe = new string(chars).Trim();
        return Path.Combine(UserHome, "AgentSpace", safe.Length > 0 ? safe : "machine");
    }
}

/// <summary>Where a computer's work happens: inside its work container (the default) or directly on the computer.</summary>
public static class Modes
{
    /// <summary>Commands, the mouse, keyboard and screen, and the browser are all inside the work container (Docker).</summary>
    public const string Container = "container";
    /// <summary>Directly on the computer (for a VM or a dedicated computer): each of shell, computer and browser is turned on separately.</summary>
    public const string Host = "host";

    /// <summary>The mode a name means ("docker" is accepted for container), or null.</summary>
    public static string? Parse(string? name) => name?.ToLowerInvariant() switch
    {
        "container" or "docker" => Container,
        "host" => Host,
        _ => null,
    };
}

/// <summary>Changes to the computer's own settings (config.json, and local.json for host mode's switches); the connector picks them up.</summary>
public static class Settings
{
    /// <summary>The container's network or GPU. Only in container mode.</summary>
    public static void Set(ConnectorConfig config, string name, bool value)
    {
        if (MachineSettings.Chosen(config).Mode != Modes.Container)
            throw new UserError($"{(name == "gpu" ? "GPU" : "Network")} is a setting of the work container, and this computer is in host mode. Switch with: msc set mode container");
        var saved = ConfigStore.Load() ?? config;
        var settings = (saved.Settings ?? new MachineSettings()).Clone();
        if (name == "gpu") { settings.Gpu = value; settings.GpuShared = null; }
        else settings.Network = value;
        saved.Settings = settings;
        ConfigStore.Save(saved);
    }

    /// <summary>
    /// The GPU: on, off or shared. Containers that all see the GPU share its memory with nothing keeping them apart
    /// (one fills it, the others run out), so on is for one instance at a time; shared turns it on knowingly
    /// alongside others.
    /// </summary>
    public static void SetGpu(ConnectorConfig config, string value)
    {
        if (value == "off") { Set(config, "gpu", false); return; }
        var shared = value == "shared";
        var users = Instances.Others(Paths.Instance ?? "").Where(i => !i.IsHost && i.Config.Settings?.Gpu == true).ToList();
        if (shared && users.FirstOrDefault(u => u.Config.Settings?.GpuShared != true) is { } owner)
            throw new UserError($"The GPU is on for {owner.Name} on this computer, which didn't choose to share it. Share it there first (msc set gpu shared -i {owner.Name}), or turn it off there.");
        if (!shared && users.Count > 0)
            throw new UserError($"The GPU is on for {string.Join(", ", users.Select(u => u.Name))} on this computer. Containers that share a GPU share its memory with nothing keeping them apart, so it's on for one at a time. Turn it off there (msc set gpu off -i {users[0].Name}), or share it knowingly: msc set gpu shared");
        Set(config, "gpu", true);
        if (!shared) return;
        var saved = ConfigStore.Load() ?? config;
        var settings = (saved.Settings ?? new MachineSettings()).Clone();
        settings.GpuShared = true;
        saved.Settings = settings;
        ConfigStore.Save(saved);
    }

    /// <summary>The container's memory (MB) or CPUs; null = automatic. Only in container mode.</summary>
    public static void SetLimit(ConnectorConfig config, string name, long? value)
    {
        if (MachineSettings.Chosen(config).Mode != Modes.Container)
            throw new UserError($"{(name == "cpus" ? "CPUs" : "Memory")} is a limit of the work container, and this computer is in host mode, which uses the whole computer.");
        var saved = ConfigStore.Load() ?? config;
        var settings = (saved.Settings ?? new MachineSettings()).Clone();
        if (name == "cpus") settings.Cpus = value is null ? null : (int)value;
        else settings.MemoryMb = value;
        saved.Settings = settings;
        ConfigStore.Save(saved);
    }

    /// <summary>
    /// Switches between container and host mode. Every switch of host mode (shell, computer, browser) turns off, so
    /// nothing allowed in one mode carries over to the other: host mode acts on the real computer.
    /// </summary>
    public static bool SetMode(ConnectorConfig config, string mode)
    {
        var saved = ConfigStore.Load() ?? config;
        var current = MachineSettings.Chosen(saved).Mode;
        foreach (var kind in Grants.Kinds) Grants.Set(kind, null);
        if (current == mode) return false;
        var settings = (saved.Settings ?? new MachineSettings()).Clone();
        settings.Mode = mode;
        saved.Settings = settings;
        ConfigStore.Save(saved);
        return true;
    }

    /// <summary>
    /// Settings from before modes (msc 0.23 and earlier) get one once: host when commands ran directly (msc allow
    /// shell, as it was), container otherwise. In container mode the host's computer and browser grants no longer apply (the
    /// container has its own), so they are dropped rather than coming back if the computer switches to host mode.
    /// </summary>
    internal static string Migrate(ConnectorConfig config, MachineSettings saved)
    {
        var mode = Grants.Active(Grants.Shell, config.MachineId) is not null ? Modes.Host : Modes.Container;
        if (mode == Modes.Container)
        {
            var dropped = new[] { Grants.Computer, Grants.Browser, Grants.Shell }.Where(k => Grants.Get(k) is not null).ToList();
            foreach (var kind in dropped) Grants.Set(kind, null);
            if (dropped.Count > 0)
                Log.Write($"container mode: the container has its own desktop and browser now, so this computer's own {string.Join(" and ", dropped)} permission is off (msc set mode host to use this computer itself)");
        }
        var settings = saved.Clone();
        settings.Mode = mode;
        settings.LegacyDesktop = null;
        settings.LegacyBrowser = null;
        try
        {
            var file = ConfigStore.Load();
            if (file is not null && file.Settings?.Mode is null)
            {
                file.Settings = settings;
                ConfigStore.Save(file);
            }
        }
        catch (Exception error)
        {
            Log.Write($"couldn't save the mode: {error.Message}");
        }
        return mode;
    }
}

public sealed class MachineSettings
{
    /// <summary>container or host (Modes); null in settings from before modes, until Chosen migrates them.</summary>
    [JsonPropertyName("mode")] public string? Mode { get; set; }
    [JsonPropertyName("network")] public bool Network { get; set; } = true;
    [JsonPropertyName("gpu")] public bool Gpu { get; set; }
    /// <summary>The GPU on, knowingly alongside other instances (msc set gpu shared): their memory isn't kept apart.</summary>
    [JsonPropertyName("gpuShared")] public bool? GpuShared { get; set; }
    /// <summary>The container's memory in MB and CPUs (msc set memory|cpus); null = automatic (Sizes).</summary>
    [JsonPropertyName("memoryMb")] public long? MemoryMb { get; set; }
    [JsonPropertyName("cpus")] public int? Cpus { get; set; }
    /// <summary>From before modes (msc 0.23): read once by the migration, then dropped.</summary>
    [JsonPropertyName("desktop")] public bool? LegacyDesktop { get; set; }
    [JsonPropertyName("browser")] public bool? LegacyBrowser { get; set; }

    [JsonIgnore] public bool IsHost => Mode == Modes.Host;
    /// <summary>The backend that runs commands: docker in container mode, host in host mode.</summary>
    [JsonIgnore] public string BackendId => IsHost ? HostBackend.Name : Backends.Default;

    public MachineSettings Clone() => new() { Mode = Mode, Network = Network, Gpu = Gpu, GpuShared = GpuShared, MemoryMb = MemoryMb, Cpus = Cpus, LegacyDesktop = LegacyDesktop, LegacyBrowser = LegacyBrowser };
    public bool SameAs(MachineSettings other) => BackendId == other.BackendId && (IsHost || (Network == other.Network && Gpu == other.Gpu && MemoryMb == other.MemoryMb && Cpus == other.Cpus));
    public override string ToString() => IsHost ? "host" : $"container, network {(Network ? "on" : "off")}, gpu {(Gpu ? GpuShared == true ? "shared" : "on" : "off")}";

    /// <summary>
    /// What this computer runs with, chosen only here: the mode, and in container mode the network and GPU
    /// (config.json, msc set). The space shows these and never changes them.
    /// </summary>
    public static MachineSettings Chosen(ConnectorConfig config)
    {
        var saved = (ConfigStore.Load() ?? config).Settings ?? new MachineSettings();
        return new MachineSettings
        {
            Mode = Modes.Parse(saved.Mode) ?? Settings.Migrate(config, saved),
            Network = saved.Network,
            Gpu = saved.Gpu,
            GpuShared = saved.GpuShared,
            MemoryMb = saved.MemoryMb,
            Cpus = saved.Cpus,
        };
    }
}

public sealed class Share
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("path")] public string Path { get; set; } = "";
    [JsonPropertyName("write")] public bool Write { get; set; }
}

/// <summary>config.json. The same file the npx connector wrote, so existing pairings keep working.</summary>
public sealed class ConnectorConfig
{
    [JsonPropertyName("server")] public string Server { get; set; } = "";
    [JsonPropertyName("machineId")] public string MachineId { get; set; } = "";
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("secret")] public string Secret { get; set; } = "";
    [JsonPropertyName("pairedAt")] public string? PairedAt { get; set; }
    [JsonPropertyName("settings")] public MachineSettings? Settings { get; set; }
    [JsonPropertyName("shares")] public List<Share> Shares { get; set; } = [];
    [JsonPropertyName("removed")] public bool? Removed { get; set; }
    /// <summary>Fields this version doesn't know are kept as they are.</summary>
    [JsonExtensionData] public Dictionary<string, JsonElement>? Extra { get; set; }

    public bool IsPaired => !string.IsNullOrEmpty(Secret);
    public bool IsRemoved => Removed == true;
}

public static class ConfigStore
{
    public static ConnectorConfig? Load() => LoadFrom(Paths.ConfigFile);

    public static ConnectorConfig? LoadFrom(string file)
    {
        try
        {
            return JsonSerializer.Deserialize(File.ReadAllText(file), ConnectorJson.Default.ConnectorConfig);
        }
        catch
        {
            return null;
        }
    }

    public static ConnectorConfig RequirePaired()
    {
        var config = Load();
        if (config is not { IsPaired: true })
            throw new UserError(Paths.Instance is null && Instances.List().Count > 1
                ? $"This computer has several instances ({string.Join(", ", Instances.List().Select(i => i.Name))}); say which with -i <name>."
                : $"Not paired: run \"msc pair --server <url>\" first ({Paths.ConfigFile}).");
        return config;
    }

    public static void Save(ConnectorConfig config)
    {
        Directory.CreateDirectory(Paths.Home);
        Native.Chmod(Paths.Home, 0b111_000_000);
        Directory.CreateDirectory(Paths.Current);
        Native.Chmod(Paths.Current, 0b111_000_000);
        var tmp = Paths.ConfigFile + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(config, ConnectorJson.Default.ConnectorConfig));
        Native.Chmod(tmp, 0b110_000_000);
        File.Move(tmp, Paths.ConfigFile, overwrite: true);
    }

    public static void EnsureDirs(ConnectorConfig config)
    {
        foreach (var dir in new[] { Paths.Home, Paths.Current, Paths.JobsDir, Paths.LogDir })
        {
            Directory.CreateDirectory(dir);
        }
        Native.Chmod(Paths.Home, 0b111_000_000);
        Native.Chmod(Paths.Current, 0b111_000_000);
        // The container writes job files here, possibly as another uid (Docker Desktop maps it).
        Native.Chmod(Paths.JobsDir, 0b111_111_111);
        Directory.CreateDirectory(Paths.WorkspaceDir(config.Name));
    }
}

public static class HostFacts
{
    public static string OsName
    {
        get
        {
            var family = OperatingSystem.IsMacOS() ? "macOS" : OperatingSystem.IsWindows() ? "Windows" : OperatingSystem.IsLinux() ? "Linux" : RuntimeInformation.OSDescription;
            var text = $"{family} {Environment.OSVersion.Version}";
            return text.Length > 120 ? text[..120] : text;
        }
    }

    public static string Arch => RuntimeInformation.OSArchitecture.ToString().ToLowerInvariant();

    public static string Platform => OperatingSystem.IsMacOS() ? "darwin" : OperatingSystem.IsWindows() ? "win32" : OperatingSystem.IsLinux() ? "linux" : "other";

    /// <summary>What the server stores about this computer; `config` adds the folder and shares.</summary>
    public static JsonObject Info(ConnectorConfig? config)
    {
        var host = Environment.MachineName;
        var info = new JsonObject
        {
            ["hostname"] = host.Length > 120 ? host[..120] : host,
            ["os"] = OsName,
            ["arch"] = Arch,
            ["connectorVersion"] = Versions.Connector,
            ["protocol"] = Versions.Protocol,
            ["backends"] = new JsonArray(Backends.Supported.Select(b => (JsonNode)b).ToArray()),
        };
        if (config is not null)
        {
            // Machines on the same computer: the server hashes this again with the space, so it only matches there.
            try { info["computerKey"] = Instances.ComputerKey(config.Server); } catch { /* no ~/.agent-space to write to */ }
            info["workspace"] = Paths.WorkspaceDir(config.Name);
            info["shares"] = new JsonArray(config.Shares.Select(s => (JsonNode)new JsonObject { ["name"] = s.Name, ["write"] = s.Write }).ToArray());
        }
        return info;
    }
}

/// <summary>An error whose message is meant for the person at the computer, shown without a stack trace.</summary>
public sealed class UserError(string message) : Exception(message);

[JsonSourceGenerationOptions(WriteIndented = true, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(ConnectorConfig))]
[JsonSerializable(typeof(ConnectorState))]
internal partial class ConnectorJson : JsonSerializerContext;
