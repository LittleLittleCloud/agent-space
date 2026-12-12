// Browser use through ego lite (https://github.com/citrolabs/ego-lite), a desktop Chromium for agents
// on macOS and Windows. Its CLI runs a JavaScript module from stdin (ego-browser nodejs) against Task
// Spaces and Pages (usage guide 2.3: createTaskSpace / useTaskSpace / claimTaskSpace / takeOverTaskSpace
// by name, task.page(label)). msc writes every script itself from a fixed set of actions, so the space
// never gets to run arbitrary Node.js on the computer; only Evaluate's expression is the caller's, and it
// runs inside the page.
//
// Each machine gets one Space, named after the machine; the label of the Page in use is kept in
// browser.json. Results come back on one stdout line starting with "@@msc ".
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public sealed class EgoBrowser(string machineId, string machineName) : IBrowserUse
{
    public const string Marker = "@@msc ";
    public const string GuideEnd = "[ego-browser:skill] end of guide";
    private const int MaxSnapshotChars = 60_000;

    public static EgoBrowser ForMachine(ConnectorConfig config) => new(config.MachineId, config.Name);

    public string Where => "host";

    /// <summary>The Space's name: one per machine.</summary>
    public string SpaceName => $"agent-space {machineName}";

    /// <summary>
    /// MSC_EGO_BROWSER overrides the CLI (tests use a fake one). ego lite puts it in ~/.local/bin, which a
    /// login service's PATH often lacks, so look there too.
    /// </summary>
    public static string? Cli
    {
        get
        {
            if (Environment.GetEnvironmentVariable("MSC_EGO_BROWSER") is { Length: > 0 } path) return path;
            if (Proc.Which("ego-browser") is { } found) return found;
            var local = Path.Combine(Paths.UserHome, ".local", "bin", OperatingSystem.IsWindows() ? "ego-browser.exe" : "ego-browser");
            return File.Exists(local) ? local : null;
        }
    }

    public static string StateFile => Path.Combine(Paths.Home, "browser.json");

    /// <summary>The label of the Page msc works in (p1 unless a hand-back moved it), or null before the first open.</summary>
    internal string? SavedPage
    {
        get
        {
            try { return (string?)(JsonNode.Parse(File.ReadAllText(StateFile)) as JsonObject)?[machineId]?["page"]; }
            catch { return null; }
        }
        set
        {
            JsonObject all;
            try { all = JsonNode.Parse(File.ReadAllText(StateFile)) as JsonObject ?? []; } catch { all = []; }
            if (value is null) all.Remove(machineId); else all[machineId] = new JsonObject { ["space"] = SpaceName, ["page"] = value };
            Directory.CreateDirectory(Paths.Home);
            File.WriteAllText(StateFile, all.ToJsonString());
        }
    }

    /// <summary>A JavaScript literal for a value (strings are JSON-escaped, so they can't break out).</summary>
    internal static string Js(string? value) => value is null ? "null" : JsonValue.Create(value).ToJsonString();

    /// <summary>
    /// The script around one action: finds the machine's Space by name (creates it, claims it back after
    /// finish, or, only for open, takes it over after a hand-off), picks the Page, runs the body, prints the result.
    /// </summary>
    internal string Script(string body, bool takeOver)
    {
        return $$"""
            const __out = (r) => console.log({{Js(Marker)}} + JSON.stringify(r));
            try {
              const NAME = {{Js(SpaceName)}};
              const entry = (await listTaskSpaces()).find((s) => s.name === NAME);
              let task = null, page = null;
              if (!entry) task = await createTaskSpace(NAME);
              else if (entry.ownership === "user") task = await claimTaskSpace(NAME);
              else if (entry.ownership === "agentDelegatedToUser") {
                if ({{(takeOver ? "true" : "false")}}) { task = await takeOverTaskSpace(NAME); page = task.userPage(); }
              }
              else task = await useTaskSpace(NAME);
              if (!task) {
                __out({ error: "The browser is handed to the person at the computer. Once they say they are done, call open to take it back." });
              } else {
                page = page ?? task.page({{Js(SavedPage ?? "p1")}});
                const info = async (extra) => ({ spaceId: task.spaceId, page: page.label, url: await page.url(), title: await page.title(), ...extra });
                {{body}}
              }
            } catch (e) {
              __out({ error: String((e && e.message) || e) });
            }
            """;
    }

    internal async Task<JsonObject> Run(string body, int timeoutMs = 60_000, bool takeOver = false)
    {
        var cli = Cli ?? throw new JobError("browser", "ego lite's ego-browser command is not on this computer. Install ego lite (https://github.com/citrolabs/ego-lite) and run: msc allow browser");
        var result = await Proc.Run(cli, ["nodejs"], TimeSpan.FromMilliseconds(timeoutMs), stdin: Script(body, takeOver));
        // ego-browser forwards the script's console.log to stderr (2.3.1); look at both streams.
        var line = (result.Stdout + "\n" + result.Stderr).Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.StartsWith(Marker));
        if (line is null)
        {
            var detail = (result.Stderr.Length > 0 ? result.Stderr : result.Stdout).Trim();
            throw new JobError("browser", $"ego-browser returned no result (exit {result.Code}){(detail.Length > 0 ? ": " + (detail.Length > 500 ? detail[..500] : detail) : "")}");
        }
        var answer = JsonNode.Parse(line[Marker.Length..]) as JsonObject ?? throw new JobError("browser", "ego-browser sent an unreadable result.");
        if ((string?)answer["error"] is { } error) throw new JobError("browser", error);
        if ((string?)answer["page"] is { Length: > 0 } label && label != SavedPage) SavedPage = label;
        return answer;
    }

    public Task<JsonObject> Open(string? url) => Run(url is null
        ? "__out(await info({}));"
        : $"await page.goto({Js(url)}); __out(await info({{}}));", takeOver: true);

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
        // ego 2.3.1 writes a PNG of the viewport (it takes only path / fullPage / clip / scale / raw); the
        // bytes say what we actually got.
        var file = Path.Combine(Path.GetTempPath(), $"msc-shot-{Guid.NewGuid():N}.png");
        try
        {
            // A Page that hasn't rendered a frame yet times out once; ego's advice is to wait for load and retry once.
            await Run($$"""
                try { await page.screenshot({ path: {{Js(file)}} }); }
                catch (e) {
                  if (!String((e && e.message) || e).includes("captureScreenshot")) throw e;
                  await page.waitForLoadState();
                  await page.screenshot({ path: {{Js(file)}} });
                }
                __out(await info({}));
                """, 75_000);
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
        const value = await page.evaluate({{Js(expression)}});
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
        SavedPage = null;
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
            ? Check.Ok("browser", "Browser use", $"ego lite answers ({cli}); Space \"{SpaceName}\"")
            : Check.Fail("browser", "Browser use", $"ego-browser skill didn't finish its guide (exit {guide.Code}): {(guide.Stdout.Length > 200 ? guide.Stdout[..200] : guide.Stdout)}", "Open ego lite and finish its onboarding, then run: ego-browser skill"));
        return checks;
    }
}
