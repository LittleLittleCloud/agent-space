using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc.Tests;

[Collection("agent-space home")]
public class CapabilitiesTests
{
    private const string OnePixelPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    private static readonly ConnectorConfig Config = new() { MachineId = "m-test", Name = "Test Mac", Secret = "s", Server = "http://localhost" };

    private static void Reset()
    {
        foreach (var kind in Grants.Kinds) Grants.Set(kind, null);
        try { File.Delete(EgoBrowser.StateFile); } catch { }
    }

    [Fact]
    public async Task HostModeIsOffUntilAllowedHereForThisPairingAndUntilItExpires()
    {
        Reset();
        var host = HostBackend.Instance;
        Assert.Null(Capabilities.Computer(host, Config));
        var off = await Assert.ThrowsAsync<JobError>(() => Capabilities.HandleComputer(host, Config, new JsonObject { ["action"] = "screenshot" }));
        Assert.Equal("unsupported", off.Code);
        Assert.Contains("msc set computer on", off.Message);

        Grants.Set(Grants.Browser, new Grant("another-machine", Jobs.Now, null));
        Assert.Null(Capabilities.Browser(host, Config));
        Grants.Set(Grants.Browser, new Grant(Config.MachineId, Jobs.Now, Jobs.Now - 1));
        Assert.Null(Capabilities.Browser(host, Config));
        Grants.Set(Grants.Browser, new Grant(Config.MachineId, Jobs.Now, Jobs.Now + 60_000));
        Assert.NotNull(Capabilities.Browser(host, Config));

        var info = new JsonObject();
        Capabilities.Describe(info, host, Config);
        Assert.Equal("host", (string?)info["browser"]);
        Assert.Null(info["computer"]);
        Reset();
    }

    [Fact]
    public void ContainerModeNeverUsesTheHostsScreenOrBrowser()
    {
        Reset();
        // Even with the host's grants on (from before modes, or set by hand), container mode uses only its container.
        Grants.Set(Grants.Computer, new Grant(Config.MachineId, Jobs.Now, null));
        Grants.Set(Grants.Browser, new Grant(Config.MachineId, Jobs.Now, null));
        var fake = new FakeBackend();
        Assert.Null(Capabilities.Computer(fake, Config));
        Assert.Null(Capabilities.Browser(fake, Config));
        Reset();
    }

    [Fact]
    public async Task HostModesSwitchesCanOnlyBeTurnedOnInHostMode()
    {
        Reset();
        var config = new ConnectorConfig { MachineId = Config.MachineId, Name = Config.Name, Secret = "s", Server = "http://localhost", Settings = new MachineSettings { Mode = Modes.Container } };
        ConfigStore.Save(config);
        try
        {
            var error = await Assert.ThrowsAsync<UserError>(() => Capabilities.Allow(Grants.Shell, config, null, _ => { }));
            Assert.Contains("msc set mode host", error.Message);
            Assert.Null(Grants.Get(Grants.Shell));
        }
        finally
        {
            File.Delete(Paths.ConfigFile);
            Reset();
        }
    }

    /// <summary>A container backend that isn't set up (no Ensure yet): no desktop or browser of its own.</summary>
    private sealed class FakeBackend : IExecutionBackend
    {
        public string Id => "docker";
        public string JobPath(string jobId) => "";
        public string Workspace => "/workspace";
        public Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null) => Task.FromResult(false);
        public Task<bool> IsRunning(ConnectorConfig config) => Task.FromResult(false);
        public Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command) => throw new NotSupportedException();
        public Task Signal(ConnectorConfig config, long pid, string signal, long startedAt = 0) => Task.CompletedTask;
        public Task<HashSet<string>?> LiveJobs(ConnectorConfig config, IReadOnlyList<JsonObject> jobs) => Task.FromResult<HashSet<string>?>([]);
        public Task EndRunner(ConnectorConfig config, JsonObject job) => Task.CompletedTask;
        public Task<BackendStatus> Status(ConnectorConfig config) => Task.FromResult(new BackendStatus("missing", false, new JsonObject()));
        public Task Remove(string machineId) => Task.CompletedTask;
        public Task<List<Check>> Diagnose(ConnectorConfig config, MachineSettings settings) => Task.FromResult(new List<Check>());
    }

    [Fact]
    public void ReadsScreenshotTypeAndSizeFromTheBytes()
    {
        var png = CuaComputer.ImageInfo(Convert.FromBase64String(OnePixelPng));
        Assert.Equal(("image/png", ((int, int)?)(1, 1)), (png.Mime, png.Size));
        // SOI, an APP0 segment to skip, then SOF0 with height 32 and width 64.
        byte[] jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0x01];
        var info = CuaComputer.ImageInfo(jpeg);
        Assert.Equal(("image/jpeg", ((int, int)?)(64, 32)), (info.Mime, info.Size));
    }

    [Fact]
    public void ScalesScreenshotCoordinatesToScreenPointsKeepingTheShape()
    {
        var retina = CuaComputer.Scale.For(1512, 982);
        Assert.Equal((1280, 831), (retina.Width, retina.Height));
        Assert.Equal((756, 492), retina.ToScreen(640, 416));
        Assert.Equal((640, 416), retina.FromScreen(756, 492));
        Assert.Equal((1512, 982), retina.ToScreen(1280, 831));
        var small = CuaComputer.Scale.For(1024, 768);
        Assert.Equal((1024, 768, 100, 200), (small.Width, small.Height, small.ToScreen(100, 200).X, small.ToScreen(100, 200).Y));
    }

    [Fact]
    public async Task ComputerActionsBecomeComputerServerCommands()
    {
        Reset();
        var commands = new List<JsonObject>();
        using var server = FakeComputerServer(commands, out var url);
        Environment.SetEnvironmentVariable("MSC_CUA_URL", url);
        try
        {
            Grants.Set(Grants.Computer, new Grant(Config.MachineId, Jobs.Now, null));
            Task<JsonObject> Act(JsonObject p) => Capabilities.HandleComputer(HostBackend.Instance, Config, p);

            var shot = await Act(new JsonObject { ["action"] = "screenshot" });
            Assert.Equal("image/png", (string?)shot["image"]?["mimeType"]);
            Assert.Equal((1, 1), ((int)shot["width"]!, (int)shot["height"]!));

            await Act(new JsonObject { ["action"] = "click", ["x"] = 10, ["y"] = 20, ["count"] = 2 });
            await Act(new JsonObject { ["action"] = "key", ["keys"] = "cmd+S" });
            await Act(new JsonObject { ["action"] = "key", ["keys"] = "enter" });
            await Act(new JsonObject { ["action"] = "scroll", ["x"] = 5, ["y"] = 6, ["dy"] = 3 });
            await Act(new JsonObject { ["action"] = "type", ["text"] = "hi" });
            var size = await Act(new JsonObject { ["action"] = "screen_size" });
            Assert.InRange((int)size["width"]!, 1, CuaComputer.MaxWidth);

            Assert.Equal(
                ["screenshot", "double_click", "hotkey", "press_key", "move_cursor", "scroll", "type_text"],
                commands.Select(c => (string)c["command"]!).ToArray());
            Assert.Equal("""["cmd","s"]""", commands[2]["params"]!["keys"]!.ToJsonString());
            Assert.Equal(-3, (int)commands[5]["params"]!["y"]!);

            var failed = await Assert.ThrowsAsync<JobError>(() => Act(new JsonObject { ["action"] = "move", ["x"] = -1, ["y"] = 0 }));
            Assert.Contains("off screen", failed.Message);
            await Assert.ThrowsAsync<JobError>(() => Act(new JsonObject { ["action"] = "run_command" }));
            Assert.True(Capabilities.LastComputerUse > 0);
        }
        finally
        {
            Environment.SetEnvironmentVariable("MSC_CUA_URL", null);
            Reset();
        }
    }

    [Fact]
    public async Task BrowserScriptsRunAgainstTheEgoApiAndKeepTheSpace()
    {
        if (OperatingSystem.IsWindows() || Proc.Which("node") is null) return;
        Reset();
        var dir = Directory.CreateTempSubdirectory("fake-ego-").FullName;
        Environment.SetEnvironmentVariable("MSC_EGO_BROWSER", FakeEgoBrowser(dir));
        try
        {
            var browser = EgoBrowser.ForMachine(Config);
            var opened = await browser.Open("https://example.com/");
            Assert.Equal(42, (long)opened["spaceId"]!);
            Assert.Equal("https://example.com/", (string?)opened["url"]);
            Assert.Equal("p1", browser.SavedPage);

            var snap = await browser.Snapshot(full: true);
            Assert.Contains("textbox [ref=21]", (string?)snap["snapshot"]);

            // Handed to the person: other actions say so; open takes it back and moves to the page they used.
            await browser.HandOff();
            var waiting = await Assert.ThrowsAsync<JobError>(() => browser.Snapshot(false));
            Assert.Contains("handed to the person", waiting.Message);
            var back = await browser.Open(null);
            Assert.Equal("p3", (string?)back["page"]);
            Assert.Equal("p3", browser.SavedPage);

            const string sneaky = "\"); require('fs').writeFileSync('/tmp/pwned', ''); (\"";
            await browser.Fill("@21", sneaky);
            var value = await browser.Evaluate("document.title + '!'");
            Assert.Equal("Example!", (string?)value["value"]);

            var shot = await browser.Screenshot();
            Assert.Equal((1, 1), (shot.Width, shot.Height));

            var error = await Assert.ThrowsAsync<JobError>(() => browser.Click("#missing"));
            Assert.Contains("no element #missing", error.Message);

            await browser.Finish();
            Assert.Null(browser.SavedPage);
            await browser.Open(null);

            var calls = File.ReadAllLines(Path.Combine(dir, "calls.log"));
            Assert.Contains(calls, c => c == $"fill @21 {sneaky}");
            Assert.Equal(["create agent-space Test Mac", "goto p1 https://example.com/", "use agent-space Test Mac"], calls.Take(3).ToArray());
            Assert.Contains("takeover agent-space Test Mac", calls);
            Assert.Contains("finish", calls);
            Assert.Equal("create agent-space Test Mac", calls[^1]);
            Assert.Contains((await browser.Diagnose()), c => c.Status == CheckStatus.Ok);
        }
        finally
        {
            Environment.SetEnvironmentVariable("MSC_EGO_BROWSER", null);
            Reset();
        }
    }

    /// <summary>A stand-in for ego-browser: runs the script as an ES module in Node against a stub of the 2.3 TaskSpace/Page API, printing to stderr like the real one.</summary>
    private static string FakeEgoBrowser(string dir)
    {
        string J(string v) => System.Text.Json.JsonSerializer.Serialize(v);
        File.WriteAllText(Path.Combine(dir, "prelude.mjs"), $$"""
            const fs = await import("node:fs");
            const log = (s) => fs.appendFileSync({{J(Path.Combine(dir, "calls.log"))}}, s + "\n");
            const spacesFile = {{J(Path.Combine(dir, "spaces.json"))}};
            const spaces = () => (fs.existsSync(spacesFile) ? JSON.parse(fs.readFileSync(spacesFile, "utf8")) : []);
            const save = (list) => fs.writeFileSync(spacesFile, JSON.stringify(list));
            let current = "about:blank";
            const makePage = (label) => ({
              label,
              url: async () => current,
              title: async () => "Example",
              goto: async (u) => { current = u; log("goto " + label + " " + u); },
              snapshot: async (o) => { log("snapshot " + JSON.stringify(o ?? null)); return "textbox [ref=21]"; },
              fill: async (t, v) => log("fill " + t + " " + v),
              click: async (t) => { if (t === "#missing") throw new Error("no element #missing"); log("click " + t); },
              waitForSelector: async (s) => log("wait " + s),
              screenshot: async (o) => { const bad = Object.keys(o ?? {}).filter((k) => !["path", "fullPage", "clip", "scale", "raw"].includes(k)); if (bad.length) throw new Error("page.screenshot received unknown option: " + bad[0]); const path = o.path; fs.writeFileSync(path, Buffer.from("{{OnePixelPng}}", "base64")); return path; },
              evaluate: async (src) => { if (typeof src !== "string") throw new Error("expected a string"); globalThis.document = { title: "Example" }; return (0, eval)(src); },
            });
            const makeTask = (s) => ({
              spaceId: s.id, name: s.name, ownership: s.ownership,
              page: (label) => makePage(label),
              userPage: () => makePage("p3"),
              newPage: async () => makePage("p2"),
              finish: async () => { save(spaces().filter((x) => x.id !== s.id)); log("finish"); },
              handOff: async () => { save(spaces().map((x) => (x.id === s.id ? { ...x, ownership: "agentDelegatedToUser" } : x))); log("handoff"); },
            });
            const find = (name) => spaces().find((x) => x.name === name);
            globalThis.listTaskSpaces = async () => spaces();
            globalThis.createTaskSpace = async (name) => { const s = { id: 42, name, ownership: "agent" }; save([...spaces(), s]); log("create " + name); return makeTask(s); };
            globalThis.useTaskSpace = async (name) => { log("use " + name); return makeTask(find(name)); };
            globalThis.claimTaskSpace = async (name) => makeTask(find(name));
            globalThis.takeOverTaskSpace = async (name) => {
              save(spaces().map((x) => (x.name === name ? { ...x, ownership: "agent" } : x)));
              log("takeover " + name);
              return makeTask(find(name));
            };
            """);
        var script = Path.Combine(dir, "ego-browser");
        File.WriteAllText(script, $"""
            #!/bin/sh
            if [ "$1" = "skill" ]; then echo "guide"; echo "{EgoBrowser.GuideEnd} v2.3.1"; exit 0; fi
            cat > "{dir}/last.js"
            cat "{dir}/prelude.mjs" "{dir}/last.js" > "{dir}/run.mjs"
            exec node "{dir}/run.mjs" 1>&2
            """);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return script;
    }

    /// <summary>A stand-in for computer-server's POST /cmd, answering like it does (one "data:" line).</summary>
    private static HttpListener FakeComputerServer(List<JsonObject> commands, out string url)
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        url = $"http://127.0.0.1:{port}";
        var listener = new HttpListener();
        listener.Prefixes.Add(url + "/");
        listener.Start();
        _ = Task.Run(async () =>
        {
            while (listener.IsListening)
            {
                HttpListenerContext ctx;
                try { ctx = await listener.GetContextAsync(); } catch { return; }
                var body = JsonNode.Parse(await new StreamReader(ctx.Request.InputStream).ReadToEndAsync()) as JsonObject ?? [];
                lock (commands) commands.Add(body);
                var p = body["params"] as JsonObject ?? [];
                JsonObject answer = (string?)body["command"] switch
                {
                    "screenshot" => new() { ["success"] = true, ["image_data"] = OnePixelPng, ["format"] = "png" },
                    "get_screen_size" => new() { ["success"] = true, ["size"] = new JsonObject { ["width"] = 1280, ["height"] = 800 } },
                    "move_cursor" when (int?)p["x"] < 0 => new() { ["success"] = false, ["error"] = "off screen" },
                    _ => new() { ["success"] = true },
                };
                var bytes = Encoding.UTF8.GetBytes($"data: {answer.ToJsonString()}\n\n");
                ctx.Response.ContentType = "text/plain";
                await ctx.Response.OutputStream.WriteAsync(bytes);
                ctx.Response.Close();
            }
        });
        return listener;
    }
}
