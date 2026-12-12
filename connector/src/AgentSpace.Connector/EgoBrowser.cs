// Browser use through ego lite (https://github.com/citrolabs/ego-lite), a desktop Chromium for agents
// on macOS and Windows. Its CLI runs JavaScript from stdin (ego-browser nodejs) against Task Spaces and
// Pages. msc writes every script itself from a fixed set of actions, so the space never gets to run
// arbitrary Node.js on the computer; only Evaluate's expression is the caller's, and it runs inside the page.
//
// Each machine gets one Space (named after the machine, resumed by its id, kept in browser.json).
// Results come back on one stdout line starting with "@@msc ".
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public sealed class EgoBrowser(string machineId, string machineName) : IBrowserUse
{
    public const string Marker = "@@msc ";
    public const string GuideEnd = "[ego-browser:skill] end of guide";
    private const int MaxSnapshotChars = 60_000;

    public static EgoBrowser ForMachine(ConnectorConfig config) => new(config.MachineId, config.Name);

    public string Where => "host";

    /// <summary>MSC_EGO_BROWSER overrides the CLI (tests use a fake one).</summary>
    public static string? Cli => Environment.GetEnvironmentVariable("MSC_EGO_BROWSER") is { Length: > 0 } path ? path : Proc.Which("ego-browser");

    public static string StateFile => Path.Combine(Paths.Home, "browser.json");

    internal long? SavedSpace
    {
        get
        {
            try { return (long?)(JsonNode.Parse(File.ReadAllText(StateFile)) as JsonObject)?[machineId]; }
            catch { return null; }
        }
        set
        {
            JsonObject all;
            try { all = JsonNode.Parse(File.ReadAllText(StateFile)) as JsonObject ?? []; } catch { all = []; }
            if (value is null) all.Remove(machineId); else all[machineId] = value;
            Directory.CreateDirectory(Paths.Home);
            File.WriteAllText(StateFile, all.ToJsonString());
        }
    }

    /// <summary>A JavaScript literal for a value (strings are JSON-escaped, so they can't break out).</summary>
    internal static string Js(string? value) => value is null ? "null" : JsonValue.Create(value).ToJsonString();

    /// <summary>The script around one action: opens the Space and page p1, runs the body, prints the result.</summary>
    internal string Script(string body)
    {
        var space = SavedSpace is { } id ? id.ToString() : Js($"agent-space {machineName}");
        return $$"""
            const __out = (r) => console.log({{Js(Marker)}} + JSON.stringify(r));
            (async () => {
              try {
                const task = await taskSpace({{space}});
                let page;
                try { page = await task.page("p1"); } catch { page = null; }
                if (!page) page = await task.newPage();
                const info = async (extra) => ({ spaceId: task.spaceId, url: page.url(), title: await page.title(), ...extra });
                {{body}}
              } catch (e) {
                __out({ error: String((e && e.message) || e) });
              }
            })();
            """;
    }

    internal async Task<JsonObject> Run(string body, int timeoutMs = 60_000)
    {
        var cli = Cli ?? throw new JobError("browser", "ego lite's ego-browser command is not on this computer. Install ego lite (https://github.com/citrolabs/ego-lite) and run: msc allow browser");
        var result = await Proc.Run(cli, ["nodejs"], TimeSpan.FromMilliseconds(timeoutMs), stdin: Script(body));
        var line = result.Stdout.Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.StartsWith(Marker));
        if (line is null)
        {
            var detail = (result.Stderr.Length > 0 ? result.Stderr : result.Stdout).Trim();
            throw new JobError("browser", $"ego-browser returned no result (exit {result.Code}){(detail.Length > 0 ? ": " + (detail.Length > 500 ? detail[..500] : detail) : "")}");
        }
        var answer = JsonNode.Parse(line[Marker.Length..]) as JsonObject ?? throw new JobError("browser", "ego-browser sent an unreadable result.");
        if ((string?)answer["error"] is { } error) throw new JobError("browser", error);
        if ((long?)answer["spaceId"] is { } spaceId && spaceId != SavedSpace) SavedSpace = spaceId;
        return answer;
    }

    public Task<JsonObject> Open(string? url) => Run(url is null
        ? "__out(await info({}));"
        : $"await page.goto({Js(url)}); __out(await info({{}}));");

    public Task<JsonObject> Goto(string url) => Run($"await page.goto({Js(url)}); __out(await info({{}}));");

    public async Task<JsonObject> Snapshot(bool full)
    {
        var result = await Run($$"""
            const text = String(await page.snapshot({{(full ? "{ scope: 'full_page' }" : "undefined")}}));
            __out(await info({ snapshot: text.length > {{MaxSnapshotChars}} ? text.slice(0, {{MaxSnapshotChars}}) : text, truncated: text.length > {{MaxSnapshotChars}} }));
            """);
        return result;
    }

    public Task<JsonObject> Click(string target) => Run($"await page.click({Js(target)}); __out(await info({{}}));");

    public Task<JsonObject> Fill(string target, string value) => Run($"await page.fill({Js(target)}, {Js(value)}); __out(await info({{}}));");

    public Task<JsonObject> Wait(string selector, int timeoutMs) =>
        Run($"await page.waitForSelector({Js(selector)}, {{ timeout: {timeoutMs} }}); __out(await info({{}}));", timeoutMs + 30_000);

    public async Task<Screenshot> Screenshot()
    {
        // JPEG keeps it small enough for one WebSocket frame; the bytes say what we actually got.
        var file = Path.Combine(Path.GetTempPath(), $"msc-shot-{Guid.NewGuid():N}.jpg");
        try
        {
            await Run($"await page.screenshot({{ path: {Js(file)}, type: 'jpeg', quality: 75 }}); __out(await info({{}}));");
            return CuaComputer.Shot(await File.ReadAllBytesAsync(file));
        }
        catch (FileNotFoundException)
        {
            throw new JobError("browser", "ego-browser didn't write the screenshot.");
        }
        finally
        {
            try { File.Delete(file); } catch { /* not written */ }
        }
    }

    public Task<JsonObject> Evaluate(string expression) => Run($$"""
        const value = await page.evaluate((src) => { const v = (0, eval)(src); return v; }, {{Js(expression)}});
        let json;
        try { json = JSON.parse(JSON.stringify(value ?? null)); } catch { json = String(value); }
        __out(await info({ value: json }));
        """);

    public Task<JsonObject> HandOff() => Run("""
        const result = await info({ handedOff: true });
        __out(result);
        await task.handOff();
        """);

    public async Task<JsonObject> Finish()
    {
        var result = await Run("""
            const spaceId = task.spaceId;
            await task.finish({ keep: [] });
            __out({ spaceId, finished: true });
            """);
        SavedSpace = null;
        return result;
    }

    public async Task<List<Check>> Diagnose()
    {
        var checks = new List<Check>();
        var cli = Cli;
        if (cli is null)
        {
            checks.Add(Check.Fail("browser", "Browser use", "Allowed, but ego lite's ego-browser command is not on PATH.", "Install ego lite (https://github.com/citrolabs/ego-lite); on macOS and Windows only."));
            return checks;
        }
        var guide = await Proc.Run(cli, ["skill"], TimeSpan.FromSeconds(30));
        checks.Add(guide.Stdout.Contains(GuideEnd)
            ? Check.Ok("browser", "Browser use", $"ego lite answers ({cli}){(SavedSpace is { } id ? $"; Space {id}" : "")}")
            : Check.Fail("browser", "Browser use", $"ego-browser skill didn't finish its guide (exit {guide.Code}).", "Open ego lite once, then run: ego-browser skill"));
        return checks;
    }
}
