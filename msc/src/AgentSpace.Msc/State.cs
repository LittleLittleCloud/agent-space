using System.Text.Json;
using System.Text.Json.Serialization;

namespace AgentSpace.Msc;

/// <summary>
/// What the running connector (the service) is doing, written to ~/.agent-space/state.json every few
/// seconds so `status`, `doctor` and the TUI — separate processes — can show it.
/// </summary>
public sealed class ConnectorState
{
    [JsonPropertyName("pid")] public int Pid { get; set; }
    [JsonPropertyName("version")] public string Version { get; set; } = Versions.Connector;
    [JsonPropertyName("machineId")] public string MachineId { get; set; } = "";
    [JsonPropertyName("connected")] public bool Connected { get; set; }
    [JsonPropertyName("connectedSince")] public long? ConnectedSince { get; set; }
    [JsonPropertyName("lastDisconnect")] public string? LastDisconnect { get; set; }
    [JsonPropertyName("lastError")] public string? LastError { get; set; }
    [JsonPropertyName("backend")] public string Backend { get; set; } = Backends.Default;
    [JsonPropertyName("backendReady")] public bool BackendReady { get; set; }
    [JsonPropertyName("backendError")] public string? BackendError { get; set; }
    [JsonPropertyName("settings")] public MachineSettings? Settings { get; set; }
    [JsonPropertyName("pendingSettings")] public bool PendingSettings { get; set; }
    [JsonPropertyName("runningJobs")] public int RunningJobs { get; set; }
    /// <summary>What the space may use and the disk the machine takes, one line (Sizes.Describe).</summary>
    [JsonPropertyName("sizes")] public string? Sizes { get; set; }
    /// <summary>When the space last used computer or browser use (the TUI shows "being controlled").</summary>
    [JsonPropertyName("lastComputerUse")] public long? LastComputerUse { get; set; }
    [JsonPropertyName("lastBrowserUse")] public long? LastBrowserUse { get; set; }
    /// <summary>Remote desktop sessions open now (people watching the container's desktop).</summary>
    [JsonPropertyName("desktopViewers")] public int DesktopViewers { get; set; }
    [JsonPropertyName("updatedAt")] public long UpdatedAt { get; set; }

    /// <summary>Fresh means the connector wrote it in the last 15 seconds (it writes every 2).</summary>
    [JsonIgnore] public bool IsFresh => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - UpdatedAt < 15_000;

    public static ConnectorState? Load()
    {
        try
        {
            return JsonSerializer.Deserialize(File.ReadAllText(Paths.StateFile), ConnectorJson.Default.ConnectorState);
        }
        catch
        {
            return null;
        }
    }

    public void Save()
    {
        UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        try
        {
            var tmp = Paths.StateFile + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(this, ConnectorJson.Default.ConnectorState));
            File.Move(tmp, Paths.StateFile, overwrite: true);
        }
        catch
        {
            // Only for display.
        }
    }
}
