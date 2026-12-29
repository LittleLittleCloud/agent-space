// The long-running part: keeps the WebSocket to the machine's Durable Object open and answers it.
// Frames are described in src/spaces/machine/protocol.ts.
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public sealed class Connection(ConnectorConfig initial)
{
    private static readonly TimeSpan Heartbeat = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan Watch = TimeSpan.FromSeconds(2);

    private ConnectorConfig config = initial;
    private MachineSettings settings = MachineSettings.Chosen(initial);
    private MachineSettings? pending;
    private bool sharesPending;
    private bool backendOk;
    private string? lastBackendError;
    private long lastBackendErrorAt;
    private ClientWebSocket? ws;
    private readonly SemaphoreSlim sendLock = new(1, 1);
    private readonly SemaphoreSlim applyLock = new(1, 1);
    private readonly ConnectorState state = new() { Pid = Environment.ProcessId, MachineId = initial.MachineId };

    private IExecutionBackend Backend => Backends.For(settings);

    /// <summary>Starts or adjusts the environment; jobs that were running in a restarted one are marked lost.</summary>
    private async Task ApplySettings(MachineSettings next)
    {
        await applyLock.WaitAsync();
        try
        {
            var before = Jobs.Now;
            var oldBackend = Backends.For(settings);
            var newBackend = Backends.For(next);
            if (oldBackend.Id != newBackend.Id && backendOk) await oldBackend.Remove(config.MachineId);
            var restarted = await newBackend.Ensure(config, next);
            if (restarted) Jobs.MarkLost(before);
            settings = next.Clone();
            backendOk = true;
        }
        finally
        {
            applyLock.Release();
        }
    }

    /// <summary>
    /// A failure is recorded for status and logged. The machine then has no backend until one starts with the new
    /// settings (the next call tries again): it never keeps working on settings the person changed away from, such
    /// as host mode after switching back to container mode while Docker isn't running.
    /// </summary>
    private async Task ApplySettingsChecked(MachineSettings next)
    {
        try
        {
            await ApplySettings(next);
            lastBackendError = null;
        }
        catch (Exception error)
        {
            lastBackendError = error.Message;
            lastBackendErrorAt = Jobs.Now;
            Log.Write($"backend: {error.Message}");
            settings = next.Clone();
            backendOk = false;
        }
    }

    private async Task Ready()
    {
        if (backendOk && await Backend.IsRunning(config)) return;
        try
        {
            await ApplySettings(settings);
        }
        catch (JobError)
        {
            backendOk = false;
            throw;
        }
        catch (Exception error)
        {
            backendOk = false;
            throw new JobError("container", Backend is HostBackend
                ? error.Message
                : $"The work container on this machine is not available: {error.Message}");
        }
    }

    private async Task<JsonNode?> Handle(string method, JsonObject p)
    {
        switch (method)
        {
            case "status":
            {
                var backend = await Backend.Status(config);
                return new JsonObject
                {
                    ["backend"] = Backend.Id,
                    ["container"] = backend.Details,
                    ["settings"] = SettingsJson(settings),
                    ["pendingSettings"] = pending is null ? null : SettingsJson(pending),
                    ["containerError"] = lastBackendError is null ? null : new JsonObject { ["message"] = lastBackendError, ["at"] = lastBackendErrorAt },
                    ["shares"] = new JsonArray(config.Shares.Select(s => (JsonNode)new JsonObject { ["name"] = s.Name, ["path"] = $"/shares/{s.Name}", ["write"] = s.Write }).ToArray()),
                    ["sharesPending"] = sharesPending,
                    ["host"] = new JsonObject
                    {
                        ["loadavg"] = Native.LoadAverage() is { } load ? new JsonArray(load.Select(v => (JsonNode)v).ToArray()) : null,
                        ["uptimeS"] = Environment.TickCount64 / 1000,
                        ["cpus"] = Environment.ProcessorCount,
                        ["memTotalMb"] = Native.TotalMemoryMb,
                        ["memFreeMb"] = Native.FreeMemoryMb(),
                    },
                    ["jobs"] = new JsonArray(Jobs.Running().Select(j => (JsonNode)new JsonObject
                    {
                        ["jobId"] = (string?)j["id"],
                        ["command"] = ((string?)j["command"] ?? "") is var c && c.Length > 200 ? c[..200] : c,
                        ["startedAt"] = (long?)j["startedAt"],
                        ["by"] = (string?)j["actor"]?["displayName"],
                    }).ToArray()),
                };
            }
            case "exec":
                await Ready();
                return await Jobs.Start(Backend, config, (string?)p["command"] ?? "", (string?)p["cwd"], (int?)p["wait"] ?? 30, p["actor"]);
            case "exec_output":
            {
                var jobId = (string?)p["jobId"] ?? "";
                Jobs.ReadMeta(jobId);
                return await Jobs.OutputOf(jobId, (long?)p["offset"] ?? 0, (int?)p["wait"] ?? 20, (int?)p["maxBytes"] ?? 65_536);
            }
            case "exec_kill":
                return await Jobs.Kill(Backend, config, (string?)p["jobId"] ?? "");
            case "power":
            {
                var action = (string?)p["action"] ?? "";
                return await Backend.Power(action) ?? Power.Schedule(action);
            }
            case "diagnose":
                return await Diagnostics.Remote();
            case "computer":
                if (Backend is DockerBackend { Stopped: true }) await Ready();
                return await Capabilities.HandleComputer(Backend, config, p);
            case "desktop_open":
                if (Backend.Desktop is null)
                    throw new JobError("unsupported", settings.IsHost ? "This computer is in host mode, which has no remote desktop (yet): the remote desktop shows the work container's desktop, in container mode." : "This computer's work container isn't ready yet; status shows why.");
                await Ready();
                return await ContainerDesktop.Open(config, p);
            case "browser":
                if (Backend is DockerBackend { Stopped: true }) await Ready();
                return await Capabilities.HandleBrowser(Backend, config, p);
            default:
                throw new JobError("unsupported", $"Unknown method {method}; update the connector.");
        }
    }

    /// <summary>
    /// What the space shows. backend stays docker or host (what servers before modes know); desktop and browser say
    /// the container has them (always, in container mode); shell is whether host mode runs commands.
    /// </summary>
    private JsonObject SettingsJson(MachineSettings s) => new()
    {
        ["mode"] = s.IsHost ? Modes.Host : Modes.Container,
        ["network"] = s.Network,
        ["gpu"] = s.Gpu,
        ["backend"] = s.BackendId,
        ["desktop"] = !s.IsHost,
        ["browser"] = !s.IsHost,
        ["shell"] = s.IsHost ? Grants.Active(Grants.Shell, config.MachineId) is not null : true,
    };

    private async Task<bool> Send(JsonNode frame)
    {
        var socket = ws;
        if (socket?.State != WebSocketState.Open) return false;
        await sendLock.WaitAsync();
        try
        {
            await socket.SendAsync(Encoding.UTF8.GetBytes(frame.ToJsonString()), WebSocketMessageType.Text, true, CancellationToken.None);
            return true;
        }
        catch
        {
            return false;
        }
        finally
        {
            sendLock.Release();
        }
    }

    private async Task OnRequest(JsonObject frame)
    {
        var method = (string?)frame["method"] ?? "";
        var id = frame["id"]?.DeepClone();
        try
        {
            var result = await Handle(method, frame["params"] as JsonObject ?? []);
            await Send(new JsonObject { ["type"] = "response", ["id"] = id, ["result"] = result });
        }
        catch (Exception error)
        {
            var code = error is JobError job ? job.Code : "error";
            if (error is not JobError and not UserError) Log.Write($"{method} failed: {error}");
            await Send(new JsonObject { ["type"] = "response", ["id"] = id, ["error"] = new JsonObject { ["code"] = code, ["message"] = error.Message } });
        }
    }

    /// <summary>
    /// msc set and the TUI change the settings here (config.json, local.json); apply them
    /// (after the running jobs end) and tell the space, which only shows them.
    /// </summary>
    private async Task CheckSettings()
    {
        var chosen = MachineSettings.Chosen(config);
        if (chosen.SameAs(pending ?? settings)) return;
        Log.Write($"settings changed here: {chosen}");
        if (Jobs.Running().Count > 0)
        {
            pending = chosen;
            Log.Write("new settings wait until the running jobs end");
        }
        else
        {
            pending = null;
            await ApplySettingsChecked(chosen);
        }
        await SendHello();
    }

    /// <summary>In the background (docker system df takes seconds); tells the space when the sizes moved.</summary>
    private async Task MeasureDisk(MachineSettings measured)
    {
        if (await Sizes.MeasureDisk(config, measured) && ws?.State == WebSocketState.Open) await SendHello();
    }

    private string grantsKey = "";

    private Task<bool> SendHello()
    {
        var info = HostFacts.Info(config);
        Capabilities.Describe(info, Backend, config);
        info["settings"] = SettingsJson(pending ?? settings); // what the computer chose; the space shows it
        // What the agent can use and what the machine takes, by mode (the container's own, or the whole computer).
        var shown = pending ?? settings;
        info["limits"] = Sizes.Limits(shown);
        if (Sizes.Disk(config, shown) is { } disk) info["disk"] = disk;
        grantsKey = GrantsKey();
        return Send(new JsonObject { ["type"] = "hello", ["info"] = info });
    }

    private string GrantsKey() => string.Join("|", Grants.Kinds.Select(k => Grants.Active(k, config.MachineId) is null ? "-" : k));

    /// <summary>`msc set shell|computer|browser` and the TUI edit local.json; tell the space what it may call now.</summary>
    private async Task CheckGrants()
    {
        if (GrantsKey() == grantsKey) return;
        await SendHello();
        Log.Write($"computer use {Grants.Describe(Grants.Active(Grants.Computer, config.MachineId))}, browser use {Grants.Describe(Grants.Active(Grants.Browser, config.MachineId))}");
        if (Grants.Active(Grants.Computer, config.MachineId) is null) await CuaComputer.Host.Stop();
    }

    /// <summary>`share` and the TUI edit config.json; pick changed shares up from there.</summary>
    private async Task CheckShares()
    {
        var saved = ConfigStore.Load()?.Shares ?? [];
        string Key(IEnumerable<Share> shares) => string.Join("|", shares.Select(s => $"{s.Name}\u0000{s.Path}\u0000{s.Write}"));
        if (Key(saved) == Key(config.Shares)) return;
        config.Shares = saved;
        sharesPending = true;
        await SendHello();
        Log.Write($"shared folders changed: {(saved.Count == 0 ? "none" : string.Join(", ", saved.Select(s => s.Name)))}");
    }

    /// <summary>Background chores: report finished jobs, apply deferred settings and shares, drop old jobs, write the state file.</summary>
    private async Task Chores(CancellationToken ct)
    {
        var lastSweep = 0L;
        var lastReconcile = 0L;
        Proc.RefreshPath();
        using var timer = new PeriodicTimer(Watch);
        while (await timer.WaitForNextTickAsync(ct))
        {
            try
            {
                await CheckShares();
                await CheckSettings();
                await CheckGrants();
                if (Sizes.DiskDue(config, settings)) _ = MeasureDisk(settings);
                if (Jobs.Now - lastReconcile > 60_000)
                {
                    lastReconcile = Jobs.Now;
                    await Jobs.Reconcile(Backend, config);
                }
                var running = Jobs.Running().Count;
                if (sharesPending && pending is null && running == 0)
                {
                    sharesPending = false;
                    await ApplySettingsChecked(settings);
                }
                var finished = new List<JsonObject>();
                Jobs.ReportFinished(job =>
                {
                    if (ws?.State != WebSocketState.Open) return false;
                    finished.Add(job);
                    return true;
                });
                foreach (var job in finished) await Send(new JsonObject { ["type"] = "job_finished", ["job"] = job });
                if (pending is not null && running == 0)
                {
                    var next = pending;
                    pending = null;
                    await ApplySettingsChecked(next);
                }
                if (Jobs.Now - lastSweep > 3_600_000)
                {
                    lastSweep = Jobs.Now;
                    Jobs.SweepOld();
                }
                state.Backend = settings.BackendId;
                state.BackendReady = backendOk;
                state.BackendError = lastBackendError;
                state.Settings = settings.Clone();
                state.PendingSettings = pending is not null || sharesPending;
                state.RunningJobs = running;
                state.Sizes = Sizes.Describe(settings, Sizes.Disk(config, settings));
                state.LastComputerUse = Capabilities.LastComputerUse is > 0 and var c ? c : null;
                state.LastBrowserUse = Capabilities.LastBrowserUse is > 0 and var b ? b : null;
                state.DesktopViewers = ContainerDesktop.Sessions;
                state.Save();
            }
            catch (Exception error)
            {
                Log.Write($"chores: {error.Message}");
            }
        }
    }

    /// <summary>Runs until the machine is removed from its space (returns) or the process is stopped.</summary>
    public async Task Run(CancellationToken ct)
    {
        state.Save();
        try
        {
            await Ready();
        }
        catch (Exception error)
        {
            lastBackendError = error.Message;
            lastBackendErrorAt = Jobs.Now;
            Log.Write(error.Message);
        }
        _ = Chores(ct);

        var url = new Uri($"{(config.Server.StartsWith("https") ? "wss" : "ws")}{config.Server[config.Server.IndexOf(':')..]}/machines/{config.MachineId}/connect");
        var backoff = TimeSpan.FromSeconds(1);
        var replaced = TimeSpan.Zero;
        while (!ct.IsCancellationRequested)
        {
            var (code, reason) = await ConnectOnce(url, ct, () => backoff = TimeSpan.FromSeconds(1));
            ws = null;
            state.Connected = false;
            state.ConnectedSince = null;
            state.LastDisconnect = $"{code}{(reason.Length > 0 ? " " + reason : "")}";
            state.Save();
            if (code == 4003)
            {
                Log.Write($"stopped: {(reason.Length > 0 ? reason : "this machine was removed from its space")}");
                var saved = ConfigStore.Load() ?? config;
                saved.Removed = true;
                ConfigStore.Save(saved);
                return;
            }
            if (code == 4000)
            {
                // Another connection for this machine took over, usually a second msc with the same pairing (on
                // another computer, or one msc itself can't see). Reconnecting at once would knock it off in turn and
                // the two would trade places every second; wait longer each time instead (connecting resets backoff).
                replaced = replaced == TimeSpan.Zero ? TimeSpan.FromSeconds(30) : TimeSpan.FromTicks(Math.Min(replaced.Ticks * 2, TimeSpan.FromMinutes(5).Ticks));
                backoff = replaced;
                Log.Write($"another connection for \"{config.Name}\" replaced this one; is msc running twice with this pairing? retrying in {backoff.TotalSeconds:0} s");
            }
            else
            {
                replaced = TimeSpan.Zero;
                Log.Write($"disconnected ({state.LastDisconnect}); retrying in {backoff.TotalSeconds:0} s");
            }
            try
            {
                await Task.Delay(backoff + TimeSpan.FromMilliseconds(Random.Shared.Next(1000)), ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            var max = code is 4000 or 401 ? TimeSpan.FromMinutes(5) : TimeSpan.FromMinutes(1);
            backoff = TimeSpan.FromTicks(Math.Min(backoff.Ticks * 2, max.Ticks));
        }
    }

    /// <summary>One connection: returns the close code (or HTTP status / -1 when it didn't connect) and reason.</summary>
    private async Task<(int Code, string Reason)> ConnectOnce(Uri url, CancellationToken ct, Action onOpen)
    {
        using var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Authorization", $"Bearer {config.Secret}");
        socket.Options.SetRequestHeader("User-Agent", $"msc/{Versions.Connector}");
        socket.Options.CollectHttpResponseDetails = true;
        Log.Write($"connecting to {config.Server}");
        try
        {
            await socket.ConnectAsync(url, ct);
        }
        catch (Exception error) when (!ct.IsCancellationRequested)
        {
            var status = socket.HttpStatusCode;
            var message = status == HttpStatusCode.Unauthorized
                ? "the server doesn't accept this machine's secret (removed or paired elsewhere?)"
                : error.GetBaseException().Message;
            state.LastError = message;
            return (status == 0 ? -1 : (int)status, message);
        }
        catch (OperationCanceledException)
        {
            return (-1, "stopping");
        }

        ws = socket;
        onOpen();
        state.Connected = true;
        state.ConnectedSince = Jobs.Now;
        state.LastError = null;
        state.Save();
        Log.Write($"connected as \"{config.Name}\"");
        await SendHello();

        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var heartbeat = Task.Run(async () =>
        {
            using var timer = new PeriodicTimer(Heartbeat);
            try
            {
                while (await timer.WaitForNextTickAsync(stop.Token))
                {
                    if (socket.State != WebSocketState.Open) break;
                    await sendLock.WaitAsync(stop.Token);
                    try { await socket.SendAsync("ping"u8.ToArray(), WebSocketMessageType.Text, true, stop.Token); }
                    finally { sendLock.Release(); }
                }
            }
            catch
            {
                // Closing.
            }
        });

        var buffer = new byte[64 * 1024];
        var pendingFrame = new MemoryStream();
        try
        {
            while (socket.State == WebSocketState.Open)
            {
                var received = await socket.ReceiveAsync(buffer, ct);
                if (received.MessageType == WebSocketMessageType.Close) break;
                pendingFrame.Write(buffer, 0, received.Count);
                if (!received.EndOfMessage) continue;
                var text = Encoding.UTF8.GetString(pendingFrame.GetBuffer(), 0, (int)pendingFrame.Length);
                pendingFrame.SetLength(0);
                if (received.MessageType != WebSocketMessageType.Text || text == "pong") continue;
                JsonObject? frame;
                try { frame = JsonNode.Parse(text) as JsonObject; } catch { continue; }
                switch ((string?)frame?["type"])
                {
                    case "request":
                        _ = Task.Run(() => OnRequest(frame!));
                        break;
                    // "config" frames from servers before 0.13 are ignored: settings are chosen on this computer.
                }
            }
        }
        catch (Exception error) when (error is WebSocketException or OperationCanceledException)
        {
            state.LastError = error.Message;
        }
        finally
        {
            stop.Cancel();
            await heartbeat;
        }
        var closeCode = (int?)socket.CloseStatus ?? 1006;
        var closeReason = socket.CloseStatusDescription ?? "";
        if (socket.State == WebSocketState.CloseReceived)
        {
            try { await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None); } catch { /* gone */ }
        }
        return (closeCode, closeReason);
    }
}
