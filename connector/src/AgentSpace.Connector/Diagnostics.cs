// Checks behind `msc doctor`, the TUI's Doctor tab and the `diagnose` method the
// space calls (the diagnose MCP tool). Each check says what it found and, when it isn't fine, what to do.
using System.Diagnostics;
using System.Net.Http.Headers;
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public enum CheckStatus { Ok, Warn, Fail }

public sealed record Check(string Id, string Title, CheckStatus Status, string Detail, string? Hint = null)
{
    public static Check Ok(string id, string title, string detail) => new(id, title, CheckStatus.Ok, detail);
    public static Check Warn(string id, string title, string detail, string? hint = null) => new(id, title, CheckStatus.Warn, detail, hint);
    public static Check Fail(string id, string title, string detail, string? hint = null) => new(id, title, CheckStatus.Fail, detail, hint);

    public string Icon => Status switch { CheckStatus.Ok => "✓", CheckStatus.Warn => "!", _ => "✗" };

    public JsonObject ToJson() => new()
    {
        ["id"] = Id,
        ["title"] = Title,
        ["status"] = Status.ToString().ToLowerInvariant(),
        ["detail"] = Detail,
        ["hint"] = Hint,
    };
}

public static class Diagnostics
{
    /// <summary>Who's asking: the person at the computer, or the space through the connection (which is evidently up).</summary>
    public enum Caller { Local, Remote }

    public static async Task<List<Check>> Run(Caller caller = Caller.Local, Action<Check>? onCheck = null)
    {
        var checks = new List<Check>();
        void Add(Check check)
        {
            checks.Add(check);
            onCheck?.Invoke(check);
        }

        Add(Check.Ok("version", "Connector", $"{Versions.Connector} on {HostFacts.OsName} {HostFacts.Arch}"));

        var config = ConfigStore.Load();
        if (config is null)
        {
            Add(Check.Fail("pairing", "Pairing", $"Not paired ({Paths.ConfigFile} is missing).", "Run: msc pair --server <url>"));
            return checks;
        }
        if (!config.IsPaired)
        {
            Add(Check.Fail("pairing", "Pairing", "config.json has no machine secret.", "Pair again: msc pair --server <url>"));
            return checks;
        }
        if (config.IsRemoved)
        {
            Add(Check.Fail("pairing", "Pairing", $"\"{config.Name}\" was removed from its space.", "Pair it again with a new code."));
            return checks;
        }
        Add(Check.Ok("pairing", "Pairing", $"\"{config.Name}\" ({config.MachineId[..Math.Min(8, config.MachineId.Length)]}) on {config.Server}"));
        if (Native.UnixMode(Paths.ConfigFile) is int mode && (mode & 0b000_111_111) != 0)
            Add(Check.Warn("config-mode", "Secret file", $"{Paths.ConfigFile} is readable by other users.", $"Run: chmod 600 {Paths.ConfigFile}"));

        var settings = config.Settings ?? new MachineSettings();
        Add(FolderCheck(config));
        foreach (var share in config.Shares)
        {
            if (!Directory.Exists(share.Path))
                Add(Check.Warn($"share-{share.Name}", $"Share {share.Name}", $"{share.Path} no longer exists.", $"Run: msc unshare {share.Name}"));
        }
        Add(DiskCheck());

        IExecutionBackend? backend = null;
        try
        {
            backend = Backends.For(settings);
        }
        catch (JobError error)
        {
            Add(Check.Fail("backend", "Backend", error.Message));
        }
        if (backend is not null)
        {
            foreach (var check in await backend.Diagnose(config, settings)) Add(check);
            foreach (var check in await Capabilities.Diagnose(backend, config)) Add(check);
        }

        if (caller == Caller.Local)
        {
            var service = await Service.Status();
            Add(service switch
            {
                { Installed: false } => Check.Warn("service", "Service", $"No {service.Kind} service is installed, so nothing connects at login.", "Run: msc install"),
                { Running: false } => Check.Fail("service", "Service", $"{service.Kind}: {service.Detail}.", "Run: msc install (reinstalls and starts it), then check the log."),
                _ when service.Detail.Contains("npx") => Check.Warn("service", "Service", $"{service.Kind}: {service.Detail}", "Run: msc install"),
                _ => Check.Ok("service", "Service", $"{service.Kind}: {service.Detail}"),
            });
            Add(ConnectionCheck(config));
        }

        foreach (var check in await ServerChecks(config)) Add(check);
        Add(LogCheck());
        return checks;
    }

    private static Check FolderCheck(ConnectorConfig config)
    {
        var workspace = Paths.WorkspaceDir(config.Name);
        try
        {
            Directory.CreateDirectory(workspace);
            var probe = Path.Combine(workspace, $".agentspace-probe-{Environment.ProcessId}");
            File.WriteAllText(probe, "");
            File.Delete(probe);
            Directory.CreateDirectory(Paths.JobsDir);
            return Check.Ok("folders", "Shared folder", workspace);
        }
        catch (Exception error)
        {
            return Check.Fail("folders", "Shared folder", $"{workspace} isn't writable: {error.Message}", "Fix the folder's permissions or free some space.");
        }
    }

    private static Check DiskCheck()
    {
        try
        {
            var drive = new DriveInfo(Path.GetPathRoot(Paths.UserHome)!);
            var freeGb = drive.AvailableFreeSpace / 1_073_741_824.0;
            return freeGb < 2
                ? Check.Fail("disk", "Disk space", $"{freeGb:0.0} GB free on {drive.Name}.", "Free some space: builds and the work image need several GB.")
                : freeGb < 10
                    ? Check.Warn("disk", "Disk space", $"{freeGb:0.0} GB free on {drive.Name}.", "Large installs (e.g. PyTorch) may run out of space.")
                    : Check.Ok("disk", "Disk space", $"{freeGb:0} GB free on {drive.Name}");
        }
        catch (Exception error)
        {
            return Check.Warn("disk", "Disk space", $"Couldn't read free space: {error.Message}");
        }
    }

    private static Check ConnectionCheck(ConnectorConfig config)
    {
        var state = ConnectorState.Load();
        if (state is null || state.MachineId != config.MachineId)
            return Check.Warn("connection", "Connection", "The connector hasn't reported yet (no state file).", "Start it: msc install, or run it in the foreground: msc run");
        if (!state.IsFresh)
            return Check.Fail("connection", "Connection", $"The connector stopped reporting {Ago(state.UpdatedAt)}.", "It isn't running. Restart the service: msc install");
        if (state.Version != Versions.Connector)
            return Check.Warn("connection", "Connection", $"The running connector is {state.Version}, this one is {Versions.Connector}.", "Restart it to use this version: msc install");
        if (!state.Connected)
            return Check.Fail("connection", "Connection", $"Running but not connected: {state.LastError ?? state.LastDisconnect ?? "connecting"}.", "Check the server checks below and the log.");
        return Check.Ok("connection", "Connection", $"Connected since {DateTimeOffset.FromUnixTimeMilliseconds(state.ConnectedSince ?? state.UpdatedAt).LocalDateTime:g}");
    }

    private static async Task<List<Check>> ServerChecks(ConnectorConfig config)
    {
        var checks = new List<Check>();
        using var http = Http.Client(TimeSpan.FromSeconds(10));
        var watch = Stopwatch.StartNew();
        HttpResponseMessage health;
        try
        {
            health = await http.GetAsync($"{config.Server}/health");
        }
        catch (Exception error)
        {
            checks.Add(Check.Fail("server", "Server", $"Can't reach {config.Server}: {error.GetBaseException().Message}", "Check the internet connection, a proxy or a firewall."));
            return checks;
        }
        checks.Add(health.IsSuccessStatusCode
            ? Check.Ok("server", "Server", $"{config.Server} answers ({watch.ElapsedMilliseconds} ms)")
            : Check.Fail("server", "Server", $"{config.Server}/health answered HTTP {(int)health.StatusCode}."));

        var update = await Updates.Check(config.Server);
        if (update.Available)
            checks.Add(Check.Warn("update", "Update", $"msc {update.Latest} is available (this is {update.Current}).", "Run: msc update (or choose Update in the msc terminal UI)."));
        else if (update.Latest is not null)
            checks.Add(Check.Ok("update", "Update", $"Up to date with the server ({update.Latest})"));

        if (health.Headers.Date is DateTimeOffset date)
        {
            var skew = Math.Abs((DateTimeOffset.UtcNow - date).TotalSeconds);
            if (skew > 300) checks.Add(Check.Warn("clock", "Clock", $"This computer's clock is {skew / 60:0} minutes off.", "Turn on automatic date and time."));
        }

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{config.Server}/machines/{config.MachineId}/check");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", config.Secret);
            using var response = await http.SendAsync(request);
            var body = JsonNode.Parse(await response.Content.ReadAsStringAsync());
            checks.Add((int)response.StatusCode switch
            {
                200 => Check.Ok("auth", "Machine secret", $"Accepted for \"{(string?)body?["name"] ?? config.Name}\""),
                401 => Check.Fail("auth", "Machine secret", (string?)body?["error"]?["message"] ?? "The server doesn't accept this machine's secret.", "The machine was removed or paired elsewhere. Pair again: msc pair --server <url>"),
                404 => Check.Warn("auth", "Machine secret", "This server can't check the secret (older version)."),
                var code => Check.Warn("auth", "Machine secret", $"HTTP {code}"),
            });
        }
        catch (Exception error)
        {
            checks.Add(Check.Warn("auth", "Machine secret", $"Couldn't check: {error.GetBaseException().Message}"));
        }
        return checks;
    }

    private static Check LogCheck()
    {
        var lines = Log.Tail(200);
        var errors = lines.Where(l => l.Contains("failed", StringComparison.OrdinalIgnoreCase) || l.Contains("error", StringComparison.OrdinalIgnoreCase)).ToList();
        return errors.Count == 0
            ? Check.Ok("log", "Log", lines.Count == 0 ? "No log yet." : "No recent errors")
            : Check.Warn("log", "Log", $"{errors.Count} recent error lines; last: {errors[^1]}", $"Full log: {Paths.LogFile}");
    }

    internal static string Ago(long ms)
    {
        var span = DateTimeOffset.UtcNow - DateTimeOffset.FromUnixTimeMilliseconds(ms);
        return span.TotalMinutes < 1 ? $"{span.TotalSeconds:0} s ago" : span.TotalHours < 1 ? $"{span.TotalMinutes:0} min ago" : span.TotalDays < 1 ? $"{span.TotalHours:0} h ago" : $"{span.TotalDays:0} d ago";
    }

    /// <summary>The answer to the space's `diagnose` call.</summary>
    public static async Task<JsonObject> Remote()
    {
        var checks = await Run(Caller.Remote);
        return new JsonObject
        {
            ["connectorVersion"] = Versions.Connector,
            ["host"] = HostFacts.Info(null),
            ["summary"] = Summary(checks),
            ["checks"] = new JsonArray(checks.Select(c => (JsonNode)c.ToJson()).ToArray()),
            ["log"] = new JsonArray(Log.Tail(40).Select(l => (JsonNode)l).ToArray()),
        };
    }

    public static string Summary(IReadOnlyCollection<Check> checks)
    {
        var fails = checks.Count(c => c.Status == CheckStatus.Fail);
        var warns = checks.Count(c => c.Status == CheckStatus.Warn);
        return fails == 0 && warns == 0 ? "All checks passed." : $"{fails} failed, {warns} warnings.";
    }
}
