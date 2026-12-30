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

    /// <summary>How long a restarted service gets to say that it runs.</summary>
    internal static TimeSpan StartTimeout { get; set; } = TimeSpan.FromSeconds(30);

    /// <summary>
    /// Restarts the installed service (picks up a new binary or config) and returns once the new one runs: with
    /// `version`, once that version does. Throws when the old one can't be stopped or the new one doesn't come up.
    /// </summary>
    public static async Task Restart(string? version = null)
    {
        var state = await Status();
        if (!state.Installed) throw new UserError("The service is not installed. Run: msc install");
        if (OperatingSystem.IsWindows()) StopWindows();
        File.Delete(Paths.ServiceFile); // the new one writes it again
        if (OperatingSystem.IsMacOS()) await Must("launchctl", "kickstart", "-k", $"{LaunchdDomain}/{Label}");
        else if (OperatingSystem.IsLinux()) await Must("systemctl", "--user", "restart", Unit);
        else if (OperatingSystem.IsWindows())
        {
            Proc.RefreshPath(); // the new supervisor starts with programs installed since logon on its PATH
            Proc.Detached("wscript.exe", StartupScript);
        }
        if (Instances.List().Count == 0) return; // nothing for it to run
        if (await WaitForStart(version, StartTimeout)) return;
        // An installed msc from before 0.27.3 doesn't write the file: without a version to check, running is enough.
        if (version is null && (await Status()).Running) return;
        throw new UserError($"The service was restarted but {(version is null ? "it" : $"msc {version}")} isn't running after {StartTimeout.TotalSeconds:0} s. See {Paths.LogFile}, or run: msc doctor");
    }

    /// <summary>The service says which process and version it is (`msc run` for every instance, once it holds its lock).</summary>
    internal static void SaveRunning() => File.WriteAllText(Paths.ServiceFile, $"{Environment.ProcessId} {Versions.Connector}");

    /// <summary>The version of the service that runs now; null when none does, or when it is from before msc 0.27.3.</summary>
    public static string? RunningVersion()
    {
        try
        {
            var parts = File.ReadAllText(Paths.ServiceFile).Trim().Split(' ');
            using var process = Process.GetProcessById(int.Parse(parts[0]));
            return parts[1];
        }
        catch
        {
            return null; // not written, half written, or that process is gone
        }
    }

    internal static async Task<bool> WaitForStart(string? version, TimeSpan timeout)
    {
        var until = DateTime.UtcNow + timeout;
        while (true)
        {
            if (RunningVersion() is { } running && (version is null || running == version)) return true;
            if (DateTime.UtcNow >= until) return false;
            await Task.Delay(200);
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
        if (OperatingSystem.IsWindows() && LockHolders.Of(SuperviseLock).Count > 0) return true;
        return PidFromFile() is not null;
    }

    private static string SuperviseLock => Path.Combine(Paths.Home, "supervise.lock");
    private static string RunLock => Path.Combine(Paths.Home, "run.lock");

    /// <summary>
    /// The supervisor recorded in the pid file, only if that process is still msc: Windows reuses process ids,
    /// so a stale pid file can name an unrelated program, which must never be stopped.
    /// </summary>
    private static int? PidFromFile()
    {
        try
        {
            var pid = int.Parse(File.ReadAllText(Paths.PidFile).Trim());
            using var process = Process.GetProcessById(pid);
            if (!process.HasExited && IsMsc(process)) return pid;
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
            return IsMscName(process.ProcessName);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// The service always runs the installed binary, msc(.exe). An update renames the running one (Updates.OldName), and
    /// Windows then calls the process msc.exe.old: only a name that ends in .exe loses its extension.
    /// </summary>
    internal static bool IsMscName(string name) =>
        name.Equals("msc", StringComparison.OrdinalIgnoreCase) || name.StartsWith("msc.exe.old", StringComparison.OrdinalIgnoreCase);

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

    /// <summary>
    /// Stops the running supervisor and its connector, and returns once both are gone. Throws when something still
    /// holds the service's locks after that: a new service would see them and quietly not start.
    /// </summary>
    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    internal static void StopWindows()
    {
        string? problem = null;
        var supervisors = LockHolders.Of(SuperviseLock);
        if (supervisors.Count == 0 && PidFromFile() is { } recorded) supervisors.Add(recorded);
        // Its `msc run`; without a supervisor, that is one someone started in a terminal.
        var runners = supervisors.Count > 0 ? LockHolders.Of(RunLock) : [];
        foreach (var pid in supervisors) problem = Stop(pid, runners) ?? problem;

        var until = DateTime.UtcNow + TimeSpan.FromSeconds(supervisors.Count > 0 && problem is null ? 10 : 1);
        while (Held("supervise.lock") || Held("run.lock"))
        {
            if (DateTime.UtcNow < until)
            {
                Thread.Sleep(100);
                continue;
            }
            var left = LockHolders.Of(SuperviseLock).Concat(LockHolders.Of(RunLock)).Distinct().ToList();
            var who = left.Count > 0 ? $"process {string.Join(", ", left)}" : "a process Windows doesn't name";
            throw new UserError($"msc is still running ({who}) and couldn't be stopped{(problem is null ? "" : $": {problem}")}. "
                + (left.Count > 0 ? $"Close it, or end it from an administrator PowerShell: Stop-Process -Force -Id {string.Join(",", left)}. Then run: msc restart" : "Restart the computer, or end msc in Task Manager and run: msc restart"));
        }
        File.Delete(Paths.PidFile);
    }

    private static bool Held(string name)
    {
        using var free = TryLock(name);
        return free is null;
    }

    /// <summary>Ends the supervisor and everything it started. Returns why it couldn't, or null.</summary>
    private static string? Stop(int pid, List<int> runners)
    {
        try
        {
            using var process = Process.GetProcessById(pid);
            if (!IsMsc(process)) return $"process {pid} is {process.ProcessName}, not msc";
            try
            {
                process.Kill(entireProcessTree: true);
            }
            catch (InvalidOperationException)
            {
                // This command was started by the service itself (a host mode job): end the service, not the job.
                foreach (var runner in runners.Where(r => r != Environment.ProcessId).Prepend(pid))
                {
                    using var one = Process.GetProcessById(runner);
                    if (IsMsc(one)) one.Kill();
                }
            }
            process.WaitForExit(5000);
            return null;
        }
        catch (ArgumentException)
        {
            return null; // ended meanwhile
        }
        catch (Exception error)
        {
            return error.Message; // access denied, usually: it was started as administrator
        }
    }
}
