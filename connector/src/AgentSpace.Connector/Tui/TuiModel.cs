namespace AgentSpace.Connector.Tui;

/// <summary>What the TUI shows, re-read every couple of seconds: the TUI is a separate process from the service.</summary>
public sealed class TuiModel
{
    public ConnectorConfig? Config { get; private set; }
    public ConnectorState? State { get; private set; }
    public ServiceState? Service { get; private set; }
    public List<System.Text.Json.Nodes.JsonObject> Jobs { get; private set; } = [];
    public string? Message { get; set; }
    /// <summary>The server's connector version when it is newer than this one; checked at start and every 6 hours.</summary>
    public UpdateInfo? Update { get; private set; }
    private long updateCheckedAt;
    public bool MessageIsError { get; set; }
    private long serviceCheckedAt;

    public bool Paired => Config is { IsPaired: true, IsRemoved: false };

    public async Task Refresh(bool force = false)
    {
        Config = ConfigStore.Load();
        State = ConnectorState.Load();
        if (State is not null && State.MachineId != Config?.MachineId) State = null;
        Jobs = Connector.Jobs.Running();
        if (Config?.Server is { Length: > 0 } server && Connector.Jobs.Now - updateCheckedAt > 6 * 3_600_000L)
        {
            updateCheckedAt = Connector.Jobs.Now;
            _ = Task.Run(async () => Update = await Updates.Check(server));
        }
        // launchctl/systemctl are processes; don't spawn them every tick.
        if (force || Connector.Jobs.Now - serviceCheckedAt > 5000)
        {
            serviceCheckedAt = Connector.Jobs.Now;
            Service = await Connector.Service.Status();
        }
    }

    /// <summary>After an update the running TUI is the old program: say so instead of offering it again.</summary>
    public void Updated() => Update = null;

    public void Say(string message, bool error = false)
    {
        Message = message;
        MessageIsError = error;
    }

    /// <summary>One line on how the machine is doing, for the header.</summary>
    public (string Text, Spectre.Console.Color Color) Headline()
    {
        if (Config is null || !Config.IsPaired) return ("not paired", Spectre.Console.Color.Grey);
        if (Config.IsRemoved) return ($"{Config.Name}: removed from its space", Spectre.Console.Color.Red);
        if (State is { IsFresh: true, Connected: true }) return ($"● {Config.Name} online", Spectre.Console.Color.Green);
        if (State is { IsFresh: true }) return ($"● {Config.Name} connecting…", Spectre.Console.Color.Yellow);
        return ($"● {Config.Name} offline (connector not running)", Spectre.Console.Color.Red);
    }
}
