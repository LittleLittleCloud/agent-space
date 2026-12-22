// Browser use in the work container (msc set desktop on + msc set browser on): Chrome on the container's desktop,
// driven by msc browser inside the container (CdpBrowser) through docker exec, like ContainerComputer. Nothing
// listens outside the container; Chrome's DevTools port is on the container's own 127.0.0.1.
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public sealed class ContainerBrowser(string machineId) : IBrowserUse
{
    public string Where => "container";

    private string Container => Docker.ContainerName(machineId);

    private async Task<JsonObject> Call(JsonObject action, int timeoutMs = 75_000, bool retried = false)
    {
        var result = await Proc.Run("docker", ["exec", "-i", Container, "/opt/agentspace/msc", "browser"], TimeSpan.FromMilliseconds(timeoutMs), stdin: action.ToJsonString());
        JsonObject? answer = null;
        try { answer = JsonNode.Parse(result.Stdout) as JsonObject; } catch { /* below */ }
        if (answer?["error"] is { } error)
        {
            // The desktop stopped (Xvnc died), so Chrome can't start: start the desktop again, once.
            if (!retried && ((string?)error ?? "").Contains("display", StringComparison.OrdinalIgnoreCase))
            {
                await ContainerDesktop.Start(machineId);
                return await Call(action, timeoutMs, retried: true);
            }
            throw new JobError("browser", (string?)error ?? "The browser failed.");
        }
        if (!result.Ok || answer is null)
            throw new JobError("browser", $"The container's browser didn't answer: {(result.Stderr.Length > 0 ? result.Stderr : $"exit code {result.Code}")}");
        return answer;
    }

    private static JsonObject Act(string action) => new() { ["action"] = action };

    public Task<JsonObject> Open(string? url)
    {
        var action = Act("open");
        if (url is not null) action["url"] = url;
        return Call(action);
    }

    public Task<JsonObject> Goto(string url) => Call(new JsonObject { ["action"] = "goto", ["url"] = url });

    public Task<JsonObject> Snapshot(bool full) => Call(new JsonObject { ["action"] = "snapshot", ["full"] = full });

    public Task<JsonObject> Click(string target) => Call(new JsonObject { ["action"] = "click", ["target"] = target });

    public Task<JsonObject> Fill(string target, string value) => Call(new JsonObject { ["action"] = "fill", ["target"] = target, ["value"] = value });

    public Task<JsonObject> Wait(string selector, int timeoutMs) =>
        Call(new JsonObject { ["action"] = "wait", ["selector"] = selector, ["timeoutMs"] = timeoutMs }, timeoutMs + 30_000);

    public async Task<Screenshot> Screenshot()
    {
        var shot = await Call(Act("screenshot"));
        return new Screenshot((string?)shot["image"] ?? "", (string?)shot["mimeType"] ?? "image/png", (int?)shot["width"] ?? 0, (int?)shot["height"] ?? 0);
    }

    public Task<JsonObject> Evaluate(string expression) => Call(new JsonObject { ["action"] = "evaluate", ["expression"] = expression });

    public Task<JsonObject> HandOff() => Call(Act("handoff"));

    public Task<JsonObject> Finish() => Call(Act("finish"));

    public async Task<List<Check>> Diagnose()
    {
        try
        {
            var status = await Call(Act("status"), 20_000);
            if ((bool?)status["installed"] != true)
                return [Check.Fail("browser", "Browser", "The browser is on, but the container has no Chrome.", "Restart the connector (msc restart) so it rebuilds the container's image with Chrome.")];
            return [Check.Ok("browser", "Browser", (bool?)status["running"] == true ? $"Chrome {Chrome.Version} is running on the container's desktop" : $"Chrome {Chrome.Version} is in the container; it starts on first use")];
        }
        catch (Exception e)
        {
            return [Check.Warn("browser", "Browser", $"The container's browser didn't answer: {e.Message}", "It starts again on the next browser action; Chrome's log is in the container's /tmp/chrome.log.")];
        }
    }
}
