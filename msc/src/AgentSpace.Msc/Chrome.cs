// Chrome for the container's desktop (container mode): Google's Chrome for Testing build (the one Playwright
// uses; free to use under Google's terms, not open source), downloaded on this computer the first time the browser
// tool is used, never shipped by us. A pinned version, checked against the checksums below, kept in
// ~/.agent-space/cache/chrome/<version>, trimmed to what the browser tool needs, and mounted read-only into the
// container at /opt/chrome, so computers that never use the browser never download it and the container needn't be
// recreated when it arrives. Ubuntu's own Chromium is a snap, which can't run in a container, and
// Google's regular Chrome has no Linux arm64 build.
using System.IO.Compression;
using System.Security.Cryptography;

namespace AgentSpace.Msc;

public static class Chrome
{
    /// <summary>Bump together with both checksums (shasum -a 256 of each zip) to update Chrome.</summary>
    public const string Version = "161.0.8219.4";

    private const string BaseUrl = "https://storage.googleapis.com/chrome-for-testing-public";

    private static readonly Dictionary<string, (string Path, string Sha256)> Builds = new()
    {
        ["x64"] = ("linux64/chrome-linux64.zip", "bab3d35844e4db61a3393fef2347fb6c8f41d2e8a5eaafb2aa87e4696684d859"),
        ["arm64"] = ("linux-arm64/chrome-linux-arm64.zip", "bf01cb7c4e50570e919d53017cd5f546c65879fe7c68ff84698ef836b2944174"),
    };

    /// <summary>Interface languages kept (the others are 49 MB); pages still render every language.</summary>
    private static readonly string[] Locales = ["en-US", "zh-CN", "zh-TW"];

    /// <summary>Removed: the DRM module for paid video (20 MB).</summary>
    private static readonly string[] Dropped = ["WidevineCdm"];

    /// <summary>Where the container sees Paths.ChromeDir.</summary>
    public const string MountPath = "/opt/chrome";

    /// <summary>The folder of this version. One architecture per computer: Docker runs containers of its own.</summary>
    private static string Dir => Path.Combine(Paths.ChromeDir, Version);

    public static bool Downloaded(string arch) => File.Exists(Path.Combine(Dir, "chrome")) && File.Exists(Path.Combine(Dir, $".linux-{arch}"));

    private static readonly object gate = new();
    private static Task<string>? download;

    /// <summary>
    /// Chrome for the container, started in the background the first time: waits up to `wait` for it, then says it is
    /// still downloading (the browser tool answers and the agent tries again) while the download goes on.
    /// </summary>
    public static async Task Ready(Func<Task<string>> arch, TimeSpan wait)
    {
        Task<string> task;
        lock (gate)
        {
            if (download is null || download.IsFaulted || download.IsCanceled) download = Task.Run(async () => await Ensure(await arch()));
            task = download;
        }
        var done = await Task.WhenAny(task, Task.Delay(wait));
        if (done != task)
            throw new JobError("unavailable", $"Chrome for the container's browser is downloading on the computer (first use only, about 210 MB). Try again in a minute.");
        try
        {
            await task;
        }
        catch (Exception error) when (error is not JobError)
        {
            throw new JobError("browser", $"Couldn't get Chrome for the container's browser: {error.Message}");
        }
    }

    /// <summary>The unpacked, trimmed Chrome for this architecture (x64 or arm64), downloading it the first time.</summary>
    public static async Task<string> Ensure(string arch, Action<string>? progress = null)
    {
        if (!Builds.TryGetValue(arch, out var build)) throw new UserError($"There is no Chrome for Linux {arch}.");
        var dir = Dir;
        if (Downloaded(arch)) return dir;
        // One download for every instance on this computer: the others wait for it.
        using var downloading = await FileLock.WaitAsync("chrome.lock", TimeSpan.FromMinutes(40));
        if (Downloaded(arch)) return dir;

        Directory.CreateDirectory(Paths.ChromeDir);
        // msc 0.23 kept the same build for baking into the image: use it rather than downloading it again.
        var earlier = Path.Combine(Paths.CacheDir, $"chrome-{Version}-linux-{arch}");
        if (File.Exists(Path.Combine(earlier, "chrome")))
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
            Directory.Move(earlier, dir);
            Executable(dir);
            File.WriteAllText(Path.Combine(dir, $".linux-{arch}"), "");
            return dir;
        }
        var zip = dir + ".zip";
        var unpacked = dir + ".unpacking";
        try
        {
            progress?.Invoke($"Downloading Chrome {Version} for Linux ({arch}, about 210 MB) for the container's browser…");
            Log.Write($"downloading Chrome {Version} for Linux ({arch})");
            using (var http = Http.Client(TimeSpan.FromMinutes(30)))
            using (var response = await http.GetAsync($"{BaseUrl}/{Version}/{build.Path}", HttpCompletionOption.ResponseHeadersRead))
            {
                if (!response.IsSuccessStatusCode)
                    throw new UserError($"Couldn't download Chrome {Version} for Linux ({arch}): HTTP {(int)response.StatusCode}.");
                await using var file = File.Create(zip);
                await response.Content.CopyToAsync(file);
            }
            string sha;
            await using (var file = File.OpenRead(zip)) sha = Convert.ToHexStringLower(await SHA256.HashDataAsync(file));
            if (sha != build.Sha256)
                throw new UserError($"The Chrome download for Linux ({arch}) doesn't match its checksum (got {sha}); not using it.");

            if (Directory.Exists(unpacked)) Directory.Delete(unpacked, recursive: true);
            ZipFile.ExtractToDirectory(zip, unpacked);
            // The zip holds one folder (chrome-linux64 or chrome-linux-arm64).
            var inner = Directory.GetDirectories(unpacked).Single();
            Trim(inner);
            // The container runs it from a bind mount, so the files need their executable bits here (a zip unpacked
            // on Windows has none; Docker Desktop shows such files as executable anyway).
            Executable(inner);
            File.WriteAllText(Path.Combine(inner, $".linux-{arch}"), "");
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
            Directory.Move(inner, dir);
        }
        finally
        {
            try { File.Delete(zip); } catch { /* not there */ }
            try { if (Directory.Exists(unpacked)) Directory.Delete(unpacked, recursive: true); } catch { /* cache only */ }
        }

        // Older versions aren't used any more, nor the copies msc 0.23 kept for building images.
        foreach (var old in Directory.GetDirectories(Paths.ChromeDir).Concat(Directory.GetDirectories(Paths.CacheDir, "chrome-*")))
            if (!string.Equals(old, dir, StringComparison.Ordinal))
                try { Directory.Delete(old, recursive: true); } catch { /* in use or gone */ }
        return dir;
    }

    private static void Executable(string dir)
    {
        if (OperatingSystem.IsWindows()) return;
        foreach (var file in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
            File.SetUnixFileMode(file, (UnixFileMode)0b111_101_101);
    }

    internal static void Trim(string dir)
    {
        var locales = Path.Combine(dir, "locales");
        if (Directory.Exists(locales))
            foreach (var file in Directory.GetFiles(locales))
            {
                // en-US.pak, and the gendered variants such as en-US_FEMININE.pak.
                var name = Path.GetFileName(file);
                if (!Locales.Any(l => name.StartsWith(l + ".", StringComparison.Ordinal) || name.StartsWith(l + "_", StringComparison.Ordinal)))
                    File.Delete(file);
            }
        foreach (var name in Dropped)
        {
            var path = Path.Combine(dir, name);
            if (Directory.Exists(path)) Directory.Delete(path, recursive: true);
        }
    }
}
