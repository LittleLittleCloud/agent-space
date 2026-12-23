// Installs the connector as a per-user service that starts at login and restarts on failure.
using System.Diagnostics;
using System.Security;

namespace AgentSpace.Msc;

public sealed record ServiceState(bool Installed, bool Running, string Kind, string Detail);

public static class Service
{
    private const string Label = "com.agentspace.connector";
    private const string Unit = "agent-space-connector.service";
    private const string LegacyTask = "AgentSpaceConnector";

    private static string Plist => Path.Combine(Paths.UserHome, "Library", "LaunchAgents", $"{Label}.plist");
    private static string UnitFile => Path.Combine(Paths.UserHome, ".config", "systemd", "user", Unit);

    /// <summary>Windows: a script in the user's Startup folder (no admin rights needed, unlike an ONLOGON task).</summary>
    private static string StartupScript => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "AgentSpaceConnector.vbs");

    private static string LaunchdDomain => $"gui/{Native.Uid}";

    /// <summary>Copies the running binary to ~/.agent-space/bin, which the service runs, so the download can be deleted.</summary>
    public static string InstallBinary()
    {
        var current = Environment.ProcessPath ?? throw new UserError("Can't tell where this program is.");
        var target = Paths.InstalledBinary;
        Directory.CreateDirectory(Paths.BinDir);
        if (!string.Equals(Path.GetFullPath(current), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
        {
            if (OperatingSystem.IsWindows()) StopWindows(); // the old binary is locked while it runs
            var tmp = target + ".new";
            File.Copy(current, tmp, overwrite: true);
            Native.Chmod(tmp, 0b111_101_101);
            File.Move(tmp, target, overwrite: true);
        }
        // The npx connector's copy is no longer used.
        try { Directory.Delete(Paths.LegacyInstallDir, recursive: true); } catch { /* not there */ }
        return target;
    }

    private static string Xml(string value) => SecurityElement.Escape(value);

    private static string PathVariable(string fallback)
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? fallback;
        // Docker Desktop and Homebrew put docker here; launchd's default PATH has neither.
        foreach (var extra in OperatingSystem.IsMacOS() ? new[] { "/usr/local/bin", "/opt/homebrew/bin" } : [])
        {
            if (!path.Split(':').Contains(extra)) path += ":" + extra;
        }
        return path;
    }

    /// <summary>Installs (or reinstalls) the service and starts it. Returns a description of what was installed.</summary>
    public static async Task<string> Install()
    {
        var binary = InstallBinary();
        if (OperatingSystem.IsMacOS())
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Plist)!);
            await File.WriteAllTextAsync(Plist, $"""
                <?xml version="1.0" encoding="UTF-8"?>
                <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
                <plist version="1.0"><dict>
                  <key>Label</key><string>{Label}</string>
                  <key>ProgramArguments</key><array><string>{Xml(binary)}</string><string>run</string></array>
                  <key>EnvironmentVariables</key><dict><key>PATH</key><string>{Xml(PathVariable("/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"))}</string></dict>
                  <key>RunAtLoad</key><true/>
                  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
                  <key>StandardOutPath</key><string>{Xml(Paths.LogFile)}.stdout</string>
                  <key>StandardErrorPath</key><string>{Xml(Paths.LogFile)}.stdout</string>
                </dict></plist>

                """);
            await Proc.Run("launchctl", ["bootout", $"{LaunchdDomain}/{Label}"]);
            var boot = await Proc.Run("launchctl", ["bootstrap", LaunchdDomain, Plist]);
            if (!boot.Ok) throw new UserError($"launchctl bootstrap failed: {boot.Stderr}");
            return $"launchd agent {Label}";
        }
        if (OperatingSystem.IsLinux())
        {
            Directory.CreateDirectory(Path.GetDirectoryName(UnitFile)!);
            await File.WriteAllTextAsync(UnitFile, $"""
                [Unit]
                Description=Agent Space connector
                After=network-online.target

                [Service]
                ExecStart="{binary}" run
                Environment=PATH={PathVariable("/usr/local/bin:/usr/bin:/bin")}
                Restart=on-failure
                RestartSec=10

                [Install]
                WantedBy=default.target

                """);
            await Must("systemctl", "--user", "daemon-reload");
            await Must("systemctl", "--user", "enable", "--now", Unit);
            await Proc.Run("systemctl", ["--user", "restart", Unit]); // picks up a new binary
            return $"systemd user unit {Unit} (to keep it running while you are logged out: loginctl enable-linger {Environment.UserName})";
        }
        if (OperatingSystem.IsWindows())
        {
            // Runs `supervise` hidden at every login; supervise restarts `run` when it fails.
            var vbs = binary.Replace("\"", "\"\"");
            await File.WriteAllTextAsync(StartupScript, $"Set shell = CreateObject(\"WScript.Shell\")\r\nshell.Run \"\"\"{vbs}\"\" supervise\", 0, False\r\n");
            StopWindows();
            Proc.Detached("wscript.exe", StartupScript);
            return "a login item in your Startup folder (runs hidden, restarts on failure)";
        }
        throw new UserError($"No service support for {HostFacts.Platform}; run \"msc run\" yourself.");
    }

    private static async Task Must(string file, params string[] args)
    {
        var result = await Proc.Run(file, args);
        if (!result.Ok) throw new UserError($"{file} {string.Join(' ', args)} failed: {result.Stderr}");
    }

    public static async Task Uninstall()
    {
        if (OperatingSystem.IsMacOS())
        {
            await Proc.Run("launchctl", ["bootout", $"{LaunchdDomain}/{Label}"]);
            File.Delete(Plist);
        }
        else if (OperatingSystem.IsLinux())
        {
            await Proc.Run("systemctl", ["--user", "disable", "--now", Unit]);
            File.Delete(UnitFile);
        }
        else if (OperatingSystem.IsWindows())
        {
            StopWindows();
            File.Delete(StartupScript);
            await Proc.Run("schtasks", ["/Delete", "/F", "/TN", LegacyTask]); // older connectors installed a scheduled task
        }
    }

    /// <summary>Whether the installed service runs ~/.agent-space/bin/msc (not an npx connector or another copy).</summary>
    public static bool RunsInstalledBinary()
    {
        var file = OperatingSystem.IsMacOS() ? Plist : OperatingSystem.IsLinux() ? UnitFile : OperatingSystem.IsWindows() ? StartupScript : null;
        try
        {
            return file is not null && File.ReadAllText(file).Contains(Paths.InstalledBinary, StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>Restarts the installed service (picks up a new binary or config).</summary>
    public static async Task Restart()
    {
        var state = await Status();
        if (!state.Installed) throw new UserError("The service is not installed. Run: msc install");
        if (OperatingSystem.IsMacOS()) await Must("launchctl", "kickstart", "-k", $"{LaunchdDomain}/{Label}");
        else if (OperatingSystem.IsLinux()) await Must("systemctl", "--user", "restart", Unit);
        else if (OperatingSystem.IsWindows())
        {
            StopWindows();
            Proc.RefreshPath(); // the new supervisor starts with programs installed since logon on its PATH
            Proc.Detached("wscript.exe", StartupScript);
        }
    }

    public static async Task<ServiceState> Status()
    {
        if (OperatingSystem.IsMacOS())
        {
            if (!File.Exists(Plist)) return new(false, false, "launchd", "not installed");
            var print = await Proc.Run("launchctl", ["print", $"{LaunchdDomain}/{Label}"], TimeSpan.FromSeconds(10));
            var running = print.Ok && print.Stdout.Contains("state = running");
            var program = File.ReadAllText(Plist).Contains("cli.js") ? " (still the npx connector: run install)" : "";
            return new(true, running, "launchd", (print.Ok ? (running ? "running" : "loaded, not running") : "not loaded") + program);
        }
        if (OperatingSystem.IsLinux())
        {
            if (!File.Exists(UnitFile)) return new(false, false, "systemd", "not installed");
            var active = await Proc.Run("systemctl", ["--user", "is-active", Unit], TimeSpan.FromSeconds(10));
            var program = File.ReadAllText(UnitFile).Contains("cli.js") ? " (still the npx connector: run install)" : "";
            return new(true, active.Stdout == "active", "systemd", active.Stdout + program);
        }
        if (OperatingSystem.IsWindows())
        {
            if (!File.Exists(StartupScript)) return new(false, false, "startup item", "not installed");
            var alive = PidAlive();
            return new(true, alive, "startup item", alive ? "running" : "not running");
        }
        return new(false, false, "none", $"no service support on {HostFacts.Platform}");
    }

    private static bool PidAlive()
    {
        using var process = Supervisor();
        return process is not null;
    }

    /// <summary>
    /// The supervisor recorded in the pid file, only if that process is still msc: Windows reuses process ids,
    /// so a stale pid file can name an unrelated program, which must never be stopped.
    /// </summary>
    private static Process? Supervisor()
    {
        try
        {
            var pid = int.Parse(File.ReadAllText(Paths.PidFile).Trim());
            var process = Process.GetProcessById(pid);
            if (!process.HasExited && IsMsc(process)) return process;
            process.Dispose();
        }
        catch
        {
            // No pid file, or not running.
        }
        return null;
    }

    internal static bool IsMsc(Process process)
    {
        try
        {
            // The service always runs the installed binary, msc(.exe).
            return string.Equals(process.ProcessName, "msc", StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Holds an exclusive lock file in ~/.agent-space for as long as this process runs (released by the OS when it
    /// ends, however it ends), or returns null when another process holds it: one supervisor and one connector per
    /// pairing, across terminal, SSH and desktop sessions alike.
    /// </summary>
    public static FileStream? TryLock(string name) => TryLockIn(Paths.Home, name);

    public static FileStream? TryLockIn(string dir, string name)
    {
        Directory.CreateDirectory(dir);
        try
        {
            return new FileStream(Path.Combine(dir, name), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        }
        catch (IOException)
        {
            return null;
        }
    }

    /// <summary>Stops a running supervisor (and its connector) recorded in the pid file.</summary>
    private static void StopWindows()
    {
        try
        {
            using var process = Supervisor();
            if (process is not null)
            {
                process.Kill(entireProcessTree: true);
                process.WaitForExit(5000);
            }
        }
        catch
        {
            // Not running.
        }
        File.Delete(Paths.PidFile);
    }
}
