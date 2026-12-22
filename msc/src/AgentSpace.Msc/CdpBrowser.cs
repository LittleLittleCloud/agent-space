// msc browser, inside the work container (container mode; Chrome mounted from the computer): reads one JSON action on stdin,
// drives Chrome over the DevTools protocol (CDP, on 127.0.0.1 inside the container only) and prints one JSON line.
// Chrome runs on the container's desktop, so what the agent does shows on the remote desktop, and a person can
// take over there (signing in, a captcha). It starts on first use and keeps running with the desktop; its
// profile is in the home volume, so sign-ins survive the container being recreated.
//
// Element refs are "@" + Chrome's backend node id: stable while the element exists, and valid across calls
// without msc keeping any state. The page in use is remembered in /tmp (it goes with Chrome).
using System.Diagnostics;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public static class CdpBrowser
{
    public const int Port = 9222;
    /// <summary>Chrome from this computer's cache (Chrome.cs), mounted read-only by msc.</summary>
    public static string ChromePath => $"{Chrome.MountPath}/{Chrome.Version}/chrome";
    private const string StateFile = "/tmp/agentspace-browser-page";
    private const string Display = "/tmp/.X11-unix/X1";
    private const int MaxSnapshotChars = 60_000;

    private static string Profile => Path.Combine(Environment.GetEnvironmentVariable("HOME") ?? "/home/agent", ".config", "agentspace-chrome");

    public static async Task<int> Run(string[] args)
    {
        JsonObject result;
        var ok = true;
        try
        {
            var json = args.ElementAtOrDefault(1) is { Length: > 0 } arg ? arg : await Console.In.ReadToEndAsync();
            var p = JsonNode.Parse(json) as JsonObject ?? throw new JobError("invalid_input", "Expected a JSON object.");
            result = await Do(p);
        }
        catch (Exception error)
        {
            ok = false;
            result = new JsonObject { ["error"] = error is WebSocketException or HttpRequestException ? $"Chrome stopped answering: {error.Message}" : error.Message };
        }
        Console.Out.Write(result.ToJsonString());
        Console.Out.WriteLine();
        return ok ? 0 : 1;
    }

    private static async Task<JsonObject> Do(JsonObject p)
    {
        var action = (string?)p["action"] ?? "";
        if (action == "status")
            return new JsonObject { ["installed"] = File.Exists(ChromePath), ["running"] = await Version() is not null };
        if (!File.Exists(ChromePath)) throw new JobError("unavailable", $"Chrome {Chrome.Version} isn't in this container yet: msc downloads it on the computer the first time the browser is used. Try again in a minute.");

        await EnsureChrome();
        await using var page = await Page.Open(create: action is "open" or "goto");
        switch (action)
        {
            case "open":
                await page.Send("Page.bringToFront");
                if ((string?)p["url"] is { Length: > 0 } openUrl) await page.Navigate(openUrl);
                return await page.Info();
            case "goto":
                await page.Navigate(Need(p, "url"));
                return await page.Info();
            case "snapshot":
                return await page.Info(await Snapshot(page, (bool?)p["full"] ?? false));
            case "click":
                await Click(page, await page.Resolve(Need(p, "target")));
                return await page.Info();
            case "fill":
                await Fill(page, await page.Resolve(Need(p, "target")), (string?)p["value"] ?? "");
                return await page.Info();
            case "wait":
                await Wait(page, Need(p, "selector"), (int?)p["timeoutMs"] ?? 10_000);
                return await page.Info();
            case "screenshot":
                return await Screenshot(page);
            case "evaluate":
                return await page.Info(await Evaluate(page, Need(p, "expression")));
            case "handoff":
                // The person takes over on the remote desktop, where this page is now in front.
                await page.Send("Page.bringToFront");
                return await page.Info(new JsonObject { ["handedOff"] = true });
            case "finish":
                return await Finish(page);
            default:
                throw new JobError("invalid_input", $"Unknown browser action: {action}");
        }
    }

    private static string Need(JsonObject p, string name) =>
        (string?)p[name] is { Length: > 0 } value ? value : throw new JobError("invalid_input", $"The action needs {name}.");

    // ---- Chrome itself ----

    private static async Task<JsonObject?> Version()
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
            return JsonNode.Parse(await http.GetStringAsync($"http://127.0.0.1:{Port}/json/version")) as JsonObject;
        }
        catch { return null; }
    }

    /// <summary>Starts Chrome on the desktop when it isn't running, detached so it outlives this process.</summary>
    private static async Task EnsureChrome()
    {
        if (await Version() is not null) return;
        if (!File.Exists(Display)) throw new JobError("unavailable", "The desktop's display isn't running.");
        Directory.CreateDirectory(Profile);
        // A recreated container has a new host name: Chrome would think another computer holds the profile.
        foreach (var lockFile in new[] { "SingletonLock", "SingletonSocket", "SingletonCookie" })
            try { File.Delete(Path.Combine(Profile, lockFile)); } catch { /* not there */ }
        string[] flags =
        [
            "--no-sandbox", // the container is the sandbox: Chrome's own needs privileges it doesn't have here
            "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage", "--password-store=basic",
            // No bars about the flags above, and no "restore pages?" after the container was recreated.
            "--test-type", "--hide-crash-restore-bubble",
            $"--user-data-dir={Profile}", $"--remote-debugging-port={Port}", "--remote-debugging-address=127.0.0.1",
            // The whole 1280×800 desktop above jwm's taskbar (jwm doesn't maximize on Chrome's request).
            "--window-position=0,0", "--window-size=1280,772", "about:blank",
        ];
        var command = $"setsid {ChromePath} {string.Join(' ', flags.Select(ShellQuote))} >/tmp/chrome.log 2>&1 </dev/null &";
        using (var sh = Process.Start(new ProcessStartInfo("sh", ["-c", command]) { UseShellExecute = false })!)
            await sh.WaitForExitAsync();
        for (var i = 0; i < 150; i++)
        {
            if (await Version() is not null) return;
            await Task.Delay(100);
        }
        string log;
        try { log = File.ReadAllText("/tmp/chrome.log"); } catch { log = ""; }
        throw new JobError("browser", $"Chrome didn't start: {(log.Length > 600 ? log[^600..] : log).Trim()}");
    }

    private static string ShellQuote(string arg) => "'" + arg.Replace("'", "'\\''") + "'";

    // ---- One page, over its own DevTools socket ----

    private sealed class Page : IAsyncDisposable
    {
        private readonly ClientWebSocket socket = new();
        private readonly Dictionary<int, TaskCompletionSource<JsonObject>> pending = [];
        private readonly List<(string Method, TaskCompletionSource<JsonObject> Done)> waiters = [];
        private readonly CancellationTokenSource stop = new();
        private int nextId;
        private Task? reader;

        public string Id { get; private set; } = "";

        /// <summary>The page in use: the remembered one if it still exists, else the first, else a new one.</summary>
        public static async Task<Page> Open(bool create)
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
            var targets = (JsonNode.Parse(await http.GetStringAsync($"http://127.0.0.1:{Port}/json/list")) as JsonArray ?? [])
                .OfType<JsonObject>().Where(t => (string?)t["type"] == "page").ToList();
            string? saved = null;
            try { saved = File.ReadAllText(StateFile).Trim(); } catch { /* none yet */ }
            var target = targets.FirstOrDefault(t => (string?)t["id"] == saved) ?? targets.FirstOrDefault();
            if (target is null)
            {
                if (!create) throw new JobError("browser", "The browser has no page open; call open first.");
                using var response = await http.PutAsync($"http://127.0.0.1:{Port}/json/new?about:blank", null);
                target = JsonNode.Parse(await response.Content.ReadAsStringAsync()) as JsonObject ?? throw new JobError("browser", "Chrome didn't open a page.");
            }
            var page = new Page { Id = (string?)target["id"] ?? "" };
            File.WriteAllText(StateFile, page.Id);
            await page.socket.ConnectAsync(new Uri((string?)target["webSocketDebuggerUrl"] ?? throw new JobError("browser", "The page is busy in another DevTools window.")), CancellationToken.None);
            page.reader = page.Read();
            await page.Send("Page.enable");
            await page.Send("DOM.enable");
            return page;
        }

        private async Task Read()
        {
            var buffer = new byte[64 * 1024];
            var message = new MemoryStream();
            try
            {
                while (!stop.IsCancellationRequested)
                {
                    var received = await socket.ReceiveAsync(buffer, stop.Token);
                    if (received.MessageType == WebSocketMessageType.Close) break;
                    message.Write(buffer, 0, received.Count);
                    if (!received.EndOfMessage) continue;
                    var m = JsonNode.Parse(Encoding.UTF8.GetString(message.GetBuffer(), 0, (int)message.Length)) as JsonObject;
                    message.SetLength(0);
                    if (m is null) continue;
                    if ((int?)m["id"] is { } id)
                    {
                        TaskCompletionSource<JsonObject>? done;
                        lock (pending) { pending.Remove(id, out done); }
                        done?.TrySetResult(m);
                    }
                    else if ((string?)m["method"] is { } method)
                    {
                        lock (waiters)
                        {
                            foreach (var w in waiters.Where(w => w.Method == method).ToList())
                            {
                                waiters.Remove(w);
                                w.Done.TrySetResult(m["params"] as JsonObject ?? []);
                            }
                        }
                    }
                }
            }
            catch { /* closed */ }
            lock (pending)
            {
                foreach (var done in pending.Values) done.TrySetException(new WebSocketException("The page's DevTools socket closed."));
                pending.Clear();
            }
        }

        public async Task<JsonObject> Send(string method, JsonObject? parameters = null, int timeoutMs = 30_000)
        {
            var id = Interlocked.Increment(ref nextId);
            var done = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            lock (pending) pending[id] = done;
            var request = new JsonObject { ["id"] = id, ["method"] = method, ["params"] = parameters ?? [] };
            await socket.SendAsync(Encoding.UTF8.GetBytes(request.ToJsonString()), WebSocketMessageType.Text, true, CancellationToken.None);
            var finished = await Task.WhenAny(done.Task, Task.Delay(timeoutMs));
            if (finished != done.Task) throw new JobError("browser", $"Chrome didn't answer {method} within {timeoutMs / 1000} s.");
            var answer = await done.Task;
            if (answer["error"] is JsonObject error) throw new CdpError((string?)error["message"] ?? "error", method);
            return answer["result"] as JsonObject ?? [];
        }

        /// <summary>A task that finishes when Chrome sends this event (register before causing it).</summary>
        public Task<JsonObject> Next(string method)
        {
            var done = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            lock (waiters) waiters.Add((method, done));
            return done.Task;
        }

        public async Task Navigate(string url)
        {
            var loaded = Next("Page.loadEventFired");
            var result = await Send("Page.navigate", new JsonObject { ["url"] = url });
            if ((string?)result["errorText"] is { Length: > 0 } error) throw new JobError("browser", $"Couldn't open {url}: {error}");
            // A jump within the page (#anchor) has no loader and no load event.
            if (result["loaderId"] is null) return;
            await Task.WhenAny(loaded, Task.Delay(30_000));
        }

        public async Task<JsonObject> Info(JsonObject? extra = null)
        {
            var value = await Send("Runtime.evaluate", new JsonObject { ["expression"] = "({ url: location.href, title: document.title })", ["returnByValue"] = true });
            var info = new JsonObject { ["where"] = "container", ["page"] = Id[..Math.Min(8, Id.Length)] };
            if (value["result"]?["value"] is JsonObject v) { info["url"] = v["url"]?.DeepClone(); info["title"] = v["title"]?.DeepClone(); }
            if (extra is not null) foreach (var (key, node) in extra.ToList()) { extra.Remove(key); info[key] = node; }
            return info;
        }

        /// <summary>An element's backend node id: "@123" from a snapshot, "text=…", or a CSS selector.</summary>
        public async Task<int> Resolve(string target)
        {
            if (target.StartsWith('@') && int.TryParse(target[1..], out var backend)) return backend;
            var expression = target.StartsWith("text=", StringComparison.Ordinal)
                ? $$"""
                    (() => { const t = {{Js(target[5..])}};
                      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
                      let best = null;
                      for (let e = walk.currentNode; e; e = walk.nextNode()) if (e.innerText && e.innerText.includes(t)) best = e;
                      return best; })()
                    """
                : $"document.querySelector({Js(target)})";
            var found = await Send("Runtime.evaluate", new JsonObject { ["expression"] = expression });
            if (found["exceptionDetails"] is not null) throw new JobError("invalid_input", $"Not a valid selector: {target}");
            if ((string?)found["result"]?["objectId"] is not { } objectId) throw new JobError("browser", $"Nothing on the page matches {target}.");
            var node = await Send("DOM.describeNode", new JsonObject { ["objectId"] = objectId });
            return (int?)node["node"]?["backendNodeId"] ?? throw new JobError("browser", $"Nothing on the page matches {target}.");
        }

        public async ValueTask DisposeAsync()
        {
            try
            {
                using var bye = new CancellationTokenSource(500);
                await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, bye.Token);
            }
            catch { /* gone */ }
            stop.Cancel();
            if (reader is not null) await Task.WhenAny(reader, Task.Delay(500));
            socket.Dispose();
        }
    }

    /// <summary>Chrome refused a command (an element gone, a bad argument).</summary>
    private sealed class CdpError(string message, string method) : Exception($"{method}: {message}");

    internal static string Js(string value) => JsonValue.Create(value).ToJsonString();

    // ---- Actions ----

    private static readonly HashSet<string> Interactive =
    [
        "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton",
        "menuitem", "menuitemcheckbox", "menuitemradio", "option", "tab", "treeitem", "listbox", "textarea", "ListBoxOption",
        "PopUpButton", "DisclosureTriangle",
    ];

    /// <summary>Roles that only group: their children are shown in their place.</summary>
    private static readonly HashSet<string> Transparent = ["generic", "none", "presentation", "InlineTextBox", "LineBreak", "Ignored", "IgnoredRole", "LayoutTable", "LayoutTableRow", "LayoutTableCell"];

    private static async Task<JsonObject> Snapshot(Page page, bool full)
    {
        var tree = await Send(page, "Accessibility.getFullAXTree");
        var nodes = (tree["nodes"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        var byId = nodes.Where(n => n["nodeId"] is not null).ToDictionary(n => (string)n["nodeId"]!);

        // What is in view: layout boxes of every node (document coordinates) against the visual viewport.
        HashSet<int>? visible = null;
        var below = false;
        if (!full)
        {
            var metrics = await page.Send("Page.getLayoutMetrics");
            var vp = metrics["cssVisualViewport"] as JsonObject ?? [];
            double left = (double?)vp["pageX"] ?? 0, top = (double?)vp["pageY"] ?? 0;
            double right = left + ((double?)vp["clientWidth"] ?? 0), bottom = top + ((double?)vp["clientHeight"] ?? 0);
            below = ((double?)metrics["cssContentSize"]?["height"] ?? 0) > bottom + 1;
            var snap = await page.Send("DOMSnapshot.captureSnapshot", new JsonObject { ["computedStyles"] = new JsonArray() });
            visible = [];
            foreach (var doc in (snap["documents"] as JsonArray ?? []).OfType<JsonObject>().Take(1))
            {
                var backendIds = doc["nodes"]?["backendNodeId"] as JsonArray ?? [];
                var layoutNodes = doc["layout"]?["nodeIndex"] as JsonArray ?? [];
                var bounds = doc["layout"]?["bounds"] as JsonArray ?? [];
                for (var i = 0; i < layoutNodes.Count && i < bounds.Count; i++)
                {
                    if (bounds[i] is not JsonArray b || b.Count < 4) continue;
                    double x = (double?)b[0] ?? 0, y = (double?)b[1] ?? 0, w = (double?)b[2] ?? 0, h = (double?)b[3] ?? 0;
                    if (w <= 0 || h <= 0 || x + w < left || x > right || y + h < top || y > bottom) continue;
                    var index = (int?)layoutNodes[i] ?? -1;
                    if (index >= 0 && index < backendIds.Count && (int?)backendIds[index] is { } backend) visible.Add(backend);
                }
            }
        }

        var text = new StringBuilder();
        var root = nodes.FirstOrDefault(n => n["parentId"] is null);
        if (root is not null) Write(root, 0, null);
        var all = text.ToString();
        var truncated = all.Length > MaxSnapshotChars;
        var answer = new JsonObject { ["snapshot"] = truncated ? all[..MaxSnapshotChars] : all, ["truncated"] = truncated };
        if (below) answer["more"] = "More of the page is below what is in view: snapshot with full: true, or scroll (evaluate window.scrollBy(0, innerHeight)).";
        return answer;

        // Writes a node and its children; returns whether anything was written (to drop empty, unseen branches).
        bool Write(JsonObject node, int depth, string? parentName)
        {
            var role = (string?)node["role"]?["value"] ?? "";
            var name = ((string?)node["name"]?["value"] ?? "").Trim();
            var backend = (int?)node["backendDOMNodeId"];
            var ignored = (bool?)node["ignored"] ?? false;
            var children = (node["childIds"] as JsonArray ?? []).Select(c => (string?)c).OfType<string>().Where(byId.ContainsKey).Select(c => byId[c]).ToList();
            var inView = visible is null || (backend is { } b && visible.Contains(b));

            if (role is "StaticText")
            {
                if (!inView || name.Length == 0 || name == parentName) return false;
                text.Append(' ', depth * 2).Append("- text ").Append(Quote(Clip(name, 300))).Append('\n');
                return true;
            }
            var shown = !ignored && !Transparent.Contains(role) && role.Length > 0 && !(role is "RootWebArea" && depth > 0);
            if (!shown)
            {
                var any = false;
                foreach (var child in children) any |= Write(child, depth, parentName);
                return any;
            }

            var mark = text.Length;
            var line = new StringBuilder();
            line.Append(' ', depth * 2).Append("- ").Append(role);
            if (name.Length > 0) line.Append(' ').Append(Quote(Clip(name, 200)));
            var properties = (node["properties"] as JsonArray ?? []).OfType<JsonObject>()
                .ToDictionary(prop => (string?)prop["name"] ?? "", prop => prop["value"]?["value"]);
            var focusable = properties.TryGetValue("focusable", out var f) && (bool?)f == true;
            if (backend is { } id && (Interactive.Contains(role) || focusable)) line.Append(" @").Append(id);
            if ((string?)node["value"]?["value"] is { Length: > 0 } value && value != name) line.Append(" value=").Append(Quote(Clip(value, 200)));
            foreach (var key in new[] { "checked", "selected", "expanded", "pressed", "disabled", "required", "level" })
                if (properties.TryGetValue(key, out var v) && v is not null && v.ToJsonString() is var s && s is not ("false" or "\"false\""))
                    line.Append(' ').Append(key).Append(s is "true" or "\"true\"" ? "" : "=" + s.Trim('"'));
            text.Append(line).Append('\n');
            var wroteChild = false;
            foreach (var child in children) wroteChild |= Write(child, depth + 1, name.Length > 0 ? name : parentName);
            if (!inView && !wroteChild && role is not "RootWebArea")
            {
                text.Length = mark; // nothing of it is in view
                return false;
            }
            return true;
        }
    }

    private static Task<JsonObject> Send(Page page, string method) => page.Send(method);

    private static string Clip(string value, int max) => value.Length > max ? value[..max] + "…" : value;

    /// <summary>A quoted string the agent reads as is: only quotes, backslashes and line breaks escaped (not other languages).</summary>
    internal static string Quote(string value)
    {
        var quoted = new StringBuilder("\"");
        foreach (var c in value)
            quoted.Append(c switch { '"' => "\\\"", '\\' => "\\\\", '\n' => "\\n", '\r' => "", '\t' => " ", _ when char.IsControl(c) => "", _ => c.ToString() });
        return quoted.Append('"').ToString();
    }

    /// <summary>The middle of an element on screen (CSS pixels in the viewport), after scrolling it into view.</summary>
    private static async Task<(double X, double Y)> Center(Page page, int backend)
    {
        try { await page.Send("DOM.scrollIntoViewIfNeeded", new JsonObject { ["backendNodeId"] = backend }); }
        catch (CdpError) { /* not scrollable (an option inside a select): try the quads anyway */ }
        JsonObject quads;
        try { quads = await page.Send("DOM.getContentQuads", new JsonObject { ["backendNodeId"] = backend }); }
        catch (CdpError e) { throw new JobError("browser", $"Element @{backend} isn't on the page any more ({e.Message}); take a new snapshot."); }
        if ((quads["quads"] as JsonArray)?.FirstOrDefault() is not JsonArray q || q.Count < 8)
            throw new JobError("browser", $"Element @{backend} isn't visible; take a new snapshot.");
        var xs = Enumerable.Range(0, 4).Select(i => (double?)q[i * 2] ?? 0).ToList();
        var ys = Enumerable.Range(0, 4).Select(i => (double?)q[i * 2 + 1] ?? 0).ToList();
        return (xs.Average(), ys.Average());
    }

    private static async Task Click(Page page, int backend)
    {
        var (x, y) = await Center(page, backend);
        JsonObject Mouse(string type) => new() { ["type"] = type, ["x"] = x, ["y"] = y, ["button"] = "left", ["clickCount"] = 1 };
        var moved = Mouse("mouseMoved");
        moved.Remove("button");
        moved.Remove("clickCount");
        await page.Send("Input.dispatchMouseEvent", moved);
        await page.Send("Input.dispatchMouseEvent", Mouse("mousePressed"));
        await page.Send("Input.dispatchMouseEvent", Mouse("mouseReleased"));
        // Give a navigation or script the click started a moment.
        await Task.Delay(300);
    }

    private static async Task Fill(Page page, int backend, string value)
    {
        var resolved = await page.Send("DOM.resolveNode", new JsonObject { ["backendNodeId"] = backend });
        var objectId = (string?)resolved["object"]?["objectId"] ?? throw new JobError("browser", $"Element @{backend} isn't on the page any more; take a new snapshot.");
        // A select takes the option whose value or text matches; other fields are typed into.
        var kind = await page.Send("Runtime.callFunctionOn", new JsonObject
        {
            ["objectId"] = objectId,
            ["functionDeclaration"] = """
                function (value) {
                  if (this instanceof HTMLSelectElement) {
                    const option = [...this.options].find((o) => o.value === value || o.text.trim() === value);
                    if (!option) return "no-option";
                    this.value = option.value;
                    this.dispatchEvent(new Event("input", { bubbles: true }));
                    this.dispatchEvent(new Event("change", { bubbles: true }));
                    return "select";
                  }
                  this.scrollIntoView({ block: "center" });
                  this.focus();
                  if (typeof this.select === "function") this.select();
                  else if (this.isContentEditable) document.getSelection().selectAllChildren(this);
                  return "text";
                }
                """,
            ["arguments"] = new JsonArray(new JsonObject { ["value"] = value }),
            ["returnByValue"] = true,
        });
        switch ((string?)kind["result"]?["value"])
        {
            case "select": return;
            case "no-option": throw new JobError("browser", $"The list @{backend} has no option {Js(value)}.");
        }
        if (value.Length > 0) await page.Send("Input.insertText", new JsonObject { ["text"] = value });
        else
            foreach (var type in new[] { "keyDown", "keyUp" })
                await page.Send("Input.dispatchKeyEvent", new JsonObject { ["type"] = type, ["key"] = "Delete", ["code"] = "Delete", ["windowsVirtualKeyCode"] = 46 });
    }

    private static async Task Wait(Page page, string selector, int timeoutMs)
    {
        var test = selector.StartsWith("text=", StringComparison.Ordinal)
            ? $"!!(document.body && document.body.innerText.includes({Js(selector[5..])}))"
            : $"!!document.querySelector({Js(selector)})";
        var until = Environment.TickCount64 + timeoutMs;
        while (true)
        {
            var found = await page.Send("Runtime.evaluate", new JsonObject { ["expression"] = test, ["returnByValue"] = true });
            if (found["exceptionDetails"] is not null) throw new JobError("invalid_input", $"Not a valid selector: {selector}");
            if ((bool?)found["result"]?["value"] == true) return;
            if (Environment.TickCount64 > until) throw new JobError("timeout", $"{selector} didn't appear within {timeoutMs} ms.");
            await Task.Delay(200);
        }
    }

    private static async Task<JsonObject> Screenshot(Page page)
    {
        var shot = await page.Send("Page.captureScreenshot", new JsonObject { ["format"] = "png" }, 45_000);
        var data = (string?)shot["data"] ?? throw new JobError("browser", "Chrome sent no screenshot.");
        var png = Convert.FromBase64String(data);
        // PNG: width and height are big-endian at bytes 16 and 20.
        int width = png.Length > 24 ? (png[16] << 24) | (png[17] << 16) | (png[18] << 8) | png[19] : 0;
        int height = png.Length > 24 ? (png[20] << 24) | (png[21] << 16) | (png[22] << 8) | png[23] : 0;
        return await page.Info(new JsonObject { ["image"] = data, ["mimeType"] = "image/png", ["width"] = width, ["height"] = height });
    }

    private static async Task<JsonObject> Evaluate(Page page, string expression)
    {
        var result = await page.Send("Runtime.evaluate", new JsonObject
        {
            ["expression"] = expression, ["returnByValue"] = true, ["awaitPromise"] = true, ["userGesture"] = true,
        }, 60_000);
        if (result["exceptionDetails"] is JsonObject failed)
        {
            var message = (string?)failed["exception"]?["description"] ?? (string?)failed["text"] ?? "The expression threw.";
            throw new JobError("browser", message.Length > 1000 ? message[..1000] : message);
        }
        var value = result["result"] as JsonObject;
        return new JsonObject { ["value"] = value?["value"]?.DeepClone() ?? (value?["type"]?.ToString() == "undefined" ? null : (JsonNode?)(string?)value?["description"]) };
    }

    /// <summary>Closes every page and leaves one blank one, so Chrome stays open on the desktop.</summary>
    private static async Task<JsonObject> Finish(Page page)
    {
        var fresh = await page.Send("Target.createTarget", new JsonObject { ["url"] = "about:blank" });
        var keep = (string?)fresh["targetId"];
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        var targets = (JsonNode.Parse(await http.GetStringAsync($"http://127.0.0.1:{Port}/json/list")) as JsonArray ?? []).OfType<JsonObject>();
        foreach (var target in targets.Where(t => (string?)t["type"] == "page" && (string?)t["id"] != keep))
            try { await http.GetAsync($"http://127.0.0.1:{Port}/json/close/{(string?)target["id"]}"); } catch { /* gone */ }
        try { File.Delete(StateFile); } catch { /* none */ }
        return new JsonObject { ["where"] = "container", ["finished"] = true };
    }
}
