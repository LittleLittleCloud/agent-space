using System.Diagnostics;
using System.Text.Json.Nodes;

namespace AgentSpace.Msc;

public static class Cli
{
    public static string Help => $"""
        msc {Versions.Connector} — the Agent Space machine-space connector

        Usage:
          msc                    Open the terminal UI (status, pairing, shares, doctor, log).
          msc pair --server <url> [--no-service]
                                 Pair from this computer: shows a code to enter on the space's page
                                 (Add a computer → "Code shown by the connector").
          msc pair <CODE> --server <url> [--no-service]
                                 Pair with the code from the space's page.
                                 Both build the work container and install a service that keeps it connected.
          msc pair --container [--name <name>] | --host  [<CODE>] [--server <url>]
                                 Add an instance: each is a machine of its own in a space (any space, any
                                 server). --container: another work container (named default, sandbox-2…);
                                 --host: directly on this computer, one per computer. -i <name> pairs that
                                 instance again.
          msc instances          List this computer's instances.
          msc remove <name>      Remove an instance: its container and pairing (its shared folder is kept).
          msc rename <name> <new name>
                                 Rename an instance here (its name in the space stays).
          msc install            Install (or reinstall) the service; it runs every instance.
          msc restart            Restart the service.
          msc run                Connect and serve in the foreground (every instance; -i <name> for one).
          msc supervise          Run, restarting it when it fails (what the Windows login item runs).
          msc status             Show this computer's pairing and connection.
          msc doctor [--json]    Check Docker, the work container, the service, the connection and the server.
          msc share <folder> [--name <name>] [--write]
                                 Let the work container see an existing folder at /shares/<name>
                                 (read-only unless --write). The running connector picks it up within
                                 seconds (after running jobs end).
          msc unshare <name>     Stop sharing a folder.
          msc shares             List the shared folders.
          msc set mode container|host
                                 (One instance only; with several, each keeps its mode.)
                                 Where the space's work happens on this computer. container (the default,
                                 needs Docker): commands, the mouse, keyboard and screen (a desktop that
                                 members can watch from the space as a remote desktop) and a browser (Chrome,
                                 downloaded the first time it is used, about 210 MB) are all inside the work
                                 container. host: directly on this computer (for a VM or a dedicated
                                 computer), each turned on separately below. Switching turns shell, computer
                                 and browser off. (docker is accepted for container.)
          msc set network on|off Container mode: the work container's network access (default on).
          msc set gpu on|off|shared
                                 Container mode: the GPU (default off). On for one instance at a time, since
                                 containers that share a GPU share its memory; shared turns it on alongside
                                 others knowingly.
          msc set memory|cpus <value>|auto
                                 Container mode: the work container's memory (e.g. 8g) and CPUs; auto (the
                                 default) is 75% of the memory Docker has and all its CPUs but one (on macOS
                                 and Windows, Docker Desktop's VM, set in its settings), split evenly among
                                 the container instances.
          msc set shell|computer|browser on|off [--for <minutes>]
                                 Host mode, all off by default. shell: the space's commands run on this
                                 computer (bash; PowerShell 7 on Windows); while off it runs no commands.
                                 computer: this computer's screen, mouse and keyboard (cua computer-server,
                                 installed with uv). browser: a Space in ego lite, with your real logins.
                                 Without --for it stays on until turned off.
                                 All of these are chosen only here, never from the space.
          msc test computer      Check computer use end to end while it is allowed: one screenshot (saved
                                 to ~/.agent-space/logs), a 10-point cursor nudge and back, and whether
                                 macOS allows clicks and typing. macOS checks the app that starts msc.
          msc update [--check]   Update to the version that matches the server (--check: only say whether one is available).
          msc uninstall          Stop the service, remove every instance's container and pairing.
                                 The shared folder ~/AgentSpace/<name> is kept.
          msc version

        With several instances, commands about one take -i <name> (status and doctor show them all).
        """;

    private static string? Option(string[] args, string name)
    {
        var i = Array.IndexOf(args, name);
        return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
    }

    /// <summary>The first argument that isn't an option or an option's value.</summary>
    private static string? Positional(string[] args, params string[] valued)
    {
        for (var i = 0; i < args.Length; i++)
        {
            if (args[i].StartsWith("--")) { if (valued.Contains(args[i])) i++; continue; }
            return args[i];
        }
        return null;
    }

    /// <summary>Set by -i/--instance or AGENT_SPACE_INSTANCE: the command works for that instance only.</summary>
    private static bool chosen;

    /// <summary>Commands that run inside the work container or report the version: no instances there.</summary>
    private static readonly HashSet<string> NoInstances = ["jobrun", "desktop", "browser", "version", "--version", "help", "--help", "-h", "permissions"];

    public static async Task<int> Run(string[] argv)
    {
        var command = argv.Length > 0 ? argv[0] : "help";
        var args = argv.Skip(1).ToArray();
        try
        {
            if (!NoInstances.Contains(command))
            {
                var at = Array.FindIndex(args, a => a is "-i" or "--instance");
                if (at >= 0)
                {
                    var name = at + 1 < args.Length ? args[at + 1] : throw new UserError("-i takes an instance's name (msc instances lists them).");
                    args = args.Take(at).Concat(args.Skip(at + 2)).ToArray();
                    Instances.Choose(name);
                    chosen = true;
                }
                else if (Paths.Instance is not null)
                {
                    Instances.Migrate();
                    chosen = true;
                }
                else Instances.Resolve();
            }
            switch (command)
            {
                case "instances": ListInstances(); return 0;
                case "remove": await RemoveInstance(args); return 0;
                case "rename": RenameInstance(args); return 0;
                case "pair": await Pair(args); return 0;
                case "install": await Install(); return 0;
                case "restart": RequireAny(); await Service.Restart(); Console.WriteLine("Restarted the service."); return 0;
                case "run": return await RunConnector();
                case "supervise": return await Supervise();
                case "status": await Status(); return 0;
                case "doctor": return await Doctor(args.Contains("--json"));
                case "share": Share(args); return 0;
                case "unshare": Unshare(args); return 0;
                case "shares": ListShares(); return 0;
                case "allow": await Allow(args); return 0; // before msc 0.24: msc set <kind> on (and msc allow shell = host mode)
                case "deny": Deny(args); return 0;
                case "set": await SetSetting(args); return 0;
                case "test": return await TestComputer(args);
                case "jobrun": return await HostJob.Run(args);
                case "desktop": return X11Desktop.Run(args); // inside the work container (container mode)
                case "browser": return await CdpBrowser.Run(args); // inside the work container (container mode)
                case "permissions": // for doctor: what macOS allows this process (run through launchd)
                    Console.WriteLine(Native.MacPermissions() is var (screen, ax) ? $"{screen} {ax}" : "unknown");
                    return 0;
                case "update": return await Update(args);
                case "uninstall": await Uninstall(args); return 0;
                case "version" or "--version": Console.WriteLine(Versions.Connector); return 0;
                case "help" or "--help" or "-h": Console.WriteLine(Help); return 0;
                default: Console.WriteLine(Help); return 1;
            }
        }
        catch (UserError error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    /// <summary>
    /// Which instance a pairing goes to: -i pairs an existing one again (keeping its mode); --host adds the host
    /// instance (one per computer); --container adds a container instance. With no instance yet, a plain msc pair
    /// makes the first container instance, as before.
    /// </summary>
    internal static (string Name, string Mode) PairTarget(string[] args, List<InstanceInfo> existing, string? instance, bool chosenInstance)
    {
        var host = args.Contains("--host");
        var container = args.Contains("--container");
        if (host && container) throw new UserError("Say one: --container or --host.");
        var name = Option(args, "--name");
        if (chosenInstance && instance is not null)
        {
            if (host || container || name is not null) throw new UserError("-i pairs that instance again, in its own mode; leave out --host, --container and --name.");
            var again = existing.First(i => i.Name == instance);
            return (again.Name, again.Mode);
        }
        var live = existing.Where(i => !i.Config.IsRemoved).ToList();
        if (!host && !container && live.Count > 0)
            throw new UserError($"This computer has {(live.Count == 1 ? "an instance" : "instances")} already ({string.Join(", ", live.Select(i => $"{i.Name}: {i.Mode}"))}). Add one with --container [--name <name>] or --host, or pair one again with -i <name>.");
        if (host && live.FirstOrDefault(i => i.IsHost) is { } taken)
            throw new UserError($"This computer has its host instance already ({taken.Name}); there is one per computer. Pair it again with -i {taken.Name}, or remove it first: msc remove {taken.Name}");
        name ??= host ? (live.Any(i => i.Name == Instances.HostName) ? "host-2" : Instances.HostName) : Instances.NewContainerName();
        if (!Instances.ValidName(name)) throw new UserError("An instance's name: lowercase letters, digits and dashes, up to 32.");
        if (live.Any(i => i.Name == name)) throw new UserError($"There's an instance \"{name}\" already. Pick another with --name, or pair it again with -i {name}.");
        return (name, host ? Modes.Host : Modes.Container);
    }

    private static async Task Pair(string[] args)
    {
        var code = Positional(args, "--server", "--name");
        var existing = Instances.List();
        var (instance, mode) = PairTarget(args, existing, Paths.Instance, chosen);
        var others = Instances.Others(instance);
        var server = Pairing.NormalizeServer(Option(args, "--server") ?? (chosen ? ConfigStore.Load()?.Server : null) ?? others.FirstOrDefault()?.Config.Server ?? "");
        if (mode == Modes.Host && others.Count > 0 && !Confirm(args, HostWarning(others)))
            throw new UserError("Cancelled.");
        Paths.Instance = instance;
        // Docker is optional: a VM or dedicated computer can work in host mode instead (msc pair --host).
        var docker = mode == Modes.Container && await Docker.ServerVersion() is not null;

        Paired paired;
        if (code is not null)
        {
            paired = await Pairing.RedeemCode(server, code, Console.WriteLine);
        }
        else
        {
            var request = await Pairing.RequestCode(server, Console.WriteLine);
            Console.WriteLine();
            Console.WriteLine($"  Pairing code:  {request.Code}");
            Console.WriteLine();
            Console.WriteLine($"  Open {request.ApproveUrl}, go to your shared computer space,");
            Console.WriteLine("  choose \"Add a computer\" and enter the code. It expires in 10 minutes.");
            Console.WriteLine();
            Console.WriteLine("Waiting… (Ctrl+C to cancel)");
            using var cts = new CancellationTokenSource();
            Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
            try
            {
                paired = await Pairing.WaitForApproval(server, request, cts.Token);
            }
            catch (OperationCanceledException)
            {
                throw new UserError("Cancelled.");
            }
        }
        var config = paired.Config;
        if (mode == Modes.Host && !MachineSettings.Chosen(config).IsHost) Settings.SetMode(config, Modes.Host);
        Console.WriteLine($"Paired as \"{config.Name}\"{(paired.SpaceName is { } space ? $" in the space \"{space}\"" : "")}{(existing.Count > 0 || instance != Instances.DefaultName ? $" (the instance {instance}, {mode} mode)" : "")}. Shared folder: {Paths.WorkspaceDir(config.Name)}");
        if (mode == Modes.Host)
        {
            Console.WriteLine("Host mode: the space's work happens directly on this computer. Shell, computer and browser are off; turn on what");
            Console.WriteLine($"the space may use: msc set shell|computer|browser on [--for <minutes>]{(Instances.List().Count > 1 ? $" -i {instance}" : "")}");
        }
        else if (docker)
        {
            Console.WriteLine("Building the work container (a few minutes the first time)…");
            await Docker.EnsureImage(config.Server);
        }
        else
        {
            Console.WriteLine("Docker is not available, so there is no work container. Either install Docker, or (in a VM or on a dedicated");
            Console.WriteLine("computer) work directly on it: msc remove, then msc pair --host, and turn on what the space may use: msc set shell on (and computer, browser).");
        }
        if (args.Contains("--no-service"))
        {
            Console.WriteLine($"Done. Start it with: msc run{(Instances.List().Count > 1 ? $" -i {instance}" : "")}");
            return;
        }
        if ((await Service.Status()).Running && existing.Count > 0)
        {
            Console.WriteLine("The service connects it within seconds (it runs every instance on this computer).");
            return;
        }
        Console.WriteLine($"Installed {await Service.Install()}. It connects now and at every login.");
        Console.WriteLine($"Log: {Paths.LogFile}");
    }

    /// <summary>What a host instance can reach: everything of the other instances on this computer.</summary>
    internal static string HostWarning(List<InstanceInfo> others) =>
        $"This computer also has {string.Join(", ", others.Select(o => $"{o.Name} ({o.Config.Server})"))}. With shell on, the host instance's space can run commands on this computer itself, so it can read those instances' files, containers and pairings too.";

    /// <summary>Asks at a terminal; elsewhere only --yes says yes.</summary>
    private static bool Confirm(string[] args, string warning)
    {
        Console.WriteLine(warning);
        if (args.Contains("--yes")) return true;
        if (Console.IsInputRedirected)
        {
            Console.WriteLine("Run it again with --yes to go ahead.");
            return false;
        }
        Console.Write("Go ahead? [y/N] ");
        return Console.ReadLine()?.Trim().ToLowerInvariant() is "y" or "yes";
    }

    private static string Kind(string[] args) => Positional(args, "--for") is { } kind && Grants.Kinds.Contains(kind)
        ? kind
        : throw new UserError("Say which: computer, browser or shell.");

    private static long? Until(string[] args)
    {
        if (Option(args, "--for") is not { } forText) return null;
        if (!int.TryParse(forText, out var minutes) || minutes < 1) throw new UserError("--for takes a number of minutes.");
        return Jobs.Now + minutes * 60_000L;
    }

    /// <summary>
    /// msc allow, from before msc 0.24. allow shell meant "run commands directly", which is host mode now; computer
    /// and browser are host mode's switches (in container mode they are always on, in the container).
    /// </summary>
    private static async Task Allow(string[] args)
    {
        var config = ConfigStore.RequirePaired();
        var kind = Kind(args);
        if (kind == Grants.Shell && MachineSettings.Chosen(config).Mode != Modes.Host)
        {
            if (Instances.ModeLocked() is { } locked) throw new UserError(locked);
            Settings.SetMode(config, Modes.Host);
            Console.WriteLine("This computer is in host mode now: the space's work happens directly on it, not in a container.");
        }
        Console.WriteLine($"(msc allow is now: msc set {kind} on)");
        await TurnOn(config, kind, Until(args));
    }

    private static async Task TurnOn(ConnectorConfig config, string kind, long? until)
    {
        await Capabilities.Allow(kind, config, until, Console.WriteLine);
        var grant = Grants.Get(kind);
        Console.WriteLine(kind switch
        {
            Grants.Computer => $"Computer use is {Grants.Describe(grant)}. Admins of the space can now see the screen and use the mouse and keyboard of this computer.",
            Grants.Browser => $"Browser use is {Grants.Describe(grant)}. Admins of the space can now browse in an ego lite Space with this computer's logins.",
            _ => $"Shell is {Grants.Describe(grant)}. Members' commands run here as {Environment.UserName}, with no container: use it in a VM or on a dedicated computer.",
        });
        Console.WriteLine($"Turn it off with: msc set {kind} off");
    }

    /// <summary>
    /// The real path with no space involved: starts computer-server the way the service does, takes one
    /// screenshot and nudges the cursor (which needs Accessibility) by 10 points and back.
    /// </summary>
    private static async Task<int> TestComputer(string[] args)
    {
        if (Positional(args) != "computer") throw new UserError("Usage: msc test computer");
        var config = ConfigStore.RequirePaired();
        if (Grants.Active(Grants.Computer, config.MachineId) is null) throw new UserError(MachineSettings.Chosen(config).IsHost ? "Computer use is off. Turn it on first: msc set computer on --for 5" : "msc test computer checks this computer's own screen, which is used in host mode (msc set mode host, then msc set computer on --for 5). In container mode, computer use is the container's desktop: msc doctor checks it.");
        var computer = CuaComputer.Host;
        var failed = false;
        try
        {
            try
            {
                var shot = await computer.Screenshot();
                var file = Path.Combine(Paths.Home, "logs", $"test-screenshot{(shot.MimeType == "image/png" ? ".png" : ".jpg")}");
                Directory.CreateDirectory(Path.GetDirectoryName(file)!);
                await File.WriteAllBytesAsync(file, Convert.FromBase64String(shot.Base64));
                Console.WriteLine($"✓ Screenshot {shot.Width}x{shot.Height} ({shot.MimeType}), saved to {file}");
            }
            catch (JobError e)
            {
                failed = true;
                Console.WriteLine($"✗ Screenshot: {e.Message}");
            }

            var (x, y) = await computer.CursorPosition();
            var (w, h) = await computer.ScreenSize();
            var nx = x + 10 < w ? x + 10 : x - 10;
            await computer.Move(nx, y);
            var moved = await computer.CursorPosition();
            await computer.Move(x, y);
            if (Math.Abs(moved.X - nx) <= 2 && Math.Abs(moved.Y - y) <= 2)
                Console.WriteLine($"✓ Mouse: moved the cursor from {x},{y} to {moved.X},{moved.Y} and back");
            else
            {
                failed = true;
                Console.WriteLine($"✗ Mouse: asked for {nx},{y} but the cursor is at {moved.X},{moved.Y}. {CuaComputer.PermissionHelp}");
            }
            // Moving the cursor works without Accessibility; clicks and typing don't, and macOS drops them
            // silently. Ask macOS instead of clicking something on the person's screen.
            if (Native.MacPermissions() is { Accessibility: false })
            {
                failed = true;
                Console.WriteLine($"✗ Clicks and typing: macOS hasn't allowed Accessibility. {CuaComputer.PermissionHelp}");
            }
            else if (Native.MacPermissions() is not null)
                Console.WriteLine("✓ Clicks and typing: Accessibility allowed");
        }
        finally
        {
            await computer.Stop();
        }
        return failed ? 1 : 0;
    }

    /// <summary>msc set: the computer's own settings (the space only shows them).</summary>
    private static async Task SetSetting(string[] args)
    {
        var config = ConfigStore.RequirePaired();
        var name = args.ElementAtOrDefault(0);
        const string usage = "Usage: msc set mode container|host, msc set network on|off, msc set gpu on|off|shared, msc set memory|cpus <value>|auto (container mode), msc set shell|computer|browser on|off [--for <minutes>] (host mode)";
        if (name == "mode")
        {
            if (Instances.ModeLocked() is { } locked) throw new UserError(locked);
            var mode = Modes.Parse(args.ElementAtOrDefault(1)) ?? throw new UserError("Usage: msc set mode container|host");
            var changed = Settings.SetMode(config, mode);
            Console.WriteLine(mode == Modes.Host
                ? $"{(changed ? "This computer is in host mode now" : "This computer is in host mode")}: the space's work happens directly on it, with no container. Shell, computer and browser are off; turn on what the space may use: msc set shell|computer|browser on [--for <minutes>]."
                : $"{(changed ? "This computer is in container mode now" : "This computer is in container mode")}: commands, the desktop and the browser are all inside the work container{(changed ? "; the running connector switches within seconds (after running jobs end)" : "")}.");
            if (mode == Modes.Container && await Docker.ServerVersion() is null)
                Console.WriteLine("Note: Docker isn't available on this computer, so there is no work container until it is installed and running.");
            return;
        }
        if (name is "memory" or "cpus")
        {
            var text = args.ElementAtOrDefault(1) ?? throw new UserError("Usage: msc set memory <size, e.g. 8g>|auto, msc set cpus <count>|auto");
            await Docker.ReadCapacity();
            long? limit = text == "auto" ? null : name == "memory" ? ParseMemoryMb(text) : int.TryParse(text, out var n) && n >= 1 && n <= Sizes.DockerCpus ? n : throw new UserError($"CPUs: a whole number from 1 to {Sizes.DockerCpus} (what Docker has{DockerDesktopNote}), or auto.");
            if (name == "memory" && limit is { } mb && (mb < 512 || mb > Sizes.DockerMemoryMb)) throw new UserError($"Memory: from 512m to {Sizes.Gb(Sizes.DockerMemoryMb)} (what Docker has{DockerDesktopNote}), or auto.");
            Settings.SetLimit(config, name, limit);
            var now = MachineSettings.Chosen(config);
            Console.WriteLine($"The work container may use {(name == "memory" ? Sizes.Gb(Sizes.MemoryMb(now)) + " of memory" : Sizes.Cpus(now) + " CPUs")}{(limit is null ? " (automatic)" : "")}. The running connector applies it within seconds (after running jobs end; the container is recreated).");
            return;
        }
        if (name == "gpu" && args.ElementAtOrDefault(1) is "on" or "off" or "shared")
        {
            var gpu = args[1];
            Settings.SetGpu(config, gpu);
            Console.WriteLine($"GPU is {gpu} for the work container. The running connector applies it within seconds (after running jobs end; the container is recreated).");
            if (gpu == "shared") Console.WriteLine("Note: containers that share the GPU share its memory with nothing keeping them apart, and slow each other down.");
            return;
        }
        bool? value = args.ElementAtOrDefault(1) switch { "on" => true, "off" => false, _ => null };
        if (value is null) throw new UserError(usage);
        switch (name)
        {
            case "network":
                Settings.Set(config, name, value.Value);
                Console.WriteLine($"Network access is {(value.Value ? "on" : "off")} for the work container. The running connector applies it within seconds (after running jobs end; the container is recreated).");
                if (!value.Value) Console.WriteLine("Note: without the network, the container's browser can only open local pages.");
                return;
            case "shell" or "computer" or "browser":
                if (value.Value && name == Grants.Shell && MachineSettings.Chosen(config).IsHost && Instances.Others(Paths.Instance ?? "") is { Count: > 0 } others && !Confirm(args, HostWarning(others)))
                    throw new UserError("Cancelled; shell stays off.");
                if (value.Value) await TurnOn(config, name, Until(args));
                else
                {
                    if (!MachineSettings.Chosen(config).IsHost) throw new UserError($"In container mode, {(name == "shell" ? "commands always run" : $"{name} use is always on,")} in the work container. To use this computer itself: msc set mode host.");
                    Grants.Set(name, null);
                    Console.WriteLine($"{Grants.Label(name)} is off. The running connector stops it within seconds.");
                }
                return;
            case "desktop":
                // From msc 0.23: the desktop was a container setting; container mode always has it now.
                Console.WriteLine(MachineSettings.Chosen(config).IsHost
                    ? "There's no desktop setting any more: the container's desktop is always there in container mode (msc set mode container). This computer is in host mode."
                    : "There's no desktop setting any more: in container mode the container's desktop (computer use and the remote desktop) and browser are always there.");
                return;
            default:
                throw new UserError(usage);
        }
    }

    private static string DockerDesktopNote => OperatingSystem.IsLinux() ? "" : "; Docker Desktop's settings give its VM more";

    /// <summary>"8g", "8gb", "512m", "2048" (MB) in MB.</summary>
    internal static long ParseMemoryMb(string text)
    {
        var t = text.Trim().ToLowerInvariant().TrimEnd('b');
        var factor = t.EndsWith('g') ? 1024 : 1;
        t = t.TrimEnd('g', 'm');
        return double.TryParse(t, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var v) && v > 0
            ? (long)Math.Round(v * factor)
            : throw new UserError("Memory: a size like 8g or 512m, or auto.");
    }

    /// <summary>msc deny, from before msc 0.24: msc set &lt;kind&gt; off; deny shell meant "back to the container".</summary>
    private static void Deny(string[] args)
    {
        var config = ConfigStore.RequirePaired();
        var kind = Kind(args);
        if (kind == Grants.Shell && MachineSettings.Chosen(config).IsHost)
        {
            if (Instances.ModeLocked() is { } locked) throw new UserError(locked);
            Settings.SetMode(config, Modes.Container);
            Console.WriteLine("This computer is in container mode now: commands, the desktop and the browser are inside the work container. (msc deny shell is now: msc set mode container)");
            return;
        }
        Grants.Set(kind, null);
        Console.WriteLine($"{Grants.Label(kind)} is off. (msc deny is now: msc set {kind} off)");
    }

    private static void RequireAny()
    {
        if (Instances.List().Count == 0) throw new UserError("Not paired: run \"msc pair --server <url>\" first.");
    }

    private static async Task Install()
    {
        RequireAny();
        Console.WriteLine($"Installed {await Service.Install()}. It connects now and at every login.");
        Console.WriteLine($"Log: {Paths.LogFile}");
    }

    private static async Task<int> RunConnector()
    {
        if (!chosen) return await RunInstances();
        var config = ConfigStore.RequirePaired();
        if (config.IsRemoved)
        {
            Console.WriteLine("This machine was removed from its space; pair it again to reconnect.");
            return 0;
        }
        Log.ToFile(rotate: !Supervisor.IsChild);
        using var running = Service.TryLockIn(Paths.Current, "run.lock");
        if (running is null)
        {
            // Two connectors with one pairing would keep replacing each other's connection.
            var message = $"msc is already running for the instance {Paths.Instance} (another msc run or the service holds its run.lock); not starting a second one.";
            Log.Write(message);
            Console.Error.WriteLine(message);
            return 2;
        }
        ConfigStore.EnsureDirs(config);
        Log.Write($"connector {Versions.Connector} starting for \"{config.Name}\"");
        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => cts.Cancel();
        if (Supervisor.IsChild) Supervisor.StopWithParent(cts);
        await new Connection(config).Run(cts.Token);
        return 0;
    }

    /// <summary>msc run with no instance named (what the service runs): every instance, each in its own process.</summary>
    private static async Task<int> RunInstances()
    {
        if (Instances.List().Count == 0) ConfigStore.RequirePaired(); // says how to pair
        Paths.Instance = null; // the service itself works for no one instance
        Log.ToFile();
        using var running = Service.TryLock("run.lock");
        if (running is null)
        {
            const string message = "msc is already running for this computer (another msc run or the service holds ~/.agent-space/run.lock); not starting a second one.";
            Log.Write(message);
            Console.Error.WriteLine(message);
            return 2;
        }
        Service.SaveRunning();
        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => cts.Cancel();
        await new Supervisor().Run(cts.Token);
        return 0;
    }

    /// <summary>Keeps `run` going: restarts it 10 s after a failure; stops when it exits cleanly (machine removed).</summary>
    private static async Task<int> Supervise()
    {
        using var supervising = Service.TryLock("supervise.lock");
        if (supervising is null) return 0; // another supervisor (another session's login item, say) already runs it
        await File.WriteAllTextAsync(Paths.PidFile, Environment.ProcessId.ToString());
        var self = Environment.ProcessPath!;
        while (true)
        {
            Proc.RefreshPath();
            using var child = Process.Start(new ProcessStartInfo(self, "run") { UseShellExecute = false, CreateNoWindow = true });
            if (child is null) break;
            await child.WaitForExitAsync();
            if (child.ExitCode == 0) break;
            await Task.Delay(TimeSpan.FromSeconds(10));
        }
        File.Delete(Paths.PidFile);
        return 0;
    }

    /// <summary>Runs `each` for the chosen instance, or for every instance (with its name first) when none was chosen.</summary>
    private static async Task ForEachInstance(Func<Task> each)
    {
        if (chosen || Instances.List().Count <= 1)
        {
            await each();
            return;
        }
        var first = true;
        foreach (var instance in Instances.List())
        {
            if (!first) Console.WriteLine();
            first = false;
            Paths.Instance = instance.Name;
            Console.WriteLine($"── {instance.Name} ({instance.Mode}) ──");
            await each();
        }
        Paths.Instance = null;
    }

    private static async Task Status()
    {
        Console.WriteLine($"Connector: {Versions.Connector}");
        await ForEachInstance(StatusOfOne);
    }

    private static async Task StatusOfOne()
    {
        var config = ConfigStore.Load();
        if (config is not { IsPaired: true })
        {
            Console.WriteLine("Not paired. Run: msc pair --server <url>");
            return;
        }
        var settings = MachineSettings.Chosen(config);
        Console.WriteLine($"Machine:   {config.Name} ({config.MachineId}){(config.IsRemoved ? " — removed from its space" : "")}");
        Console.WriteLine($"Server:    {config.Server}");
        Console.WriteLine($"Folder:    {Paths.WorkspaceDir(config.Name)}");
        Console.WriteLine($"Settings:  {settings}");
        var state = ConnectorState.Load();
        var fresh = state is { IsFresh: true, Sizes: not null } && state.MachineId == config.MachineId;
        if (!fresh && !settings.IsHost) await Docker.ReadCapacity();
        Console.WriteLine($"Size:      {(fresh ? state!.Sizes : Sizes.Describe(settings, null))}");
        Console.WriteLine($"Shares:    {(config.Shares.Count == 0 ? "none" : string.Join(", ", config.Shares.Select(s => s.Name + (s.Write ? " (rw)" : ""))))}");
        var service = await Service.Status();
        Console.WriteLine($"Service:   {service.Kind}: {service.Detail}");
        Console.WriteLine($"Connected: {DescribeConnection(config)}");
    }

    public static string DescribeConnection(ConnectorConfig config)
    {
        var state = ConnectorState.Load();
        if (state is null || state.MachineId != config.MachineId) return "unknown (the connector hasn't run yet)";
        if (!state.IsFresh) return $"no — the connector isn't running (last report {Diagnostics.Ago(state.UpdatedAt)})";
        if (state.Connected) return $"yes, since {DateTimeOffset.FromUnixTimeMilliseconds(state.ConnectedSince ?? state.UpdatedAt).LocalDateTime:g}";
        return $"no — {state.LastError ?? state.LastDisconnect ?? "connecting"}";
    }

    private static async Task<int> Doctor(bool json)
    {
        if (!chosen && Instances.List().Count > 1)
        {
            if (json)
            {
                var all = new JsonArray();
                var failed = false;
                foreach (var instance in Instances.List())
                {
                    Paths.Instance = instance.Name;
                    var checks = await Diagnostics.Run();
                    failed |= checks.Any(c => c.Status == CheckStatus.Fail);
                    all.Add((JsonNode)new JsonObject
                    {
                        ["instance"] = instance.Name,
                        ["summary"] = Diagnostics.Summary(checks),
                        ["checks"] = new JsonArray(checks.Select(c => (JsonNode)c.ToJson()).ToArray()),
                    });
                }
                Console.WriteLine(new JsonObject { ["connectorVersion"] = Versions.Connector, ["instances"] = all }.ToJsonString(new() { WriteIndented = true }));
                return failed ? 2 : 0;
            }
            var code = 0;
            await ForEachInstance(async () => code = Math.Max(code, await DoctorOfOne(false)));
            return code;
        }
        return await DoctorOfOne(json);
    }

    private static async Task<int> DoctorOfOne(bool json)
    {
        if (json)
        {
            var checks = await Diagnostics.Run();
            Console.WriteLine(new JsonObject
            {
                ["connectorVersion"] = Versions.Connector,
                ["summary"] = Diagnostics.Summary(checks),
                ["checks"] = new JsonArray(checks.Select(c => (JsonNode)c.ToJson()).ToArray()),
            }.ToJsonString(new() { WriteIndented = true }));
            return checks.Any(c => c.Status == CheckStatus.Fail) ? 2 : 0;
        }
        var all = await Diagnostics.Run(onCheck: check =>
        {
            Console.WriteLine($"{check.Icon} {check.Title,-18} {check.Detail}");
            if (check.Hint is not null) Console.WriteLine($"  {"",-18} → {check.Hint}");
        });
        Console.WriteLine();
        Console.WriteLine(Diagnostics.Summary(all));
        return all.Any(c => c.Status == CheckStatus.Fail) ? 2 : 0;
    }

    private static void Share(string[] args)
    {
        var folder = Positional(args, "--name") ?? throw new UserError("Usage: msc share <folder> [--name <name>] [--write]");
        var config = ConfigStore.RequirePaired();
        var (shares, added) = Shares.Add(config.Shares, folder, Option(args, "--name"), args.Contains("--write"));
        config.Shares = shares;
        ConfigStore.Save(config);
        Console.WriteLine($"Shared {added.Path} as /shares/{added.Name} ({(added.Write ? "read-write" : "read-only")}).");
        Console.WriteLine("The container restarts to mount it once no job is running.");
    }

    private static void Unshare(string[] args)
    {
        var config = ConfigStore.RequirePaired();
        var name = args.FirstOrDefault() ?? throw new UserError("Usage: msc unshare <name>");
        config.Shares = Shares.Remove(config.Shares, name);
        ConfigStore.Save(config);
        Console.WriteLine($"Stopped sharing {name}. The container restarts once no job is running.");
    }

    private static void ListShares()
    {
        var shares = ConfigStore.RequirePaired().Shares;
        if (shares.Count == 0)
        {
            Console.WriteLine("No shared folders. Add one with: msc share <folder>");
            return;
        }
        foreach (var s in shares) Console.WriteLine($"/shares/{s.Name}  {(s.Write ? "read-write" : "read-only ")}  {s.Path}");
    }

    private static async Task<int> Update(string[] args)
    {
        Log.Quiet(); // progress lines are printed already
        var server = Pairing.NormalizeServer(Option(args, "--server") ?? ConfigStore.Load()?.Server ?? "");
        var info = await Updates.Check(server);
        if (info.Latest is null)
        {
            Console.WriteLine($"{server} doesn't name a connector release (a preview deployment, or it can't be reached). This is msc {info.Current}.");
            return args.Contains("--check") ? 0 : 1;
        }
        if (!info.Available)
        {
            Console.WriteLine($"msc {info.Current} is up to date (the server's version is {info.Latest}).");
            if (!args.Contains("--check") && await Updates.ServiceIsBehind())
            {
                Console.WriteLine("The service still runs an older version. Restarting it…");
                await Service.Restart(info.Current);
                Console.WriteLine($"The service runs msc {info.Current} now.{Updates.ContainerNote()}");
            }
            return 0;
        }
        if (args.Contains("--check"))
        {
            Console.WriteLine($"msc {info.Latest} is available (this is {info.Current}). Update with: msc update");
            return 10;
        }
        await Updates.Apply(server, info.Latest, Console.WriteLine);
        Console.WriteLine($"Updated to msc {info.Latest}.{Updates.ContainerNote()}");
        return 0;
    }

    private static async Task Uninstall(string[] args)
    {
        var all = Instances.List();
        if (all.Count > 1 && !Confirm(args, $"This removes every instance on this computer: {string.Join(", ", all.Select(i => $"{i.Name} ({i.Mode}, {i.Config.Server})"))}. To remove one, use msc remove <name>."))
            throw new UserError("Cancelled.");
        await Service.Uninstall();
        foreach (var instance in all) await Instances.Remove(instance);
        File.Delete(Paths.LegacyConfigFile);
        File.Delete(Path.Combine(Paths.Home, "state.json"));
        Console.WriteLine($"Removed the service, {(all.Count > 1 ? "the containers and the pairings" : "the container and the pairing")}. Your files in ~/AgentSpace are kept.");
        Console.WriteLine($"The program itself is {Paths.InstalledBinary}; delete it if you like.");
    }

    private static void ListInstances()
    {
        var all = Instances.List();
        if (all.Count == 0)
        {
            Console.WriteLine("No instances yet. Pair one with: msc pair --server <url>");
            return;
        }
        foreach (var instance in all)
        {
            var saved = Paths.Instance;
            Paths.Instance = instance.Name;
            var state = ConnectorState.Load();
            var online = instance.Config.IsRemoved ? "removed from its space" : DescribeConnection(instance.Config);
            Console.WriteLine($"{instance.Name,-14} {instance.Mode,-10} {instance.Config.Name} on {instance.Config.Server}");
            Console.WriteLine($"{"",-14} connected: {online}");
            if (state is { IsFresh: true, Sizes: { } sizes }) Console.WriteLine($"{"",-14} size: {sizes}");
            Paths.Instance = saved;
        }
    }

    private static async Task RemoveInstance(string[] args)
    {
        var name = Positional(args) ?? throw new UserError("Usage: msc remove <name> (msc instances lists them)");
        var instance = Instances.List().FirstOrDefault(i => i.Name == name) ?? throw new UserError($"There's no instance \"{name}\".{Instances.Known()}");
        if (!Confirm(args, $"This removes {name} ({instance.Mode}): \"{instance.Config.Name}\" on {instance.Config.Server} stops connecting, and its container and pairing go. {Instances.KeptNote(instance)}"))
            throw new UserError("Cancelled.");
        await Instances.Remove(instance);
        Console.WriteLine($"Removed {name}.{(Instances.List().Count == 0 ? " There are no instances left; the service has nothing to run (msc uninstall removes it)." : "")}");
    }

    private static void RenameInstance(string[] args)
    {
        if (args.Length < 2) throw new UserError("Usage: msc rename <name> <new name>");
        var (from, to) = (args[0], args[1]);
        if (!Instances.List().Any(i => i.Name == from)) throw new UserError($"There's no instance \"{from}\".{Instances.Known()}");
        if (!Instances.ValidName(to)) throw new UserError("An instance's name: lowercase letters, digits and dashes, up to 32.");
        if (Directory.Exists(Paths.InstanceDir(to))) throw new UserError($"There's an instance \"{to}\" already.");
        try
        {
            Directory.Move(Paths.InstanceDir(from), Paths.InstanceDir(to));
        }
        catch (IOException error)
        {
            throw new UserError($"Couldn't rename {from}: {error.Message} (on Windows, stop the service first: it holds the instance's files).");
        }
        Console.WriteLine($"Renamed {from} to {to} on this computer (its name in the space stays as it is). The service picks it up within seconds.");
    }
}
