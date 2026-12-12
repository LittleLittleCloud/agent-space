using System.Text.Json.Nodes;

namespace AgentSpace.Connector.Tests;

/// <summary>The host backend: commands directly on the computer, only while msc allow shell is on; msc jobrun writes the job files.</summary>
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

    private static JsonObject Meta(string dir) => (JsonObject)JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "meta.json")))!;

    [Fact]
    public async Task OffUntilTheShellIsAllowedHere()
    {
        if (OperatingSystem.IsWindows()) return;
        Grants.Set(Grants.Shell, null);
        var off = await Assert.ThrowsAsync<UserError>(() => HostBackend.Instance.Ensure(Config, new MachineSettings { Backend = "host" }));
        Assert.Contains("msc allow shell", off.Message);
        Assert.False(await HostBackend.Instance.IsRunning(Config));
        Assert.False((await HostBackend.Instance.StartJob(Config, "j", "/", "true")).Ok);

        Grants.Set(Grants.Shell, new Grant("another-machine", Jobs.Now, null));
        Assert.False(await HostBackend.Instance.IsRunning(Config));

        Grants.Set(Grants.Shell, new Grant(Config.MachineId, Jobs.Now, null));
        try
        {
            Assert.True(await HostBackend.Instance.IsRunning(Config));
            Assert.False(await HostBackend.Instance.Ensure(Config, new MachineSettings { Backend = "host" }));
            Assert.Same(HostBackend.Instance, Backends.For("host"));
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
        if (OperatingSystem.IsWindows()) return;
        var dir = NewJob("x");
        var cwd = Path.GetTempPath();
        await HostJob.Run([dir, cwd, "echo out; echo err >&2; pwd; exit 3"]);
        var meta = Meta(dir);
        Assert.Equal("exited", (string?)meta["status"]);
        Assert.Equal(3, (int?)meta["exitCode"]);
        Assert.True((long?)meta["pid"] > 0);
        var output = File.ReadAllText(Path.Combine(dir, "out"));
        Assert.Contains("out\n", output);
        Assert.Contains("err\n", output);
        Assert.Contains(Path.GetFileName(cwd.TrimEnd('/')), output);
    }

    [Fact]
    public async Task MissingDirectoryExits127()
    {
        if (OperatingSystem.IsWindows()) return;
        var dir = NewJob("x");
        await HostJob.Run([dir, "/no/such/dir", "echo hi"]);
        Assert.Equal(127, (int?)Meta(dir)["exitCode"]);
        Assert.Contains("cannot start in /no/such/dir", File.ReadAllText(Path.Combine(dir, "out")));
    }

    [Fact]
    public async Task KillSignalsTheWholeProcessGroup()
    {
        if (OperatingSystem.IsWindows()) return;
        var dir = NewJob("x");
        // The child sleep is in the command's process group too; killing the group must end both.
        var run = HostJob.Run([dir, Path.GetTempPath(), "sleep 30 & sleep 30; wait"]);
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
    public async Task KeepsOnlyTheTailPastTheCap()
    {
        if (OperatingSystem.IsWindows()) return;
        Environment.SetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP", "1000");
        try
        {
            var dir = NewJob("x");
            await HostJob.Run([dir, Path.GetTempPath(), "for i in $(seq 1 400); do echo line$i; done"]);
            var meta = Meta(dir);
            var output = File.ReadAllText(Path.Combine(dir, "out"));
            Assert.True((long?)meta["base"] > 0);
            Assert.True(output.Length <= 1000);
            Assert.EndsWith("line400\n", output);
        }
        finally
        {
            Environment.SetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP", null);
        }
    }
}
