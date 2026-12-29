using System.Text.Json.Nodes;

namespace AgentSpace.Msc.Tests;

/// <summary>The host backend (host mode): commands directly on the computer, only while shell is on; msc jobrun writes the job files.</summary>
[Collection("agent-space home")]
public class HostBackendTests
{
    private static readonly ConnectorConfig Config = new() { MachineId = "m-host", Name = "Host Test", Secret = "s", Server = "http://localhost" };

    private static string NewJob(string command)
    {
        var dir = Path.Combine(Path.GetTempPath(), "msc-hostjob-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "meta.json"), new JsonObject { ["id"] = "j1", ["command"] = command, ["status"] = "starting", ["base"] = 0 }.ToJsonString());
        return dir;
    }

    private static bool Windows => OperatingSystem.IsWindows();

    private static JsonObject Meta(string dir) => (JsonObject)JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "meta.json")))!;

    [Fact]
    public async Task RunsNoCommandsUntilTheShellIsTurnedOnHere()
    {
        Grants.Set(Grants.Shell, null);
        var host = new MachineSettings { Mode = Modes.Host };
        // Host mode with shell off is a working state (computer or browser only), not an error.
        Assert.False(await HostBackend.Instance.Ensure(Config, host));
        Assert.False(await HostBackend.Instance.IsRunning(Config));
        var off = await HostBackend.Instance.StartJob(Config, "j", Path.GetTempPath(), "true");
        Assert.False(off.Ok);
        Assert.Contains("msc set shell on", HostBackend.OffMessage);

        Grants.Set(Grants.Shell, new Grant("another-machine", Jobs.Now, null));
        Assert.False(await HostBackend.Instance.IsRunning(Config));

        Grants.Set(Grants.Shell, new Grant(Config.MachineId, Jobs.Now, null));
        try
        {
            Assert.True(await HostBackend.Instance.IsRunning(Config));
            Assert.False(await HostBackend.Instance.Ensure(Config, host));
            Assert.Same(HostBackend.Instance, Backends.For(host));
            Assert.Contains("host", Backends.Supported);
        }
        finally
        {
            Grants.Set(Grants.Shell, null);
        }
    }

    [Fact]
    public async Task JobRunWritesOutputPidAndExitCode()
    {
        var dir = NewJob("x");
        var cwd = Path.GetTempPath();
        await HostJob.Run([dir, cwd, Windows
            ? "Write-Output out; [Console]::Error.WriteLine('err'); (Get-Location).Path; exit 3"
            : "echo out; echo err >&2; pwd; exit 3"]);
        var meta = Meta(dir);
        Assert.Equal("exited", (string?)meta["status"]);
        Assert.Equal(3, (int?)meta["exitCode"]);
        Assert.True((long?)meta["pid"] > 0);
        var output = File.ReadAllText(Path.Combine(dir, "out"));
        Assert.Contains("out", output);
        Assert.Contains("err", output);
        Assert.Contains(Path.GetFileName(cwd.TrimEnd('/', '\\')), output);
    }

    [Fact]
    public async Task MissingDirectoryExits127()
    {
        var dir = NewJob("x");
        var missing = Path.Combine(Path.GetTempPath(), "no-such-dir-" + Guid.NewGuid().ToString("N"));
        await HostJob.Run([dir, missing, "echo hi"]);
        Assert.Equal(127, (int?)Meta(dir)["exitCode"]);
        Assert.Contains($"cannot start in {missing}", File.ReadAllText(Path.Combine(dir, "out")));
    }

    [Fact]
    public async Task KillSignalsTheWholeProcessGroup()
    {
        var dir = NewJob("x");
        // The child sleep is in the command's process group (its process tree on Windows) too; killing must end both.
        var run = HostJob.Run([dir, Path.GetTempPath(), Windows
            ? "$child = Start-Process pwsh -ArgumentList '-NoProfile','-Command','Start-Sleep 30' -NoNewWindow -PassThru; Start-Sleep 30; $child.WaitForExit()"
            : "sleep 30 & sleep 30; wait"]);
        long pid = 0;
        for (var i = 0; i < 100 && pid == 0; i++) { await Task.Delay(50); pid = (long?)Meta(dir)["pid"] ?? 0; }
        Assert.True(pid > 0);
        File.WriteAllText(Path.Combine(dir, "kill"), "");
        await HostBackend.Instance.Signal(Config, pid, "TERM");
        var finished = await Task.WhenAny(run, Task.Delay(10_000));
        Assert.Same(run, finished);
        Assert.Equal("killed", (string?)Meta(dir)["status"]);
    }

    [Fact]
    public async Task SavesTheStatusWhileSomeoneReadsTheFile()
    {
        // On Windows a reader that doesn't share the file (an antivirus, msc before 0.27.2) blocks replacing it.
        var dir = NewJob("x");
        var reader = new FileStream(Path.Combine(dir, "meta.json"), FileMode.Open, FileAccess.Read, FileShare.Read);
        var run = Task.Run(() => HostJob.Run([dir, Path.GetTempPath(), "exit 4"]));
        await Task.Delay(1000);
        if (Windows) Assert.Equal("starting", (string?)JobFile.Read(Path.Combine(dir, "meta.json"))["status"]);
        reader.Dispose();
        await run;
        Assert.Equal("exited", (string?)Meta(dir)["status"]);
        Assert.Equal(4, (int?)Meta(dir)["exitCode"]);
    }

    [Fact]
    public async Task OnWindowsAJobEndsWithPwshEvenIfAChildKeepsItsOutputOpen()
    {
        if (!Windows) return; // elsewhere the job is the whole process group, which exec_kill ends
        var dir = NewJob("x");
        var run = HostJob.Run([dir, Path.GetTempPath(),
            "$i = [Diagnostics.ProcessStartInfo]::new('ping', '-n 60 127.0.0.1'); $i.UseShellExecute = $false; [void][Diagnostics.Process]::Start($i); Write-Output done; exit 7"]);
        Assert.Same(run, await Task.WhenAny(run, Task.Delay(30_000)));
        Assert.Equal("exited", (string?)Meta(dir)["status"]);
        Assert.Equal(7, (int?)Meta(dir)["exitCode"]);
        Assert.Contains("done", File.ReadAllText(Path.Combine(dir, "out")));
    }

    [Fact]
    public async Task TellsAJobsProcessesFromOthersWithTheSamePid()
    {
        var self = System.Diagnostics.Process.GetCurrentProcess();
        var started = new DateTimeOffset(self.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();
        JsonObject Job(string id, long pid, long at) => new() { ["id"] = id, ["runner"] = pid, ["startedAt"] = at };
        var live = await HostBackend.Instance.LiveJobs(Config, [Job("same", self.Id, started), Job("reused", self.Id, started - 3_600_000), Job("none", int.MaxValue, started), new() { ["id"] = "never", ["startedAt"] = started }]);
        Assert.Equal(["same"], live!);
        await HostBackend.Instance.Signal(Config, self.Id, "KILL", started - 3_600_000); // must not end this test run
    }

    [Fact]
    public async Task KeepsOnlyTheTailPastTheCap()
    {
        Environment.SetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP", "1000");
        try
        {
            var dir = NewJob("x");
            await HostJob.Run([dir, Path.GetTempPath(), Windows
                ? "1..400 | ForEach-Object { \"line$_\" }"
                : "for i in $(seq 1 400); do echo line$i; done"]);
            var meta = Meta(dir);
            var output = File.ReadAllText(Path.Combine(dir, "out"));
            Assert.True((long?)meta["base"] > 0);
            Assert.True(output.Length <= 1000);
            Assert.EndsWith("line400", output.TrimEnd());
        }
        finally
        {
            Environment.SetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP", null);
        }
    }

    [Fact]
    public async Task ExitCodeFollowsTheLastStatement()
    {
        // bash and the pwsh script trailer agree: a failing program's own code, 1 for a failed cmdlet, 0 after a success.
        foreach (var (command, expected) in Windows
            ? new[] { ("cmd /c exit 5", 5), ("Get-Item C:\\no\\such\\file", 1), ("cmd /c exit 5; Write-Output fine", 0), ("Write-Output 'héllo ✓'", 0) }
            : [("(exit 5)", 5), ("false", 1), ("(exit 5); echo fine", 0), ("echo 'héllo ✓'", 0)])
        {
            var dir = NewJob("x");
            await HostJob.Run([dir, Path.GetTempPath(), command]);
            Assert.True(expected == (int?)Meta(dir)["exitCode"], $"{command}: exit {Meta(dir)["exitCode"]}, expected {expected}");
            if (command.Contains("héllo")) Assert.Contains("héllo ✓", File.ReadAllText(Path.Combine(dir, "out")));
        }
    }

    [Fact]
    public void PowerShellScriptRunsTheCommandThenExitsLikeBash()
    {
        var script = HostJob.PowerShellScript("Write-Output \"a $b {c}\"");
        Assert.Contains("\nWrite-Output \"a $b {c}\"\n", script);
        Assert.Contains("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8", script);
        Assert.EndsWith("if ($?) { exit 0 } elseif ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 }\n", script);
    }
}
