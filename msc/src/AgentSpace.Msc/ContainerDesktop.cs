// The desktop in the work container (msc set desktop on): computer use through `msc desktop` inside it, and the
// remote desktop's stream, relayed by the machine's Durable Object to the viewer's browser (see
// src/spaces/machine/desktop-relay.ts): VNC through `docker exec -i … socat` to the container's loopback, and,
// while the viewer has the sound on, audio recorded with `docker exec … parec` from the desktop's sound server.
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
            // The desktop stopped (Xvnc died): start it again, once.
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

/// <summary>
/// The remote desktop's stream: desktop_open { sid, mode } dials a WebSocket for the session and pipes VNC through
/// it. Every message on that socket starts with one byte naming its channel (see <see cref="Channel"/>): the
/// relay passes the bytes through untouched, and the viewer page splits them again.
/// </summary>
public static class ContainerDesktop
{
    /// <summary>The first byte of each message on a session's socket.</summary>
    public static class Channel
    {
        /// <summary>VNC (RFB) bytes, both ways.</summary>
        public const byte Vnc = 0;
        /// <summary>Audio to the viewer: PCM, signed 16-bit little-endian, mono, <see cref="AudioRate"/> Hz.</summary>
        public const byte Audio = 1;
        /// <summary>From the viewer: a JSON object, { "audio": true|false } turns the sound on or off.</summary>
        public const byte Control = 2;
    }

    /// <summary>The sample rate of the audio channel: enough for speech and alerts, at 384 kbit/s while sound plays.</summary>
    public const int AudioRate = 24000;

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

        var container = Docker.ContainerName(config.MachineId);
        var socat = Exec(container, ["socat", "-", $"TCP:127.0.0.1:{port}"], input: true) ?? throw new JobError("desktop", "Couldn't start docker exec for the remote desktop.");
        Interlocked.Increment(ref open);
        Log.Write($"remote desktop {sid[..8]} open ({(port == 5900 ? "control" : "view only")})");
        _ = new Session(sid, container, socket, socat).Run();
        return new JsonObject { ["ok"] = true };
    }

    private static Process? Exec(string container, string[] command, bool input)
    {
        var info = new ProcessStartInfo(Proc.Which("docker") ?? "docker")
        {
            RedirectStandardInput = input,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        foreach (var arg in (string[])["exec", .. input ? ["-i"] : Array.Empty<string>(), container, .. command]) info.ArgumentList.Add(arg);
        var process = Process.Start(info);
        // Nothing reads stderr: drain it, so a chatty process never blocks on a full pipe.
        if (process is not null) _ = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
        return process;
    }

    private static void Stop(Process? process)
    {
        if (process is null) return;
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { /* gone */ }
        process.Dispose();
    }

    /// <summary>One viewer's session: VNC both ways, the audio while it's on, and the viewer's control messages.</summary>
    private sealed class Session(string sid, string container, ClientWebSocket socket, Process socat)
    {
        private readonly SemaphoreSlim sending = new(1, 1);
        private readonly CancellationTokenSource done = new();
        private Process? audio;
        private readonly object audioLock = new();

        private async Task Send(byte channel, ReadOnlyMemory<byte> data)
        {
            var message = new byte[data.Length + 1];
            message[0] = channel;
            data.CopyTo(message.AsMemory(1));
            await sending.WaitAsync(done.Token);
            try { await socket.SendAsync(message, WebSocketMessageType.Binary, true, done.Token); }
            finally { sending.Release(); }
        }

        public async Task Run()
        {
            var toBrowser = Task.Run(async () =>
            {
                var buffer = new byte[64 * 1024];
                var output = socat.StandardOutput.BaseStream;
                while (true)
                {
                    var n = await output.ReadAsync(buffer, done.Token);
                    if (n == 0) break;
                    await Send(Channel.Vnc, buffer.AsMemory(0, n));
                }
            });
            var fromBrowser = Task.Run(Receive);
            try
            {
                await Task.WhenAny(toBrowser, fromBrowser);
            }
            finally
            {
                done.Cancel();
                SetAudio(false);
                Stop(socat);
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
                Interlocked.Decrement(ref open);
                Log.Write($"remote desktop {sid[..8]} closed");
            }
        }

        /// <summary>The viewer's messages: VNC goes to the desktop, control messages are read here, anything else is dropped.</summary>
        private async Task Receive()
        {
            var buffer = new byte[64 * 1024];
            var input = socat.StandardInput.BaseStream;
            var control = new MemoryStream();
            int channel = -1;
            while (true)
            {
                var received = await socket.ReceiveAsync(buffer.AsMemory(), done.Token);
                if (received.MessageType == WebSocketMessageType.Close) break;
                var data = buffer.AsMemory(0, received.Count);
                if (channel < 0 && data.Length > 0)
                {
                    channel = data.Span[0];
                    data = data[1..];
                }
                if (channel == Channel.Vnc)
                {
                    await input.WriteAsync(data, done.Token);
                    if (received.EndOfMessage) await input.FlushAsync(done.Token);
                }
                else if (channel == Channel.Control && control.Length + data.Length <= 4096)
                {
                    control.Write(data.Span);
                }
                if (!received.EndOfMessage) continue;
                if (channel == Channel.Control) OnControl(control.ToArray());
                control.SetLength(0);
                channel = -1;
            }
        }

        private void OnControl(byte[] json)
        {
            try
            {
                if (JsonNode.Parse(json) is JsonObject o && o["audio"] is JsonValue on && on.TryGetValue(out bool value)) SetAudio(value);
            }
            catch (Exception) { /* not JSON: ignore it */ }
        }

        private void SetAudio(bool on)
        {
            lock (audioLock)
            {
                if (on && audio is null && !done.IsCancellationRequested)
                {
                    // Stopping the docker exec doesn't stop what runs in the container: the shell ends the
                    // recording itself once its stdin closes (when msc stops the exec, or exits).
                    audio = Exec(container, ["sh", "-c", $"parec -d desk.monitor --format=s16le --rate={AudioRate} --channels=1 --latency-msec=40 & p=$!; cat >/dev/null; kill $p"], input: true);
                    if (audio is not null)
                    {
                        _ = Pipe(audio);
                        Log.Write($"remote desktop {sid[..8]} sound on");
                    }
                }
                else if (!on && audio is not null)
                {
                    Stop(audio);
                    audio = null;
                    Log.Write($"remote desktop {sid[..8]} sound off");
                }
            }
        }

        /// <summary>Sends the recording in chunks of about 50 ms, whole samples only, and skips silence (the virtual output gives exact zeros when nothing plays).</summary>
        private async Task Pipe(Process recorder)
        {
            var chunk = new byte[AudioRate * 2 / 20];
            var filled = 0;
            try
            {
                var output = recorder.StandardOutput.BaseStream;
                while (true)
                {
                    var n = await output.ReadAsync(chunk.AsMemory(filled), done.Token);
                    if (n == 0) break;
                    filled += n;
                    if (filled < chunk.Length) continue;
                    if (chunk.AsSpan().ContainsAnyExcept((byte)0)) await Send(Channel.Audio, chunk);
                    filled = 0;
                }
            }
            catch (Exception) when (done.IsCancellationRequested || recorder.HasExited) { /* the session or the sound ended */ }
            catch (Exception error)
            {
                Log.Write($"remote desktop {sid[..8]} sound stopped: {error.Message}");
            }
        }
    }
}
