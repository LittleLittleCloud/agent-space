// Computer use and browser use, next to exec. The mode decides where they act: in container mode the work
// container's own desktop and Chrome (always there); in host mode this computer's own screen (cua) and ego lite,
// each only after the person at the computer turned it on there (msc set computer|browser on, or the TUI). The
// space can never turn them on. One never stands in for the other.
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

/// <summary>A screenshot, already scaled to the coordinate space the actions use.</summary>
public sealed record Screenshot(string Base64, string MimeType, int Width, int Height);

/// <summary>Mouse and keyboard on a desktop, in screenshot coordinates.</summary>
public interface IComputerUse
{
    /// <summary>"host" or "vm": what the space is told it controls.</summary>
    string Where { get; }
    Task<Screenshot> Screenshot();
    Task<(int Width, int Height)> ScreenSize();
    Task<(int X, int Y)> CursorPosition();
    /// <summary>button: left, right or middle; count 1–3.</summary>
    Task Click(int x, int y, string button, int count);
    Task Move(int x, int y);
    Task Drag(int fromX, int fromY, int toX, int toY);
    /// <summary>Scrolls at (x, y); dx and dy are wheel clicks (positive dy scrolls down).</summary>
    Task Scroll(int x, int y, int dx, int dy);
    Task Type(string text);
    /// <summary>One key or a combination, e.g. "enter" or "cmd+s".</summary>
    Task Key(string keys);
    Task<List<Check>> Diagnose();
    /// <summary>Stops whatever it runs (the computer-server process).</summary>
    Task Stop();
}

/// <summary>A browser page the agent drives by structured snapshots and element refs (@21) or selectors.</summary>
public interface IBrowserUse
{
    string Where { get; }
    /// <summary>Opens (or resumes) the machine's browser Space, optionally at a URL.</summary>
    Task<JsonObject> Open(string? url);
    Task<JsonObject> Goto(string url);
    /// <summary>Structured page text with refs; full = the whole page instead of the viewport.</summary>
    Task<JsonObject> Snapshot(bool full);
    Task<JsonObject> Click(string target);
    Task<JsonObject> Fill(string target, string value);
    /// <summary>Waits for a selector or "text=…" to appear.</summary>
    Task<JsonObject> Wait(string selector, int timeoutMs);
    Task<Screenshot> Screenshot();
    /// <summary>Runs a JavaScript expression inside the page (not on the computer) and returns its JSON value.</summary>
    Task<JsonObject> Evaluate(string expression);
    /// <summary>Leaves the Space to the person (sign-in, verification).</summary>
    Task<JsonObject> HandOff();
    /// <summary>Closes the agent's pages and forgets the Space.</summary>
    Task<JsonObject> Finish();
    Task<List<Check>> Diagnose();
}

/// <summary>Host mode's switches the person at the computer turned on, in ~/.agent-space/local.json. Never synced to the server.</summary>
public sealed record Grant(string MachineId, long GrantedAt, long? Until)
{
    public bool Active(string machineId, long now) => MachineId == machineId && (Until is null || Until > now);
}

public static class Grants
{
    public const string Computer = "computer";
    public const string Browser = "browser";
    /// <summary>Host mode: commands run directly on this computer, with no container. For VMs and dedicated computers.</summary>
    public const string Shell = "shell";
    public static readonly string[] Kinds = [Computer, Browser, Shell];

    public static string Label(string kind) => kind switch
    {
        Computer => "Computer use",
        Browser => "Browser use",
        _ => "Shell (commands on this computer)",
    };

    public static string File => Path.Combine(Paths.Home, "local.json");

    private static JsonObject Load()
    {
        try
        {
            return JsonNode.Parse(System.IO.File.ReadAllText(File)) as JsonObject ?? [];
        }
        catch
        {
            return [];
        }
    }

    public static Grant? Get(string kind)
    {
        if (Load()[kind] is not JsonObject g) return null;
        return new Grant((string?)g["machineId"] ?? "", (long?)g["grantedAt"] ?? 0, (long?)g["until"]);
    }

    /// <summary>The grant for this machine that is in force now, or null.</summary>
    public static Grant? Active(string kind, string machineId) => Get(kind) is { } g && g.Active(machineId, Jobs.Now) ? g : null;

    public static void Set(string kind, Grant? grant)
    {
        var all = Load();
        all[kind] = grant is null ? null : new JsonObject { ["machineId"] = grant.MachineId, ["grantedAt"] = grant.GrantedAt, ["until"] = grant.Until };
        if (grant is null) all.Remove(kind);
        Directory.CreateDirectory(Paths.Home);
        var tmp = File + ".tmp";
        System.IO.File.WriteAllText(tmp, all.ToJsonString());
        Native.Chmod(tmp, 0b110_000_000);
        System.IO.File.Move(tmp, File, overwrite: true);
    }

    public static string Describe(Grant? grant) => grant is null
        ? "off"
        : grant.Until is { } until ? $"on until {DateTimeOffset.FromUnixTimeMilliseconds(until).LocalDateTime:g}" : "on (until turned off)";
}

/// <summary>
/// Picks who serves computer and browser calls: the container in container mode, this computer in host mode when
/// the person turned it on. Remembers when each was last used, for the TUI's "being controlled" line.
/// </summary>
public static class Capabilities
{
    private static long lastComputerUse;
    private static long lastBrowserUse;

    private static bool OnHost(IExecutionBackend backend) => backend.Id == HostBackend.Name;

    public static IComputerUse? Computer(IExecutionBackend backend, ConnectorConfig config) =>
        OnHost(backend) ? (Grants.Active(Grants.Computer, config.MachineId) is not null ? CuaComputer.Host : null) : backend.Computer;

    public static IBrowserUse? Browser(IExecutionBackend backend, ConnectorConfig config) =>
        OnHost(backend) ? (Grants.Active(Grants.Browser, config.MachineId) is not null ? EgoBrowser.ForMachine(config) : null) : backend.Browser;

    /// <summary>Facts for hello: what the space may call and where it acts.</summary>
    public static void Describe(JsonObject info, IExecutionBackend backend, ConnectorConfig config)
    {
        if (Computer(backend, config) is { } computer) info["computer"] = computer.Where;
        if (Browser(backend, config) is { } browser) info["browser"] = browser.Where;
        if (backend.Desktop is { } desktop) info["desktop"] = desktop;
    }

    public static long LastComputerUse => Interlocked.Read(ref lastComputerUse);
    public static long LastBrowserUse => Interlocked.Read(ref lastBrowserUse);

    private static JobError Off(IExecutionBackend backend, string kind)
    {
        var what = kind == Grants.Computer ? "Computer" : "Browser";
        return OnHost(backend)
            ? new("unsupported", $"{what} use is off on this computer (host mode). Only the person at the computer can turn it on, with: msc set {kind} on (or in the msc terminal UI).")
            : new("unavailable", $"{what} use runs in this computer's work container, which isn't ready yet; status shows why.");
    }

    private static int Int(JsonObject p, string name) => (int?)p[name] ?? throw new JobError("invalid_input", $"{name} is required.");
    private static string Str(JsonObject p, string name) => (string?)p[name] is { Length: > 0 } s ? s : throw new JobError("invalid_input", $"{name} is required.");

    private static JsonObject Image(Screenshot shot) => new()
    {
        ["image"] = new JsonObject { ["data"] = shot.Base64, ["mimeType"] = shot.MimeType },
        ["width"] = shot.Width,
        ["height"] = shot.Height,
    };

    /// <summary>The `computer` method: { action, x, y, toX, toY, button, count, dx, dy, text, keys }.</summary>
    public static async Task<JsonObject> HandleComputer(IExecutionBackend backend, ConnectorConfig config, JsonObject p)
    {
        var computer = Computer(backend, config) ?? throw Off(backend, Grants.Computer);
        var action = (string?)p["action"] ?? "";
        Interlocked.Exchange(ref lastComputerUse, Jobs.Now);
        Log.Write($"computer: {action}{((string?)p["actor"]?["displayName"] is { } by ? $" by {by}" : "")}");
        switch (action)
        {
            case "screenshot":
                return Image(await computer.Screenshot());
            case "screen_size":
            {
                var (w, h) = await computer.ScreenSize();
                return new JsonObject { ["width"] = w, ["height"] = h };
            }
            case "cursor_position":
            {
                var (x, y) = await computer.CursorPosition();
                return new JsonObject { ["x"] = x, ["y"] = y };
            }
            case "click":
                await computer.Click(Int(p, "x"), Int(p, "y"), (string?)p["button"] ?? "left", Math.Clamp((int?)p["count"] ?? 1, 1, 3));
                break;
            case "move":
                await computer.Move(Int(p, "x"), Int(p, "y"));
                break;
            case "drag":
                await computer.Drag(Int(p, "x"), Int(p, "y"), Int(p, "toX"), Int(p, "toY"));
                break;
            case "scroll":
                await computer.Scroll(Int(p, "x"), Int(p, "y"), (int?)p["dx"] ?? 0, (int?)p["dy"] ?? 0);
                break;
            case "type":
                await computer.Type(Str(p, "text"));
                break;
            case "key":
                await computer.Key(Str(p, "keys"));
                break;
            default:
                throw new JobError("invalid_input", $"Unknown computer action \"{action}\".");
        }
        return new JsonObject { ["ok"] = true };
    }

    /// <summary>The `browser` method: { action, url, target, value, selector, timeoutMs, full, expression }.</summary>
    public static async Task<JsonObject> HandleBrowser(IExecutionBackend backend, ConnectorConfig config, JsonObject p)
    {
        var browser = Browser(backend, config) ?? throw Off(backend, Grants.Browser);
        var action = (string?)p["action"] ?? "";
        Interlocked.Exchange(ref lastBrowserUse, Jobs.Now);
        Log.Write($"browser: {action}{((string?)p["actor"]?["displayName"] is { } by ? $" by {by}" : "")}");
        return action switch
        {
            "open" => await browser.Open((string?)p["url"]),
            "goto" => await browser.Goto(Str(p, "url")),
            "snapshot" => await browser.Snapshot((bool?)p["full"] ?? false),
            "click" => await browser.Click(Str(p, "target")),
            "fill" => await browser.Fill(Str(p, "target"), (string?)p["value"] ?? ""),
            "wait" => await browser.Wait(Str(p, "selector"), Math.Clamp((int?)p["timeoutMs"] ?? 10_000, 100, 50_000)),
            "screenshot" => Image(await browser.Screenshot()),
            "evaluate" => await browser.Evaluate(Str(p, "expression")),
            "handoff" => await browser.HandOff(),
            "finish" => await browser.Finish(),
            _ => throw new JobError("invalid_input", $"Unknown browser action \"{action}\"."),
        };
    }

    /// <summary>Turns one of host mode's switches on for this pairing after preparing it (installs computer-server; checks ego lite and pwsh are there).</summary>
    public static async Task Allow(string kind, ConnectorConfig config, long? until, Action<string> progress)
    {
        if (MachineSettings.Chosen(config).Mode != Modes.Host)
            throw new UserError(kind == Grants.Shell
                ? "In container mode, commands always run in the work container. To run them directly on this computer: msc set mode host, then msc set shell on."
                : $"In container mode, {(kind == Grants.Computer ? "computer" : "browser")} use is always on, inside the work container. To use this computer's own {(kind == Grants.Computer ? "screen" : "browser and logins")}: msc set mode host, then msc set {kind} on.");
        if (kind == Grants.Computer)
        {
            await CuaComputer.Install(progress);
        }
        else if (kind == Grants.Shell)
        {
            if (OperatingSystem.IsWindows() && HostJob.PowerShell is null) throw new UserError($"Commands run with PowerShell 7 (pwsh) on Windows, and it isn't on this computer. {HostJob.InstallPowerShell}, then run this again.");
        }
        else if (EgoBrowser.Cli is null)
        {
            throw new UserError("Browser use needs ego lite: install it from https://github.com/citrolabs/ego-lite (macOS and Windows), open it once, then run this again.");
        }
        Grants.Set(kind, new Grant(config.MachineId, Jobs.Now, until));
    }

    /// <summary>Checks for doctor: the container's desktop and browser, or in host mode what is turned on.</summary>
    public static async Task<List<Check>> Diagnose(IExecutionBackend backend, ConnectorConfig config)
    {
        var checks = new List<Check>();
        if (!OnHost(backend))
        {
            if (backend.Computer is { } bc) checks.AddRange(await bc.Diagnose());
            if (backend.Browser is { } bb) checks.AddRange(await bb.Diagnose());
            return checks;
        }
        var computerGrant = Grants.Get(Grants.Computer);
        if (computerGrant is not null)
        {
            if (!computerGrant.Active(config.MachineId, Jobs.Now))
                checks.Add(Check.Warn("computer", "Computer use", "It was on for a while and that time is up, or it belongs to an earlier pairing.", "Run: msc set computer on (or msc set computer off)."));
            else
                checks.AddRange(await CuaComputer.Host.Diagnose());
        }
        var browserGrant = Grants.Get(Grants.Browser);
        if (browserGrant is not null)
        {
            if (!browserGrant.Active(config.MachineId, Jobs.Now))
                checks.Add(Check.Warn("browser", "Browser use", "It was on for a while and that time is up, or it belongs to an earlier pairing.", "Run: msc set browser on (or msc set browser off)."));
            else
                checks.AddRange(await EgoBrowser.ForMachine(config).Diagnose());
        }
        return checks;
    }
}
