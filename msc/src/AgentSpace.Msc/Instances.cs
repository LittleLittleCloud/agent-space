// One computer, several instances: at most one in host mode and any number in container mode. Each is paired on its
// own and is a separate machine in a space (possibly a different space on a different server).
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AgentSpace.Msc;

public sealed record InstanceInfo(string Name, ConnectorConfig Config)
{
    /// <summary>Its saved mode (instances are migrated to one before they get here).</summary>
    public bool IsHost => Modes.Parse(Config.Settings?.Mode) == Modes.Host;
    public string Mode => IsHost ? Modes.Host : Modes.Container;
}

public static partial class Instances
{
    /// <summary>The name a first container instance gets, and what a pre-0.27 container pairing becomes.</summary>
    public const string DefaultName = "default";
    public const string HostName = "host";

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{0,31}$")]
    private static partial Regex NamePattern();

    public static bool ValidName(string name) => NamePattern().IsMatch(name);

    /// <summary>The paired instances, by name.</summary>
    public static List<InstanceInfo> List()
    {
        if (!Directory.Exists(Paths.InstancesDir)) return [];
        var list = new List<InstanceInfo>();
        foreach (var dir in Directory.GetDirectories(Paths.InstancesDir).Order(StringComparer.Ordinal))
        {
            var name = Path.GetFileName(dir);
            if (!ValidName(name)) continue;
            if (ConfigStore.LoadFrom(Path.Combine(dir, "config.json")) is { IsPaired: true } config) list.Add(new InstanceInfo(name, config));
        }
        return list;
    }

    /// <summary>Instances in container mode that are still in their space: they share Docker's memory and CPUs.</summary>
    /// <summary>
    /// With several instances each keeps the mode it was paired in: a machine in a space doesn't change what it is,
    /// and a computer never ends up with two host instances. msc set mode, the terminal UI and the old allow/deny
    /// shell aliases all ask this.
    /// </summary>
    public static string? ModeLocked() => List().Count(i => !i.Config.IsRemoved) > 1
        ? "With several instances, each keeps the mode it was paired in, so a machine in a space doesn't change what it is. Add an instance in the other mode instead (msc pair --container or --host), or remove this one: msc remove <name>"
        : null;

    public static int ContainerCount() => Math.Max(1, List().Count(i => !i.IsHost && !i.Config.IsRemoved));

    /// <summary>
    /// Picks the instance a command works for when -i and AGENT_SPACE_INSTANCE didn't: the only one. With none, the
    /// process has no instance (pair makes one); with several, the commands that need one ask for -i.
    /// </summary>
    public static void Resolve()
    {
        Migrate();
        if (Paths.Instance is not null) return;
        var all = List();
        if (all.Count == 1) Paths.Instance = all[0].Name;
    }

    /// <summary>The instance for -i, which must exist.</summary>
    public static void Choose(string name)
    {
        Migrate();
        if (!List().Any(i => i.Name == name))
            throw new UserError($"There's no instance \"{name}\" on this computer.{Known()}");
        Paths.Instance = name;
    }

    public static string Known()
    {
        var names = List().Select(i => i.Name).ToList();
        return names.Count == 0 ? " Pair one with: msc pair --server <url>" : $" Instances: {string.Join(", ", names)}.";
    }

    /// <summary>The name for a new container instance: default for the first, then sandbox-2, sandbox-3…</summary>
    public static string NewContainerName()
    {
        var taken = Directory.Exists(Paths.InstancesDir) ? Directory.GetDirectories(Paths.InstancesDir).Select(Path.GetFileName).ToHashSet() : [];
        if (!taken.Contains(DefaultName) && !List().Any()) return DefaultName;
        for (var n = 2; ; n++)
        {
            if (!taken.Contains($"sandbox-{n}")) return $"sandbox-{n}";
        }
    }

    /// <summary>
    /// Before msc 0.27, ~/.agent-space held one pairing at its root. Moves it, with its switches, state and job files,
    /// into instances/default (container mode) or instances/host (host mode). Its container, home volume and shared
    /// folder are named by machine id and name, so they stay. Leaves a config.json at the root that older versions
    /// read as "removed", so a downgrade says what happened instead of acting on a stale pairing.
    /// </summary>
    public static void Migrate()
    {
        var legacy = ConfigStore.LoadFrom(Paths.LegacyConfigFile);
        if (legacy is not { IsPaired: true }) return;
        using var gate = FileLock.Wait("instances.lock", TimeSpan.FromSeconds(30));
        legacy = ConfigStore.LoadFrom(Paths.LegacyConfigFile);
        if (legacy is not { IsPaired: true }) return;

        var saved = Paths.Instance;
        Paths.Instance = null; // the old files are at the root
        var mode = MachineSettings.Chosen(legacy).Mode; // also migrates pre-0.24 settings, at the root
        legacy = ConfigStore.LoadFrom(Paths.LegacyConfigFile) ?? legacy;
        var name = mode == Modes.Host ? HostName : DefaultName;
        var dir = Paths.InstanceDir(name);
        Directory.CreateDirectory(dir);
        Native.Chmod(Paths.InstancesDir, 0b111_000_000);
        Native.Chmod(dir, 0b111_000_000);
        foreach (var file in new[] { "local.json", "state.json" })
        {
            var from = Path.Combine(Paths.Home, file);
            if (File.Exists(from)) File.Move(from, Path.Combine(dir, file), overwrite: true);
        }
        var jobs = Path.Combine(Paths.Home, "jobs");
        if (Directory.Exists(jobs) && !Directory.Exists(Path.Combine(dir, "jobs"))) Directory.Move(jobs, Path.Combine(dir, "jobs"));

        Paths.Instance = name;
        ConfigStore.Save(legacy);
        Paths.Instance = saved;

        // What an older msc finds at the root: removed, with nothing to connect with.
        var tmp = Paths.LegacyConfigFile + ".tmp";
        File.WriteAllText(tmp, new JsonObject
        {
            ["server"] = legacy.Server,
            ["machineId"] = legacy.MachineId,
            ["name"] = legacy.Name,
            ["secret"] = "",
            ["removed"] = true,
            ["note"] = $"Moved to instances/{name} by msc {Versions.Connector}: this computer can have several instances now. Use msc 0.27 or later.",
        }.ToJsonString());
        File.Move(tmp, Paths.LegacyConfigFile, overwrite: true);
        Log.Write($"moved the pairing of \"{legacy.Name}\" into instances/{name}");
    }

    /// <summary>
    /// The id of this computer that its instances share, made once. It never leaves the computer as is: hello sends a
    /// hash of it, and the server hashes that again with the space, so only machines in the same space match.
    /// </summary>
    public static string ComputerId()
    {
        try
        {
            if (JsonNode.Parse(File.ReadAllText(Paths.ComputerFile))?["computerId"]?.GetValue<string>() is { Length: >= 16 } id) return id;
        }
        catch
        {
            // Made below.
        }
        using var gate = FileLock.Wait("computer.lock", TimeSpan.FromSeconds(10));
        try
        {
            if (JsonNode.Parse(File.ReadAllText(Paths.ComputerFile))?["computerId"]?.GetValue<string>() is { Length: >= 16 } id) return id;
        }
        catch
        {
            // Made now.
        }
        var made = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        Directory.CreateDirectory(Paths.Home);
        File.WriteAllText(Paths.ComputerFile, new JsonObject { ["computerId"] = made }.ToJsonString());
        Native.Chmod(Paths.ComputerFile, 0b110_000_000);
        return made;
    }

    /// <summary>What hello carries: the computer id hashed with the server, so the raw id stays here.</summary>
    public static string ComputerKey(string server) =>
        Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes($"agent-space-computer:{ComputerId()}:{server}")))[..32];

    /// <summary>The other instances on this computer: what a host instance with shell on can see into.</summary>
    public static List<InstanceInfo> Others(string name) => List().Where(i => i.Name != name && !i.Config.IsRemoved).ToList();

    /// <summary>What Remove leaves behind, said before it: the shared folder, a container's home, and the space's entry.</summary>
    public static string KeptNote(InstanceInfo instance)
    {
        var note = $"Its shared folder ~/AgentSpace/{instance.Config.Name} is kept.";
        if (!instance.IsHost)
        {
            var volume = Docker.HomeVolume(instance.Config.MachineId);
            note += $" So is the container's home, in the Docker volume {volume} (to delete that too, for good: docker volume rm {volume}).";
        }
        if (!instance.Config.IsRemoved) note += " The machine stays listed in its space until an admin removes it there.";
        return note;
    }

    /// <summary>Removes an instance: its container, its pairing and files. Its shared folder and home volume are kept (KeptNote).</summary>
    public static async Task Remove(InstanceInfo instance)
    {
        try { await Backends.For(instance.Config.Settings ?? new MachineSettings()).Remove(instance.Config.MachineId); } catch { /* no Docker */ }
        var dir = Paths.InstanceDir(instance.Name);
        // The running child sees its config disappear and stops; the jobs folder may hold the container's files.
        File.Delete(Path.Combine(dir, "config.json"));
        try { Directory.Delete(dir, recursive: true); } catch { /* files the container's user owns; harmless */ }
    }
}

/// <summary>A lock between msc processes (the service's instances, a CLI command): a file held open exclusively.</summary>
public static class FileLock
{
    public static FileStream Wait(string name, TimeSpan timeout)
    {
        Directory.CreateDirectory(Paths.Home);
        var path = Path.Combine(Paths.Home, name);
        var until = DateTime.UtcNow + timeout;
        while (true)
        {
            try
            {
                return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            }
            catch (IOException) when (DateTime.UtcNow < until)
            {
                Thread.Sleep(200);
            }
        }
    }

    public static async Task<FileStream> WaitAsync(string name, TimeSpan timeout, CancellationToken ct = default)
    {
        Directory.CreateDirectory(Paths.Home);
        var path = Path.Combine(Paths.Home, name);
        var until = DateTime.UtcNow + timeout;
        while (true)
        {
            try
            {
                return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            }
            catch (IOException) when (DateTime.UtcNow < until)
            {
                await Task.Delay(500, ct);
            }
        }
    }
}
