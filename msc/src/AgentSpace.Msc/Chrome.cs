// Chrome for the container's desktop (msc set browser on): Google's Chrome for Testing build (the one Playwright
// uses; free to use under Google's terms, not open source), downloaded on this computer when the image is built,
// never shipped by us. A pinned version, checked against the checksums below, kept in ~/.agent-space/cache and
// trimmed to what the browser tool needs. Ubuntu's own Chromium is a snap, which can't run in a container, and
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

    /// <summary>The unpacked, trimmed Chrome for this architecture (x64 or arm64), downloading it the first time.</summary>
    public static async Task<string> Ensure(string arch, Action<string>? progress = null)
    {
        if (!Builds.TryGetValue(arch, out var build)) throw new UserError($"There is no Chrome for Linux {arch}.");
        var dir = Path.Combine(Paths.CacheDir, $"chrome-{Version}-linux-{arch}");
        if (File.Exists(Path.Combine(dir, "chrome"))) return dir;

        Directory.CreateDirectory(Paths.CacheDir);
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
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
            Directory.Move(inner, dir);
        }
        finally
        {
            try { File.Delete(zip); } catch { /* not there */ }
            try { if (Directory.Exists(unpacked)) Directory.Delete(unpacked, recursive: true); } catch { /* cache only */ }
        }

        // Older versions aren't used any more.
        foreach (var old in Directory.GetDirectories(Paths.CacheDir, "chrome-*"))
            if (!string.Equals(old, dir, StringComparison.Ordinal))
                try { Directory.Delete(old, recursive: true); } catch { /* in use or gone */ }
        return dir;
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
