using System.Diagnostics;
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public static class Cli
{
    public static string Help => $"""
        Agent Space connector {Versions.Connector}

        Usage:
          agent-space-connector                 Open the terminal UI (status, pairing, shares, doctor, log).
          agent-space-connector pair --server <url> [--no-service]
              Pair from this computer: shows a code to enter on the space's page
              (Add a computer → "The connector shows a code").
          agent-space-connector pair <CODE> --server <url> [--no-service]
              Pair with the code from the space's page.
              Both build the work container and install a service that keeps it connected.
          agent-space-connector install      Install (or reinstall) the service for the saved pairing.
          agent-space-connector restart      Restart the service.
          agent-space-connector run          Connect and serve in the foreground.
          agent-space-connector supervise    Run, restarting it when it fails (what the Windows login item runs).
          agent-space-connector status       Show this computer's pairing and connection.
          agent-space-connector doctor [--json]
              Check Docker, the work container, the service, the connection and the server.
          agent-space-connector share <folder> [--name <name>] [--write]
              Let the work container see an existing folder at /shares/<name> (read-only unless --write).
              The running connector picks it up within seconds (after running jobs end).
          agent-space-connector unshare <name>   Stop sharing a folder.
          agent-space-connector shares           List the shared folders.
          agent-space-connector uninstall    Stop the service, remove the container and the pairing.
                                             The shared folder ~/AgentSpace/<name> is kept.
          agent-space-connector version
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

    public static async Task<int> Run(string[] argv)
    {
        var command = argv.Length > 0 ? argv[0] : "help";
        var args = argv.Skip(1).ToArray();
        try
        {
            switch (command)
            {
                case "pair": await Pair(args); return 0;
                case "install": await Install(); return 0;
                case "restart": ConfigStore.RequirePaired(); await Service.Restart(); Console.WriteLine("Restarted the service."); return 0;
                case "run": return await RunConnector();
                case "supervise": return await Supervise();
                case "status": await Status(); return 0;
                case "doctor": return await Doctor(args.Contains("--json"));
                case "share": Share(args); return 0;
                case "unshare": Unshare(args); return 0;
                case "shares": ListShares(); return 0;
                case "uninstall": await Uninstall(); return 0;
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

    private static async Task Pair(string[] args)
    {
        var code = Positional(args, "--server");
        var server = Pairing.NormalizeServer(Option(args, "--server") ?? ConfigStore.Load()?.Server ?? "");
        if (await Docker.ServerVersion() is null)
            throw new UserError("Docker is not available. Install Docker (Docker Desktop on macOS and Windows), start it and try again.");

        Paired paired;
        if (code is not null)
        {
            paired = await Pairing.RedeemCode(server, code);
        }
        else
        {
            var request = await Pairing.RequestCode(server);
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
        Console.WriteLine($"Paired as \"{config.Name}\"{(paired.SpaceName is { } space ? $" in the space \"{space}\"" : "")}. Shared folder: {Paths.WorkspaceDir(config.Name)}");
        Console.WriteLine("Building the work container (a few minutes the first time)…");
        await Docker.EnsureImage();
        if (args.Contains("--no-service"))
        {
            Console.WriteLine("Done. Start it with: agent-space-connector run");
            return;
        }
        Console.WriteLine($"Installed {await Service.Install()}. It connects now and at every login.");
        Console.WriteLine($"Log: {Paths.LogFile}");
    }

    private static async Task Install()
    {
        ConfigStore.RequirePaired();
        Console.WriteLine($"Installed {await Service.Install()}. It connects now and at every login.");
        Console.WriteLine($"Log: {Paths.LogFile}");
    }

    private static async Task<int> RunConnector()
    {
        var config = ConfigStore.RequirePaired();
        if (config.IsRemoved)
        {
            Console.WriteLine("This machine was removed from its space; pair it again to reconnect.");
            return 0;
        }
        Log.ToFile();
        ConfigStore.EnsureDirs(config);
        Log.Write($"connector {Versions.Connector} starting for \"{config.Name}\"");
        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => cts.Cancel();
        await new Connection(config).Run(cts.Token);
        return 0;
    }

    /// <summary>Keeps `run` going: restarts it 10 s after a failure; stops when it exits cleanly (machine removed).</summary>
    private static async Task<int> Supervise()
    {
        Directory.CreateDirectory(Paths.Home);
        await File.WriteAllTextAsync(Paths.PidFile, Environment.ProcessId.ToString());
        var self = Environment.ProcessPath!;
        while (true)
        {
            using var child = Process.Start(new ProcessStartInfo(self, "run") { UseShellExecute = false, CreateNoWindow = true });
            if (child is null) break;
            await child.WaitForExitAsync();
            if (child.ExitCode == 0) break;
            await Task.Delay(TimeSpan.FromSeconds(10));
        }
        File.Delete(Paths.PidFile);
        return 0;
    }

    private static async Task Status()
    {
        var config = ConfigStore.Load();
        Console.WriteLine($"Connector: {Versions.Connector}");
        if (config is not { IsPaired: true })
        {
            Console.WriteLine("Not paired. Run: agent-space-connector pair --server <url>");
            return;
        }
        var settings = config.Settings ?? new MachineSettings();
        Console.WriteLine($"Machine:   {config.Name} ({config.MachineId}){(config.IsRemoved ? " — removed from its space" : "")}");
        Console.WriteLine($"Server:    {config.Server}");
        Console.WriteLine($"Folder:    {Paths.WorkspaceDir(config.Name)}");
        Console.WriteLine($"Settings:  {settings}");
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
        var folder = Positional(args, "--name") ?? throw new UserError("Usage: agent-space-connector share <folder> [--name <name>] [--write]");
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
        var name = args.FirstOrDefault() ?? throw new UserError("Usage: agent-space-connector unshare <name>");
        config.Shares = Shares.Remove(config.Shares, name);
        ConfigStore.Save(config);
        Console.WriteLine($"Stopped sharing {name}. The container restarts once no job is running.");
    }

    private static void ListShares()
    {
        var shares = ConfigStore.RequirePaired().Shares;
        if (shares.Count == 0)
        {
            Console.WriteLine("No shared folders. Add one with: agent-space-connector share <folder>");
            return;
        }
        foreach (var s in shares) Console.WriteLine($"/shares/{s.Name}  {(s.Write ? "read-write" : "read-only ")}  {s.Path}");
    }

    private static async Task Uninstall()
    {
        await Service.Uninstall();
        var config = ConfigStore.Load();
        if (config is { MachineId.Length: > 0 })
        {
            try { await Backends.For(config.Settings ?? new MachineSettings()).Remove(config.MachineId); } catch { /* unknown backend */ }
        }
        File.Delete(Paths.ConfigFile);
        File.Delete(Paths.StateFile);
        Console.WriteLine("Removed the service, the container and the pairing. Your files in ~/AgentSpace are kept.");
        Console.WriteLine($"The program itself is {Paths.InstalledBinary}; delete it if you like.");
    }
}
