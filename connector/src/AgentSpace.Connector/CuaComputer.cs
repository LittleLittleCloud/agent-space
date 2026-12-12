// Computer use on the host through cua's computer-server (https://github.com/trycua/cua): msc installs
// it into a uv venv under ~/.agent-space/cua, starts it on 127.0.0.1 at a random port when the first
// computer call comes, and stops it after 10 idle minutes or when the permission ends.
//
// computer-server has no token check in local mode, so msc binds it to loopback on a fresh port, runs it
// only while computer use is allowed and in use, and forwards only the fixed mouse, keyboard and
// screenshot commands below (never its run_command, file or window commands).
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public sealed class CuaComputer : IComputerUse
{
    public static readonly CuaComputer Host = new();

    /// <summary>Screenshots and coordinates are scaled to this size; computer-server maps them to the real screen.</summary>
    public const int Width = 1280, Height = 800;
    public const string Package = "cua-computer-server";
    private static readonly TimeSpan IdleStop = TimeSpan.FromMinutes(10);

    private readonly SemaphoreSlim startLock = new(1, 1);
    private Process? process;
    private string? baseUrl;
    private long lastUsed;
    private Timer? idleTimer;

    public string Where => "host";

    public static string VenvDir => Path.Combine(Paths.Home, "cua");
    public static string Python => OperatingSystem.IsWindows() ? Path.Combine(VenvDir, "Scripts", "python.exe") : Path.Combine(VenvDir, "bin", "python");
    public static bool Installed => File.Exists(Python);

    /// <summary>Tests and a computer-server run by hand: MSC_CUA_URL points at it and msc starts nothing.</summary>
    private static string? ExternalUrl => Environment.GetEnvironmentVariable("MSC_CUA_URL") is { Length: > 0 } url ? url.TrimEnd('/') : null;

    /// <summary>Creates the venv and installs computer-server (msc allow computer runs this; it downloads ~100 MB).</summary>
    public static async Task Install(Action<string> progress)
    {
        if (ExternalUrl is not null) return;
        var uv = Proc.Which("uv") ?? throw new UserError("Computer use needs uv to install cua's computer-server. Install uv (https://docs.astral.sh/uv/), then run this again.");
        if (!Installed)
        {
            progress("Creating a Python 3.12 environment in " + VenvDir);
            var venv = await Proc.Run(uv, ["venv", VenvDir, "--python", "3.12"], TimeSpan.FromMinutes(5), progress);
            if (!venv.Ok) throw new UserError($"uv venv failed: {venv.Stderr}");
        }
        progress($"Installing {Package}…");
        var pip = await Proc.Run(uv, ["pip", "install", "--python", Python, "--upgrade", Package], TimeSpan.FromMinutes(10), progress);
        if (!pip.Ok) throw new UserError($"Installing {Package} failed: {pip.Stderr}");
    }

    private static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private async Task<string> Ensure()
    {
        Interlocked.Exchange(ref lastUsed, Jobs.Now);
        if (ExternalUrl is { } external) return external;
        if (process is { HasExited: false } && baseUrl is not null) return baseUrl;
        await startLock.WaitAsync();
        try
        {
            if (process is { HasExited: false } && baseUrl is not null) return baseUrl;
            if (!Installed) throw new JobError("computer", "cua's computer-server is not installed on this computer. The owner runs there: msc allow computer");
            var port = FreePort();
            var info = new ProcessStartInfo(Python) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (var arg in new[] { "-m", "computer_server", "--host", "127.0.0.1", "--port", port.ToString(), "--width", Width.ToString(), "--height", Height.ToString(), "--log-level", "warning" })
                info.ArgumentList.Add(arg);
            info.Environment["CUA_TELEMETRY"] = "0";
            info.Environment["DO_NOT_TRACK"] = "1";
            info.Environment.Remove("CONTAINER_NAME");
            var started = Process.Start(info) ?? throw new JobError("computer", "Couldn't start computer-server.");
            started.OutputDataReceived += (_, e) => { if (e.Data is { Length: > 0 } l) Log.Write($"computer-server: {l}"); };
            started.ErrorDataReceived += (_, e) => { if (e.Data is { Length: > 0 } l) Log.Write($"computer-server: {l}"); };
            started.BeginOutputReadLine();
            started.BeginErrorReadLine();
            var url = $"http://127.0.0.1:{port}";
            using var http = Http.Client(TimeSpan.FromSeconds(2));
            for (var i = 0; i < 60; i++)
            {
                if (started.HasExited) throw new JobError("computer", $"computer-server exited at start (code {started.ExitCode}); see {Paths.LogFile}.");
                try
                {
                    if ((await http.GetAsync($"{url}/status")).IsSuccessStatusCode)
                    {
                        process = started;
                        baseUrl = url;
                        idleTimer ??= new Timer(_ => StopIfIdle(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
                        Log.Write($"computer-server started on {url}");
                        return url;
                    }
                }
                catch (HttpRequestException) { }
                catch (TaskCanceledException) { }
                await Task.Delay(500);
            }
            try { started.Kill(entireProcessTree: true); } catch { /* gone */ }
            throw new JobError("computer", "computer-server didn't start within 30 s.");
        }
        finally
        {
            startLock.Release();
        }
    }

    private void StopIfIdle()
    {
        if (process is null) return;
        var config = ConfigStore.Load();
        var allowed = config is not null && Grants.Active(Grants.Computer, config.MachineId) is not null;
        if (!allowed || Jobs.Now - Interlocked.Read(ref lastUsed) > IdleStop.TotalMilliseconds) _ = Stop();
    }

    public Task Stop()
    {
        var running = process;
        process = null;
        baseUrl = null;
        if (running is { HasExited: false })
        {
            try { running.Kill(entireProcessTree: true); } catch { /* gone */ }
            Log.Write("computer-server stopped");
        }
        running?.Dispose();
        return Task.CompletedTask;
    }

    /// <summary>One computer-server command. It answers with a single "data: {json}" line.</summary>
    internal async Task<JsonObject> Cmd(string command, JsonObject? args = null)
    {
        var url = await Ensure();
        using var http = Http.Client(TimeSpan.FromSeconds(30));
        var body = new JsonObject { ["command"] = command, ["params"] = args ?? [] };
        using var response = await http.PostAsync($"{url}/cmd", new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"));
        var text = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode) throw new JobError("computer", $"computer-server answered HTTP {(int)response.StatusCode}: {Trim(text)}");
        var line = text.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.StartsWith("data:")) ?? text;
        var result = JsonNode.Parse(line.StartsWith("data:") ? line[5..] : line) as JsonObject ?? throw new JobError("computer", "computer-server sent no result.");
        if ((bool?)result["success"] != true) throw new JobError("computer", $"{command} failed: {(string?)result["error"] ?? "unknown error"}");
        return result;
    }

    private static string Trim(string s) => s.Length > 300 ? s[..300] : s;

    public async Task<Screenshot> Screenshot()
    {
        // JPEG keeps a 1280×800 screen around 100–200 KB, well under what one WebSocket frame should carry.
        var result = await Cmd("screenshot", new JsonObject { ["format"] = "jpeg", ["quality"] = 75 });
        var data = (string?)result["image_data"] ?? throw new JobError("computer", "The screenshot was empty.");
        return Shot(Convert.FromBase64String(data), data);
    }

    /// <summary>A screenshot from image bytes: type and size read from the bytes themselves.</summary>
    internal static Screenshot Shot(byte[] bytes, string? base64 = null)
    {
        var (mime, size) = ImageInfo(bytes);
        return new Screenshot(base64 ?? Convert.ToBase64String(bytes), mime, size?.Item1 ?? 0, size?.Item2 ?? 0);
    }

    /// <summary>MIME type and width/height of a PNG (IHDR) or JPEG (SOFn marker).</summary>
    internal static (string Mime, (int, int)? Size) ImageInfo(byte[] b)
    {
        int Be16(int at) => (b[at] << 8) | b[at + 1];
        if (b.Length >= 24 && b[0] == 0x89 && b[1] == (byte)'P')
            return ("image/png", ((Be16(16) << 16) | Be16(18), (Be16(20) << 16) | Be16(22)));
        if (b.Length >= 4 && b[0] == 0xFF && b[1] == 0xD8)
        {
            var i = 2;
            while (i + 9 < b.Length)
            {
                if (b[i] != 0xFF) { i++; continue; }
                var marker = b[i + 1];
                if (marker is >= 0xC0 and <= 0xCF and not 0xC4 and not 0xC8 and not 0xCC)
                    return ("image/jpeg", (Be16(i + 7), Be16(i + 5)));
                i += 2 + Be16(i + 2);
            }
            return ("image/jpeg", null);
        }
        return ("image/png", null);
    }

    public async Task<(int Width, int Height)> ScreenSize()
    {
        var size = (await Cmd("get_screen_size"))["size"];
        return ((int?)size?["width"] ?? Width, (int?)size?["height"] ?? Height);
    }

    public async Task<(int X, int Y)> CursorPosition()
    {
        var position = (await Cmd("get_cursor_position"))["position"];
        return ((int?)position?["x"] ?? 0, (int?)position?["y"] ?? 0);
    }

    private static JsonObject At(int x, int y) => new() { ["x"] = x, ["y"] = y };

    public async Task Click(int x, int y, string button, int count)
    {
        switch (button, count)
        {
            case ("left", 1): await Cmd("left_click", At(x, y)); break;
            case ("left", 2): await Cmd("double_click", At(x, y)); break;
            case ("left", _): await Cmd("double_click", At(x, y)); await Cmd("left_click", At(x, y)); break;
            case ("right", _): await Cmd("right_click", At(x, y)); break;
            case ("middle", _):
                await Cmd("move_cursor", At(x, y));
                await Cmd("mouse_down", new JsonObject { ["x"] = x, ["y"] = y, ["button"] = "middle" });
                await Cmd("mouse_up", new JsonObject { ["x"] = x, ["y"] = y, ["button"] = "middle" });
                break;
            default: throw new JobError("invalid_input", $"Unknown button \"{button}\" (left, right or middle).");
        }
    }

    public Task Move(int x, int y) => Cmd("move_cursor", At(x, y));

    public async Task Drag(int fromX, int fromY, int toX, int toY)
    {
        await Cmd("move_cursor", At(fromX, fromY));
        await Cmd("drag_to", new JsonObject { ["x"] = toX, ["y"] = toY, ["button"] = "left", ["duration"] = 0.5 });
    }

    public async Task Scroll(int x, int y, int dx, int dy)
    {
        await Cmd("move_cursor", At(x, y));
        // computer-server: positive y scrolls up.
        await Cmd("scroll", new JsonObject { ["x"] = dx, ["y"] = -dy });
    }

    public Task Type(string text) => Cmd("type_text", new JsonObject { ["text"] = text });

    public Task Key(string keys)
    {
        var parts = keys.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(k => k.ToLowerInvariant()).ToArray();
        if (parts.Length == 0) throw new JobError("invalid_input", "keys is empty.");
        return parts.Length == 1
            ? Cmd("press_key", new JsonObject { ["key"] = parts[0] })
            : Cmd("hotkey", new JsonObject { ["keys"] = new JsonArray(parts.Select(p => (JsonNode)p).ToArray()) });
    }

    public Task<List<Check>> Diagnose()
    {
        var checks = new List<Check>();
        if (ExternalUrl is { } external)
        {
            checks.Add(Check.Ok("computer", "Computer use", $"Uses the computer-server at {external} (MSC_CUA_URL)"));
            return Task.FromResult(checks);
        }
        if (!Installed)
        {
            checks.Add(Check.Fail("computer", "Computer use", $"Allowed, but computer-server is not installed in {VenvDir}.", "Run: msc allow computer (installs it; needs uv)."));
            return Task.FromResult(checks);
        }
        checks.Add(Check.Ok("computer", "Computer use", process is { HasExited: false } ? $"computer-server running on {baseUrl}" : "computer-server installed; starts on the first call"));
        if (OperatingSystem.IsMacOS())
            checks.Add(Check.Ok("computer-permissions", "Computer use permissions",
                $"macOS needs Accessibility and Screen Recording for {Python}; if clicks or screenshots fail, allow it in System Settings → Privacy & Security."));
        return Task.FromResult(checks);
    }
}
