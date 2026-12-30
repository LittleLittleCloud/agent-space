// Updates: the server says which msc version is the latest published (GET /connector/latest, from R2);
// msc offers to move to it — in the TUI, in doctor and with `msc update` — never silently.
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public sealed record UpdateInfo(string Current, string? Latest)
{
    public bool Available => Latest is not null && Updates.Older(Current, Latest);
}

public static class Updates
{
    /// <summary>True when a is older than b ("0.8.1" &lt; "0.9.0"); a pre-release such as "0.0.0-dev" is older than its release.</summary>
    public static bool Older(string a, string b)
    {
        static int[] Parts(string v) => v.Split('-')[0].Split('.').Select(p => int.TryParse(p, out var n) ? n : 0).Concat([0, 0, 0]).Take(3).ToArray();
        var (x, y) = (Parts(a), Parts(b));
        for (var i = 0; i < 3; i++)
        {
            if (x[i] != y[i]) return x[i] < y[i];
        }
        return a.Contains('-') && !b.Contains('-');
    }

    /// <summary>This computer's download target, as the site names it (osx-arm64, win-x64…).</summary>
    public static string Target
    {
        get
        {
            var os = OperatingSystem.IsMacOS() ? "osx" : OperatingSystem.IsWindows() ? "win" : "linux";
            var arch = RuntimeInformation.OSArchitecture == Architecture.Arm64 ? "arm64" : "x64";
            return $"{os}-{arch}";
        }
    }

    /// <summary>Asks the server which version matches it. Null Latest: the server has no release (a preview) or doesn't say.</summary>
    public static async Task<UpdateInfo> Check(string server, CancellationToken ct = default)
    {
        using var http = Http.Client(TimeSpan.FromSeconds(10));
        try
        {
            using var response = await http.GetAsync($"{server}/connector/latest", ct);
            if (!response.IsSuccessStatusCode) return new UpdateInfo(Versions.Connector, null);
            var body = JsonNode.Parse(await response.Content.ReadAsStringAsync(ct));
            return new UpdateInfo(Versions.Connector, (string?)body?["version"]);
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            return new UpdateInfo(Versions.Connector, null);
        }
    }

    /// <summary>
    /// Downloads the server's version, checks it runs, puts it at ~/.agent-space/bin/msc and restarts the
    /// service when one is installed. Returns the version installed.
    /// </summary>
    public static async Task<string> Apply(string server, string latest, Action<string>? progress = null)
    {
        Directory.CreateDirectory(Paths.BinDir);
        var target = Paths.InstalledBinary;
        var download = target + ".download";
        progress?.Invoke($"Downloading msc {latest} ({Target})…");
        using (var http = Http.Client(TimeSpan.FromMinutes(10)))
        {
            using var response = await http.GetAsync($"{server}/connector/download/{Target}", HttpCompletionOption.ResponseHeadersRead);
            if (!response.IsSuccessStatusCode)
                throw new UserError($"The download failed (HTTP {(int)response.StatusCode}). The release may still be uploading; try again in a few minutes.");
            await using var file = File.Create(download);
            await response.Content.CopyToAsync(file);
        }
        Native.Chmod(download, 0b111_101_101);

        progress?.Invoke("Checking the download…");
        var check = await Proc.Run(download, ["version"], TimeSpan.FromSeconds(20));
        if (!check.Ok || check.Stdout.Trim() != latest)
        {
            File.Delete(download);
            throw new UserError($"The downloaded connector didn't start correctly ({(check.Ok ? $"it says {check.Stdout.Trim()}" : check.Stderr)}). Nothing was changed.");
        }

        // A running program can be renamed (also on Windows) but not overwritten there: move it aside first.
        RemoveOld();
        if (File.Exists(target)) File.Move(target, OldName());
        File.Move(download, target);
        RemoveOld();

        if (Service.RunsInstalledBinary())
        {
            progress?.Invoke("Restarting the service…");
            try
            {
                await Service.Restart(latest);
            }
            catch (UserError error)
            {
                throw new UserError($"msc {latest} is installed, but the service doesn't run it yet. {error.Message}");
            }
        }
        Log.Write($"updated to {latest}");
        return latest;
    }

    /// <summary>Where the replaced program goes: a name that is free, since one from an earlier update may still run.</summary>
    internal static string OldName()
    {
        var old = Paths.InstalledBinary + ".old";
        return File.Exists(old) ? $"{old}-{Guid.NewGuid():N}" : old;
    }

    /// <summary>Deletes replaced programs; one that still runs (on Windows) stays until the next update.</summary>
    internal static void RemoveOld()
    {
        foreach (var file in Directory.GetFiles(Paths.BinDir, Path.GetFileName(Paths.InstalledBinary) + ".old*"))
        {
            try { File.Delete(file); } catch { /* still running */ }
        }
    }

    /// <summary>
    /// The service should run this program but runs another version (or one too old to say): a restart that didn't take,
    /// such as the one `msc update` did on Windows before 0.27.3.
    /// </summary>
    public static async Task<bool> ServiceIsBehind() =>
        string.Equals(Environment.ProcessPath, Paths.InstalledBinary, OperatingSystem.IsLinux() ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase)
        && Service.RunsInstalledBinary() && Instances.List().Count > 0
        && Service.RunningVersion() != Versions.Connector && (await Service.Status()).Running;

    /// <summary>What a new version means for the containers, or "" with none on this computer.</summary>
    public static string ContainerNote() => Instances.List().Any(i => !i.IsHost && !i.Config.IsRemoved)
        ? " The work container is rebuilt for it now: until that is done (a few minutes) the machine shows as offline. Programs that ran in the container have to be started again; its home and the shared folders are kept."
        : "";
}
