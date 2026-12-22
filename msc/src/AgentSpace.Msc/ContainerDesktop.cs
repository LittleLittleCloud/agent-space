// The desktop in the work container (msc set desktop on): computer use through `msc desktop` inside it, and the
// remote desktop's VNC stream through `docker exec -i … socat` to x11vnc on the container's loopback, relayed
// by the machine's Durable Object to the viewer's browser (see src/spaces/machine/desktop-relay.ts).
using System.Diagnostics;
using System.Net.WebSockets;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

/// <summary>Computer use on the container's desktop: one `docker exec … msc desktop` per action.</summary>
public sealed class ContainerComputer(string machineId) : IComputerUse
{
    public string Where => "container";

    private string Container => Docker.ContainerName(machineId);

    private async Task<JsonObject> Call(JsonObject action, bool retried = false)
    {
        var result = await Proc.Run("docker", ["exec", "-i", Container, "/opt/agentspace/msc", "desktop"], TimeSpan.FromSeconds(60), stdin: action.ToJsonString());
        JsonObject? answer = null;
        try { answer = JsonNode.Parse(result.Stdout) as JsonObject; } catch { /* below */ }
        if (answer?["error"] is { } error)
        {
            // The desktop stopped (Xvfb died): start it again, once.
            if (!retried && ((string?)error ?? "").Contains("display", StringComparison.OrdinalIgnoreCase))
            {
                await ContainerDesktop.Start(machineId);
                return await Call(action, retried: true);
            }
            throw new JobError("computer", (string?)error ?? "The desktop failed.");
        }
        if (!result.Ok || answer is null)
            throw new JobError("computer", $"The container's desktop didn't answer: {(result.Stderr.Length > 0 ? result.Stderr : $"exit code {result.Code}")}");
        return answer!;
    }

    private static JsonObject At(string action, int x, int y) => new() { ["action"] = action, ["x"] = x, ["y"] = y };

    public async Task<Screenshot> Screenshot()
    {
        var shot = await Call(new JsonObject { ["action"] = "screenshot" });
        return new Screenshot((string?)shot["image"] ?? "", (string?)shot["mimeType"] ?? "image/png", (int?)shot["width"] ?? 0, (int?)shot["height"] ?? 0);
    }

    public async Task<(int Width, int Height)> ScreenSize()
    {
        var size = await Call(new JsonObject { ["action"] = "screen_size" });
        return ((int?)size["width"] ?? 0, (int?)size["height"] ?? 0);
    }

    public async Task<(int X, int Y)> CursorPosition()
    {
        var at = await Call(new JsonObject { ["action"] = "cursor_position" });
        return ((int?)at["x"] ?? 0, (int?)at["y"] ?? 0);
    }

    public Task Click(int x, int y, string button, int count)
    {
        var action = At("click", x, y);
        action["button"] = button;
        action["count"] = count;
        return Call(action);
    }

    public Task Move(int x, int y) => Call(At("move", x, y));

    public Task Drag(int fromX, int fromY, int toX, int toY)
    {
        var action = At("drag", fromX, fromY);
        action["toX"] = toX;
        action["toY"] = toY;
        return Call(action);
    }

    public Task Scroll(int x, int y, int dx, int dy)
    {
        var action = At("scroll", x, y);
        action["dx"] = dx;
        action["dy"] = dy;
        return Call(action);
    }

    public Task Type(string text) => Call(new JsonObject { ["action"] = "type", ["text"] = text });

    public Task Key(string keys) => Call(new JsonObject { ["action"] = "key", ["keys"] = keys });

    public async Task<List<Check>> Diagnose()
    {
        try
        {
            var (w, h) = await ScreenSize();
            return [Check.Ok("computer", "Computer use", $"The container's desktop ({w}×{h})")];
        }
        catch (Exception error)
        {
            return [Check.Fail("computer", "Computer use", $"The container's desktop doesn't answer: {error.Message}", "Restart the service (msc restart); if it persists, turn the desktop off and on: msc set desktop off, then on.")];
        }
    }

    /// <summary>Nothing to stop: the desktop runs as long as the container.</summary>
    public Task Stop() => Task.CompletedTask;
}

/// <summary>The remote desktop's stream: desktop_open { sid, mode } dials a WebSocket for the session and pipes VNC through it.</summary>
public static class ContainerDesktop
{
    /// <summary>Starts whatever part of the desktop stopped (desktop.sh is idempotent).</summary>
    public static async Task Start(string machineId)
    {
        var started = await Docker.Run(["exec", Docker.ContainerName(machineId), "/opt/agentspace/desktop.sh"], TimeSpan.FromSeconds(30));
        if (!started.Ok) throw new JobError("desktop", $"The container's desktop didn't start: {(started.Stderr.Length > 0 ? started.Stderr : $"exit code {started.Code}")}");
    }

    /// <summary>Remote desktop sessions open now, for the TUI's "being watched" line.</summary>
    public static int Sessions => open;
    private static int open;

    /// <summary>
    /// Opens one session: VNC (5900 to control, 5901 view-only) through socat in the container, and the session's
    /// WebSocket to the relay. Returns once both are connected; the bytes flow until either side closes.
    /// </summary>
    public static async Task<JsonObject> Open(ConnectorConfig config, JsonObject p)
    {
        var sid = (string?)p["sid"] is { Length: > 0 and <= 64 } s && s.All(c => char.IsAsciiLetterOrDigit(c) || c == '-') ? s : throw new JobError("invalid_input", "sid is required.");
        var port = (string?)p["mode"] == "control" ? 5900 : 5901;
        await Start(config.MachineId);

        var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Authorization", $"Bearer {config.Secret}");
        var url = new Uri($"{(config.Server.StartsWith("https") ? "wss" : "ws")}{config.Server[config.Server.IndexOf(':')..]}/machines/{config.MachineId}/desktop/{sid}/connect");
        using (var connecting = new CancellationTokenSource(TimeSpan.FromSeconds(15)))
        {
            try
            {
                await socket.ConnectAsync(url, connecting.Token);
            }
            catch (Exception error)
            {
                socket.Dispose();
                throw new JobError("desktop", $"Couldn't open the remote desktop's connection: {error.Message}");
            }
        }

        var info = new ProcessStartInfo(Proc.Which("docker") ?? "docker")
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var arg in new[] { "exec", "-i", Docker.ContainerName(config.MachineId), "socat", "-", $"TCP:127.0.0.1:{port}" }) info.ArgumentList.Add(arg);
        var socat = Process.Start(info) ?? throw new JobError("desktop", "Couldn't start docker exec for the remote desktop.");
        Interlocked.Increment(ref open);
        Log.Write($"remote desktop {sid[..8]} open ({(port == 5900 ? "control" : "view only")})");
        _ = Pump(sid, socket, socat);
        return new JsonObject { ["ok"] = true };
    }

    private static async Task Pump(string sid, ClientWebSocket socket, Process socat)
    {
        using var done = new CancellationTokenSource();
        var toBrowser = Task.Run(async () =>
        {
            var buffer = new byte[64 * 1024];
            var output = socat.StandardOutput.BaseStream;
            while (true)
            {
                var n = await output.ReadAsync(buffer, done.Token);
                if (n == 0) break;
                await socket.SendAsync(buffer.AsMemory(0, n), WebSocketMessageType.Binary, true, done.Token);
            }
        });
        var toDesktop = Task.Run(async () =>
        {
            var buffer = new byte[64 * 1024];
            var input = socat.StandardInput.BaseStream;
            while (true)
            {
                var received = await socket.ReceiveAsync(buffer.AsMemory(), done.Token);
                if (received.MessageType == WebSocketMessageType.Close) break;
                await input.WriteAsync(buffer.AsMemory(0, received.Count), done.Token);
                if (received.EndOfMessage) await input.FlushAsync(done.Token);
            }
        });
        try
        {
            await Task.WhenAny(toBrowser, toDesktop);
        }
        finally
        {
            done.Cancel();
            try { if (!socat.HasExited) socat.Kill(entireProcessTree: true); } catch { /* gone */ }
            try
            {
                if (socket.State == WebSocketState.Open)
                {
                    using var closing = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "closed", closing.Token);
                }
            }
            catch { /* closed already */ }
            socket.Dispose();
            socat.Dispose();
            Interlocked.Decrement(ref open);
            Log.Write($"remote desktop {sid[..8]} closed");
        }
    }
}
