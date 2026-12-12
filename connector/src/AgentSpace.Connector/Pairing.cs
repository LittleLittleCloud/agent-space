// Pairing: trading a one-time code for the machine's long-lived secret. Two ways round:
//  - web first: the owner adds a computer on the space page and gets a code; `pair <CODE>` redeems it.
//  - computer first: `pair` (no code) asks the server for a code, shows it, and waits while the owner
//    enters it on the space page ("Add a computer" → "The connector shows a code").
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public static class Http
{
    public static HttpClient Client(TimeSpan timeout)
    {
        var client = new HttpClient { Timeout = timeout };
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("msc", Versions.Connector));
        return client;
    }

    public static async Task<(HttpStatusCode Status, JsonNode? Body)> PostJson(HttpClient http, string url, JsonObject body, CancellationToken ct = default, Action<string>? onWait = null)
    {
        for (var attempt = 0; ; attempt++)
        {
            using var content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
            using var response = await http.PostAsync(url, content, ct);
            var text = await response.Content.ReadAsStringAsync(ct);
            JsonNode? parsed = null;
            try { parsed = JsonNode.Parse(text); } catch { /* not JSON */ }
            // Rate limited (Cloudflare's limiter answers 429 + Retry-After): wait once, then give up with its message.
            if (response.StatusCode == HttpStatusCode.TooManyRequests && attempt == 0)
            {
                var wait = response.Headers.RetryAfter?.Delta ?? TimeSpan.FromSeconds(60);
                if (wait > TimeSpan.FromMinutes(2)) wait = TimeSpan.FromMinutes(2);
                (onWait ?? (_ => { }))($"Too many pairing attempts from this network; trying again in {wait.TotalSeconds:0} s…");
                await Task.Delay(wait, ct);
                continue;
            }
            return (response.StatusCode, parsed);
        }
    }

    public static string ErrorMessage(JsonNode? body, HttpStatusCode status, string fallback) =>
        (string?)body?["error"]?["message"] ?? $"{fallback} (HTTP {(int)status}).";
}

/// <summary>A finished pairing; SpaceName lets the person check it joined the space they meant.</summary>
public sealed record Paired(ConnectorConfig Config, string? SpaceName);

public sealed record PairingCode(string RequestId, string Code, string Token, long ExpiresAt, string ApproveUrl, int IntervalSeconds);

public static class Pairing
{
    public static string NormalizeServer(string server)
    {
        server = server.Trim().TrimEnd('/');
        if (server.Length == 0) throw new UserError("Give the server with --server <url> (the address of the Agent Space site).");
        if (!server.StartsWith("http://") && !server.StartsWith("https://")) server = "https://" + server;
        if (!Uri.TryCreate(server, UriKind.Absolute, out _)) throw new UserError($"{server} is not a valid address.");
        return server;
    }

    private static async Task<T> Reach<T>(string server, Func<Task<T>> call)
    {
        try
        {
            return await call();
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException)
        {
            throw new UserError($"Cannot reach {server}: {error.GetBaseException().Message}");
        }
    }

    /// <summary>Web first: redeems the code from the space page.</summary>
    public static async Task<Paired> RedeemCode(string server, string code, Action<string>? onWait = null)
    {
        using var http = Http.Client(TimeSpan.FromSeconds(30));
        var (status, body) = await Reach(server, () => Http.PostJson(http, $"{server}/machines/pair", new JsonObject { ["code"] = code, ["host"] = HostFacts.Info(null) }, onWait: onWait));
        if (status != HttpStatusCode.OK) throw new UserError(Http.ErrorMessage(body, status, "Pairing failed"));
        return await Complete(server, body!);
    }

    /// <summary>Computer first: asks the server for a code to enter on the space page.</summary>
    public static async Task<PairingCode> RequestCode(string server, Action<string>? onWait = null)
    {
        using var http = Http.Client(TimeSpan.FromSeconds(30));
        var (status, body) = await Reach(server, () => Http.PostJson(http, $"{server}/machines/requests", new JsonObject { ["host"] = HostFacts.Info(null) }, onWait: onWait));
        if (status == HttpStatusCode.NotFound && body?["error"] is null)
            throw new UserError($"{server} doesn't support pairing from the computer yet. Add the computer on the space page and run: msc pair <CODE> --server {server}");
        if (status != HttpStatusCode.Created) throw new UserError(Http.ErrorMessage(body, status, "Couldn't get a pairing code"));
        return new PairingCode((string)body!["requestId"]!, (string)body["code"]!, (string)body["token"]!, (long)body["expiresAt"]!, (string?)body["url"] ?? $"{server}/spaces", (int?)body["interval"] ?? 3);
    }

    /// <summary>Waits until the owner enters the code on the space page; returns the saved pairing.</summary>
    public static async Task<Paired> WaitForApproval(string server, PairingCode code, CancellationToken ct = default)
    {
        using var http = Http.Client(TimeSpan.FromSeconds(30));
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() > code.ExpiresAt) throw new UserError("The code expired before it was entered. Run pair again for a new one.");
            await Task.Delay(TimeSpan.FromSeconds(code.IntervalSeconds), ct);
            (HttpStatusCode Status, JsonNode? Body) answer;
            try
            {
                answer = await Http.PostJson(http, $"{server}/machines/requests/{code.RequestId}/poll", new JsonObject { ["token"] = code.Token }, ct);
            }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
            {
                continue; // a blip; the code is still valid
            }
            if (answer.Status == HttpStatusCode.OK && (string?)answer.Body?["status"] == "approved") return await Complete(server, answer.Body!);
            if (answer.Status == HttpStatusCode.OK) continue;
            throw new UserError(Http.ErrorMessage(answer.Body, answer.Status, "Pairing failed"));
        }
    }

    /// <summary>Saves the new pairing; a previous machine's container goes.</summary>
    private static async Task<Paired> Complete(string server, JsonNode body)
    {
        var previous = ConfigStore.Load();
        var config = previous is not null && previous.MachineId == (string?)body["machineId"] ? previous : new ConnectorConfig();
        if (previous is not null && previous.MachineId != (string?)body["machineId"] && previous.MachineId.Length > 0)
        {
            try { await Backends.For(previous.Settings ?? new MachineSettings()).Remove(previous.MachineId); } catch { /* best effort */ }
        }
        config.Server = (string?)body["server"] is { Length: > 0 } s ? s.TrimEnd('/') : server;
        config.MachineId = (string)body["machineId"]!;
        config.Name = (string)body["name"]!;
        config.Secret = (string)body["secret"]!;
        config.PairedAt = DateTimeOffset.UtcNow.ToString("o");
        config.Removed = null;
        if (previous?.Shares is { Count: > 0 } shares) config.Shares = shares; // shares are this computer's choice
        ConfigStore.Save(config);
        ConfigStore.EnsureDirs(config);
        return new Paired(config, (string?)body["spaceName"]);
    }
}
