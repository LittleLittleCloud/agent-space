// What the space's agents can use on this computer and how much disk the machine takes, by mode: in container mode
// the container's own limits and what it occupies (image, home volume, shared folder), in host mode the computer
// itself. Reported in hello (limits, disk), so the card and status show what the agent can really use.
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public static class Sizes
{
    /// <summary>What containers can get at most: Docker's own (its VM under Docker Desktop), else the computer's.</summary>
    public static long DockerMemoryMb => Docker.Capacity?.MemoryMb ?? Native.TotalMemoryMb;
    public static int DockerCpus => Docker.Capacity?.Cpus ?? Environment.ProcessorCount;

    /// <summary>
    /// The container instances on this computer that share Docker's memory and CPUs (1 with one). Their automatic
    /// limits split what Docker has evenly; a limit is a cap, not a reservation.
    /// </summary>
    public static int Sharing => Instances.ContainerCount();

    /// <summary>The container's memory when not set: 75% of what Docker has, split among the container instances, at least 1 GB.</summary>
    public static long AutoMemoryMb => Math.Max(1024, (long)(DockerMemoryMb * 0.75 / Sharing));

    /// <summary>The container's CPUs when not set: all of Docker's but one, split among the container instances.</summary>
    public static int AutoCpus => Math.Max(1, (DockerCpus - 1) / Sharing);

    /// <summary>A limit set by hand can't be more than Docker has (under Docker Desktop: its VM).</summary>
    public static long MemoryMb(MachineSettings settings) => Math.Min(settings.MemoryMb ?? AutoMemoryMb, DockerMemoryMb);
    public static int Cpus(MachineSettings settings) => Math.Min(settings.Cpus ?? AutoCpus, DockerCpus);

    /// <summary>What the agent can use: the container's limits, or in host mode the whole computer.</summary>
    public static JsonObject Limits(MachineSettings settings)
    {
        if (settings.IsHost)
            return new JsonObject { ["scope"] = "host", ["memoryMb"] = Native.TotalMemoryMb, ["cpus"] = Environment.ProcessorCount };
        var limits = new JsonObject { ["scope"] = "container", ["memoryMb"] = MemoryMb(settings), ["cpus"] = Cpus(settings) };
        if (settings.Gpu && Docker.GpuSkipped is null) limits["gpu"] = true;
        return limits;
    }

    private static JsonObject? disk;
    private static string diskKey = "";
    private static long diskAt;
    private static readonly SemaphoreSlim measuring = new(1, 1);

    /// <summary>The last measurement for this machine and mode, or null before the first.</summary>
    public static JsonObject? Disk(ConnectorConfig config, MachineSettings settings) =>
        diskKey == Key(config, settings) ? disk?.DeepClone().AsObject() : null;

    /// <summary>Whether a measurement is due (none yet, or ten minutes old).</summary>
    public static bool DiskDue(ConnectorConfig config, MachineSettings settings) =>
        diskKey != Key(config, settings) || Jobs.Now - diskAt > 10 * 60_000;

    private static string Key(ConnectorConfig config, MachineSettings settings) => $"{config.MachineId}|{settings.BackendId}";

    /// <summary>
    /// Measures the disk (docker system df takes seconds, so it runs at most every ten minutes); true when it changed
    /// enough to tell the space (about 5% or 100 MB).
    /// </summary>
    public static async Task<bool> MeasureDisk(ConnectorConfig config, MachineSettings settings)
    {
        if (!await measuring.WaitAsync(0)) return false;
        try
        {
            var next = new JsonObject();
            var folder = Paths.WorkspaceDir(config.Name);
            if (FolderMb(folder) is { } folderMb) next["folderMb"] = folderMb;
            if (FreeMb(folder) is { } freeMb) next["freeMb"] = freeMb;
            if (!settings.IsHost)
            {
                var df = await Docker.Run(["system", "df", "-v", "--format", "{{json .}}"], TimeSpan.FromSeconds(60));
                if (df.Ok)
                {
                    var (image, home) = ReadSystemDf(df.Stdout, Docker.TagFor(settings), $"{Docker.ContainerName(config.MachineId)}-home");
                    if (image is { } imageMb) next["imageMb"] = imageMb;
                    if (home is { } homeMb) next["homeMb"] = homeMb;
                }
            }
            var key = Key(config, settings);
            var changed = diskKey != key || disk is null || Differs(disk, next);
            disk = next;
            diskKey = key;
            diskAt = Jobs.Now;
            return changed;
        }
        catch (Exception error)
        {
            Log.Write($"couldn't measure the disk: {error.Message}");
            diskAt = Jobs.Now;
            return false;
        }
        finally
        {
            measuring.Release();
        }
    }

    private static bool Differs(JsonObject a, JsonObject b)
    {
        foreach (var name in new[] { "folderMb", "freeMb", "imageMb", "homeMb" })
        {
            var x = Mb(a[name]);
            var y = Mb(b[name]);
            if (x is null != y is null) return true;
            if (x is { } before && y is { } after && Math.Abs(after - before) > Math.Max(100, before / 20)) return true;
        }
        return false;
    }

    /// <summary>The image's and the home volume's sizes from `docker system df -v --format {{json .}}`.</summary>
    internal static (long? ImageMb, long? HomeMb) ReadSystemDf(string json, string imageTag, string volume)
    {
        long? image = null, home = null;
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (root.TryGetProperty("Images", out var images) && images.ValueKind == JsonValueKind.Array)
            foreach (var row in images.EnumerateArray())
            {
                var name = $"{Str(row, "Repository")}:{Str(row, "Tag")}";
                if (name == imageTag) image = ParseMb(Str(row, "Size"));
            }
        if (root.TryGetProperty("Volumes", out var volumes) && volumes.ValueKind == JsonValueKind.Array)
            foreach (var row in volumes.EnumerateArray())
                if (Str(row, "Name") == volume) home = ParseMb(Str(row, "Size"));
        return (image, home);
    }

    private static string Str(JsonElement row, string name) => row.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    /// <summary>Docker's human sizes ("1.49GB", "312.5MB", "0B", "12kB") in MB (decimal units, as Docker prints them).</summary>
    internal static long? ParseMb(string text)
    {
        text = text.Trim();
        var i = 0;
        while (i < text.Length && (char.IsDigit(text[i]) || text[i] == '.')) i++;
        if (i == 0 || !double.TryParse(text[..i], NumberStyles.Float, CultureInfo.InvariantCulture, out var value)) return null;
        var factor = text[i..].Trim().ToUpperInvariant() switch
        {
            "B" or "" => 1e-6,
            "KB" => 1e-3,
            "MB" => 1,
            "GB" => 1e3,
            "TB" => 1e6,
            _ => double.NaN,
        };
        return double.IsNaN(factor) ? null : (long)Math.Round(value * factor);
    }

    /// <summary>The shared folder's size, or null when it holds too many files to count quickly.</summary>
    internal static long? FolderMb(string folder)
    {
        if (!Directory.Exists(folder)) return 0;
        long bytes = 0, files = 0;
        var options = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.ReparsePoint };
        foreach (var file in new DirectoryInfo(folder).EnumerateFiles("*", options))
        {
            if (++files > 500_000) return null;
            try { bytes += file.Length; } catch { /* gone */ }
        }
        return bytes / 1_000_000;
    }

    private static long? FreeMb(string folder)
    {
        try
        {
            var path = Directory.Exists(folder) ? folder : Paths.UserHome;
            return new DriveInfo(Path.GetPathRoot(Path.GetFullPath(path))!).AvailableFreeSpace / 1_000_000;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>One line for the terminal UI and msc status.</summary>
    public static string Describe(MachineSettings settings, JsonObject? disk)
    {
        var limits = Limits(settings);
        var text = $"{Gb(Mb(limits["memoryMb"]) ?? 0)} memory · {Mb(limits["cpus"]) ?? 0} CPUs{(limits["gpu"] is not null ? " · GPU" : "")}";
        if (settings.IsHost) text += " (this computer)";
        if (disk is null) return text;
        if (settings.IsHost)
            return Mb(disk["freeMb"]) is { } free ? $"{text} · {Gb(free)} free" : text;
        var parts = new[] { ("image", "imageMb"), ("home", "homeMb"), ("folder", "folderMb") }
            .Select(p => (p.Item1, Mb: Mb(disk[p.Item2]))).Where(p => p.Mb is not null).Select(p => (p.Item1, Mb: p.Mb!.Value)).ToList();
        if (parts.Count == 0) return text;
        return $"{text} · disk {Gb(parts.Sum(p => p.Mb))} ({string.Join(" · ", parts.Select(p => $"{p.Item1} {Gb(p.Mb)}"))})";
    }

    /// <summary>A number in a JSON node, whether it was stored as int or long.</summary>
    private static long? Mb(JsonNode? node) =>
        node is JsonValue v ? v.TryGetValue<long>(out var l) ? l : v.TryGetValue<int>(out var i) ? i : v.TryGetValue<double>(out var d) ? (long)d : null : null;

    public static string Gb(long mb) => mb >= 1000 ? $"{mb / 1000.0:0.#} GB" : $"{mb} MB";
}
