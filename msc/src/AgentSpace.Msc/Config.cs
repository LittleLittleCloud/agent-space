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

/// <summary>~/.agent-space: config.json (the machine secret, 0600), the installed binary, job files, logs.</summary>
public static class Paths
{
    public static string UserHome => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    public static string Home => Environment.GetEnvironmentVariable("AGENT_SPACE_HOME") is { Length: > 0 } h ? h : Path.Combine(UserHome, ".agent-space");
    public static string ConfigFile => Path.Combine(Home, "config.json");
    public static string BinDir => Path.Combine(Home, "bin");
    public static string InstalledBinary => Path.Combine(BinDir, OperatingSystem.IsWindows() ? "msc.exe" : "msc");
    /// <summary>Where the npx connector used to be copied; removed when the native one installs.</summary>
    public static string LegacyInstallDir => Path.Combine(Home, "connector");
    public static string JobsDir => Path.Combine(Home, "jobs");
    public static string LogDir => Path.Combine(Home, "logs");
    public static string LogFile => Path.Combine(LogDir, "connector.log");
    /// <summary>Written by the running connector every few seconds; read by status, doctor and the TUI.</summary>
    public static string StateFile => Path.Combine(Home, "state.json");
    public static string PidFile => Path.Combine(Home, "connector.pid");
    public static string ImageCacheDir => Path.Combine(Home, "image");
    /// <summary>Downloads kept between runs: the Linux msc that goes into the work image.</summary>
    public static string CacheDir => Path.Combine(Home, "cache");

    /// <summary>The machine's shared folder, mounted at /workspace in the container.</summary>
    public static string WorkspaceDir(string name)
    {
        var chars = name.Select(c => "\\/:*?\"<>|".Contains(c) || c < 0x20 ? '-' : c).ToArray();
        var safe = new string(chars).Trim();
        return Path.Combine(UserHome, "AgentSpace", safe.Length > 0 ? safe : "machine");
    }
}

/// <summary>Changes to the computer's own settings (config.json); the connector picks them up.</summary>
public static class Settings
{
    public static void Set(ConnectorConfig config, string name, bool value)
    {
        var saved = ConfigStore.Load() ?? config;
        var settings = (saved.Settings ?? new MachineSettings()).Clone();
        switch (name)
        {
            case "gpu": settings.Gpu = value; break;
            case "desktop": settings.Desktop = value; break;
            case "browser": settings.Browser = value; break;
            default: settings.Network = value; break;
        }
        settings.Backend = null; // where commands run follows msc allow shell, not this file
        saved.Settings = settings;
        ConfigStore.Save(saved);
    }
}

public sealed class MachineSettings
{
    [JsonPropertyName("network")] public bool Network { get; set; } = true;
    [JsonPropertyName("gpu")] public bool Gpu { get; set; }
    /// <summary>Where commands run (see Backends); null means docker.</summary>
    [JsonPropertyName("backend")] public string? Backend { get; set; }
    /// <summary>A desktop in the work container (Xvnc, jwm, x11vnc, PulseAudio), for computer use and the remote desktop. Docker backend only.</summary>
    [JsonPropertyName("desktop")] public bool Desktop { get; set; }
    /// <summary>Chrome on the container's desktop, for the browser tool (msc set browser on). Needs the desktop.</summary>
    [JsonPropertyName("browser")] public bool Browser { get; set; }

    /// <summary>Whether the container runs Chrome: the browser setting counts only with the desktop on.</summary>
    [JsonIgnore] public bool ContainerBrowser => Desktop && Browser;

    public string BackendId => Backend ?? Backends.Default;
    public MachineSettings Clone() => new() { Network = Network, Gpu = Gpu, Backend = Backend, Desktop = Desktop, Browser = Browser };
    public bool SameAs(MachineSettings other) => Network == other.Network && Gpu == other.Gpu && BackendId == other.BackendId && Desktop == other.Desktop && ContainerBrowser == other.ContainerBrowser;
    public override string ToString() => $"{BackendId}, network {(Network ? "on" : "off")}, gpu {(Gpu ? "on" : "off")}{(Desktop ? ", desktop" : "")}{(ContainerBrowser ? ", browser" : "")}";

    /// <summary>
    /// What this computer runs with, chosen only here: network and GPU from config.json (msc set), and where
    /// commands run from the shell grant (msc allow shell: directly on the computer; otherwise the container).
    /// The space shows these and never changes them.
    /// </summary>
    public static MachineSettings Chosen(ConnectorConfig config)
    {
        var saved = (ConfigStore.Load() ?? config).Settings ?? new MachineSettings();
        return new MachineSettings
        {
            Network = saved.Network,
            Gpu = saved.Gpu,
            Desktop = saved.Desktop,
            Browser = saved.Browser,
            Backend = Grants.Active(Grants.Shell, config.MachineId) is null ? null : HostBackend.Name,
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
    public static ConnectorConfig? Load()
    {
        try
        {
            return JsonSerializer.Deserialize(File.ReadAllText(Paths.ConfigFile), ConnectorJson.Default.ConnectorConfig);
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
            throw new UserError($"Not paired: run \"msc pair --server <url>\" first ({Paths.ConfigFile}).");
        return config;
    }

    public static void Save(ConnectorConfig config)
    {
        Directory.CreateDirectory(Paths.Home);
        Native.Chmod(Paths.Home, 0b111_000_000);
        var tmp = Paths.ConfigFile + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(config, ConnectorJson.Default.ConnectorConfig));
        Native.Chmod(tmp, 0b110_000_000);
        File.Move(tmp, Paths.ConfigFile, overwrite: true);
    }

    public static void EnsureDirs(ConnectorConfig config)
    {
        foreach (var dir in new[] { Paths.Home, Paths.JobsDir, Paths.LogDir })
        {
            Directory.CreateDirectory(dir);
        }
        Native.Chmod(Paths.Home, 0b111_000_000);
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
