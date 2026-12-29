using System.Text.Json.Nodes;

namespace AgentSpace.Msc.Tests;

/// <summary>Job files as the container leaves them; no Docker needed.</summary>
[Collection("agent-space home")]
public class JobsTests
{
    private static void Job(string id, JsonObject meta, string output = "", params string[] flags)
    {
        var dir = Path.Combine(Paths.JobsDir, id);
        Directory.CreateDirectory(dir);
        var full = new JsonObject { ["id"] = id, ["command"] = "cmd", ["startedAt"] = Jobs.Now - 1000, ["base"] = 0, ["actor"] = new JsonObject { ["userId"] = "u1" } };
        foreach (var (key, value) in meta) full[key] = value?.DeepClone();
        File.WriteAllText(Path.Combine(dir, "meta.json"), full.ToJsonString());
        File.WriteAllText(Path.Combine(dir, "out"), output);
        foreach (var flag in flags) File.WriteAllText(Path.Combine(dir, flag), "");
    }

    [Fact]
    public void ReadsFromAnOffsetAndTheTailWithHowMuchWasSkipped()
    {
        Job("j-read", new() { ["status"] = "exited", ["exitCode"] = 0 }, "0123456789");
        Assert.Equal(new Jobs.Output("456", 7, 0, 10), Jobs.ReadOutput("j-read", offset: 4, maxBytes: 3));
        Assert.Equal(new Jobs.Output("6789", 10, 6, 10), Jobs.ReadOutput("j-read", tail: true, maxBytes: 4));
    }

    [Fact]
    public void OffsetsStayAbsoluteAfterTheRunnerDroppedTheHead()
    {
        Job("j-base", new() { ["status"] = "running", ["base"] = 100 }, "abcdef");
        Assert.Equal(new Jobs.Output("abcd", 104, 60, 106), Jobs.ReadOutput("j-base", offset: 40, maxBytes: 4));
        Assert.Equal(new Jobs.Output("ef", 106, 0, 106), Jobs.ReadOutput("j-base", offset: 104));
    }

    [Fact]
    public void NeverSplitsAMultibyteCharacter()
    {
        Job("j-utf8", new() { ["status"] = "exited" }, "中文字");
        var first = Jobs.ReadOutput("j-utf8", offset: 0, maxBytes: 4);
        Assert.Equal("中", first.Text);
        Assert.Equal("文字", Jobs.ReadOutput("j-utf8", offset: first.NextOffset).Text);
    }

    [Fact]
    public async Task ExecOutputReturnsAtOnceWhenFinishedAndOnTimeoutWhenQuiet()
    {
        Job("j-done", new() { ["status"] = "exited", ["exitCode"] = 2, ["finishedAt"] = Jobs.Now }, "bye");
        var done = await Jobs.OutputOf("j-done", 0, 5, 65_536);
        Assert.Equal("exited", (string?)done["status"]);
        Assert.Equal(2, (int?)done["exitCode"]);
        Assert.Equal("bye", (string?)done["output"]);

        Job("j-quiet", new() { ["status"] = "running" }, "x");
        var started = Jobs.Now;
        var quiet = await Jobs.OutputOf("j-quiet", 1, 1, 65_536);
        Assert.Equal("running", (string?)quiet["status"]);
        Assert.True(Jobs.Now - started >= 900);
        var error = await Assert.ThrowsAsync<JobError>(() => Jobs.OutputOf("../etc", 0, 0, 1024));
        Assert.Contains("No job", error.Message);
    }

    [Fact]
    public void MarksJobsFromBeforeARestartAsLostAndReportsBackgroundJobsOnce()
    {
        Job("j-old", new() { ["status"] = "running", ["startedAt"] = Jobs.Now - 60_000 }, "", "background");
        Jobs.MarkLost(Jobs.Now - 1000);
        Assert.DoesNotContain(Jobs.Running(), j => (string?)j["id"] == "j-old");
        var sent = new List<JsonObject>();
        Jobs.ReportFinished(j => { sent.Add(j); return true; });
        Jobs.ReportFinished(j => { sent.Add(j); return true; });
        var old = Assert.Single(sent, j => (string?)j["id"] == "j-old");
        Assert.Equal("lost", (string?)old["status"]);
    }

    [Fact]
    public void DeletesFinishedJobsAfterSevenDays()
    {
        Job("j-stale", new() { ["status"] = "exited", ["finishedAt"] = Jobs.Now - 8 * 86_400_000L });
        Job("j-fresh", new() { ["status"] = "exited", ["finishedAt"] = Jobs.Now });
        Jobs.SweepOld();
        Assert.False(Directory.Exists(Path.Combine(Paths.JobsDir, "j-stale")));
        Assert.True(Directory.Exists(Path.Combine(Paths.JobsDir, "j-fresh")));
    }

    [Fact]
    public async Task RunsJobsThroughTheBackend()
    {
        var backend = new FakeBackend();
        var config = new ConnectorConfig { MachineId = "m1234567", Name = "Test" };
        var result = await Jobs.Start(backend, config, "echo hi", "src", 0, new JsonObject { ["displayName"] = "Sam" });
        var call = Assert.Single(backend.Started);
        Assert.Equal(("/w/src", "echo hi"), (call.Cwd, call.Command));
        Assert.Equal("running", (string?)result["status"]);
        Assert.True(File.Exists(Path.Combine(Paths.JobsDir, (string)result["jobId"]!, "background")));
    }

    private static readonly ConnectorConfig Config = new() { MachineId = "m1234567", Name = "Test" };
    private static long Hours(int n) => Jobs.Now - n * 3_600_000L;

    [Fact]
    public async Task KillsAJobThatNeverStarted()
    {
        Job("j-never", new() { ["status"] = "starting", ["startedAt"] = Hours(6) });
        var killed = await Jobs.Kill(new FakeBackend(), Config, "j-never");
        Assert.Equal("killed", (string?)killed["status"]);
        Assert.DoesNotContain(Jobs.Running(), j => (string?)j["id"] == "j-never");

        Job("j-young", new() { ["status"] = "starting" });
        Assert.Equal("busy", (await Assert.ThrowsAsync<JobError>(() => Jobs.Kill(new FakeBackend(), Config, "j-young"))).Code);
        Directory.Delete(Path.Combine(Paths.JobsDir, "j-young"), recursive: true);
    }

    [Fact]
    public async Task KillFreesTheSlotWhenTheRunnerNeverWritesTheEnd()
    {
        Job("j-hung", new() { ["status"] = "running", ["pid"] = 12345, ["startedAt"] = Hours(1) });
        var killed = await Jobs.Kill(new FakeBackend { Live = ["j-hung", "j-another"] }, Config, "j-hung");
        Assert.Equal("killed", (string?)killed["status"]);
        Assert.Equal("killed", (string?)Jobs.ReadMeta("j-hung")["status"]);
    }

    [Fact]
    public async Task KillSaysSoWhenItCannotConfirmTheEnd()
    {
        Job("j-stays", new() { ["status"] = "starting", ["startedAt"] = Hours(1) });
        await Assert.ThrowsAsync<JobError>(() => Jobs.Kill(new FakeBackend { Live = ["j-stays"], EndRunnerWorks = false }, Config, "j-stays"));
        Assert.Equal("container", (await Assert.ThrowsAsync<JobError>(() => Jobs.Kill(new FakeBackend { Live = null }, Config, "j-stays"))).Code);
        Assert.False(Jobs.IsFinal(Jobs.ReadMeta("j-stays")));
        Directory.Delete(Path.Combine(Paths.JobsDir, "j-stays"), recursive: true);
    }

    [Fact]
    public async Task ReconcileMarksOnlyJobsWithoutARunnerAsLost()
    {
        Job("j-gone", new() { ["status"] = "starting", ["startedAt"] = Hours(1) });
        Job("j-live", new() { ["status"] = "running", ["startedAt"] = Hours(1) });
        Job("j-new", new() { ["status"] = "starting" });
        await Jobs.Reconcile(new FakeBackend { Live = null }, Config); // Docker doesn't answer: nothing changes
        Assert.Equal("starting", (string?)Jobs.ReadMeta("j-gone")["status"]);
        await Jobs.Reconcile(new FakeBackend { Live = ["j-live"] }, Config);
        Assert.Equal("lost", (string?)Jobs.ReadMeta("j-gone")["status"]);
        Assert.Equal("running", (string?)Jobs.ReadMeta("j-live")["status"]);
        Assert.Equal("starting", (string?)Jobs.ReadMeta("j-new")["status"]);
        foreach (var id in new[] { "j-live", "j-new" }) Directory.Delete(Path.Combine(Paths.JobsDir, id), recursive: true);
    }

    [Fact]
    public async Task StuckJobsDoNotBlockExec()
    {
        for (var i = 0; i < Jobs.MaxRunning; i++) Job($"j-stuck{i}", new() { ["status"] = "starting", ["startedAt"] = Hours(2) });
        var result = await Jobs.Start(new FakeBackend(), Config, "echo hi", null, 0, null);
        Assert.Equal("running", (string?)result["status"]);
        Directory.Delete(Path.Combine(Paths.JobsDir, (string)result["jobId"]!), recursive: true);
    }

    [Fact]
    public void FindsRunnersInAProcessList()
    {
        var list = "/sbin/docker-init -- sleep infinity\n/opt/agentspace/msc jobrun /jobs/jabc-1 /workspace echo x\n"
            + "/bin/bash -c echo /opt/agentspace/msc jobrun /jobs/jabc-2 /workspace\nps -ww -eo args";
        Assert.Equal(["jabc-1"], DockerBackend.RunnersIn(list));
    }

    private sealed class FakeBackend : IExecutionBackend
    {
        public List<(string JobId, string Cwd, string Command)> Started { get; } = [];
        public string Id => "fake";
        public string Workspace => "/w";
        public string JobPath(string jobId) => $"/j/{jobId}";
        public Task<bool> Ensure(ConnectorConfig config, MachineSettings settings, Action<string>? progress = null) => Task.FromResult(false);
        public Task<bool> IsRunning(ConnectorConfig config) => Task.FromResult(true);
        public Task<ProcResult> StartJob(ConnectorConfig config, string jobId, string cwd, string command)
        {
            Started.Add((jobId, cwd, command));
            return Task.FromResult(new ProcResult(0, "", ""));
        }
        public Task Signal(ConnectorConfig config, long pid, string signal, long startedAt = 0) => Task.CompletedTask;
        public HashSet<string>? Live { get; set; } = [];
        public bool EndRunnerWorks { get; init; } = true;
        public Task<HashSet<string>?> LiveJobs(ConnectorConfig config, IReadOnlyList<JsonObject> jobs) => Task.FromResult(Live?.ToHashSet());
        public Task EndRunner(ConnectorConfig config, JsonObject job)
        {
            if (EndRunnerWorks) Live?.Remove((string)job["id"]!);
            return Task.CompletedTask;
        }
        public Task<BackendStatus> Status(ConnectorConfig config) => Task.FromResult(new BackendStatus("running", true, []));
        public Task Remove(string machineId) => Task.CompletedTask;
        public Task<List<Check>> Diagnose(ConnectorConfig config, MachineSettings settings) => Task.FromResult(new List<Check>());
    }
}
