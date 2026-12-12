using System.Text.Json.Nodes;

namespace AgentSpace.Connector.Tests;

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
        public Task Signal(ConnectorConfig config, long pid, string signal) => Task.CompletedTask;
        public Task<BackendStatus> Status(ConnectorConfig config) => Task.FromResult(new BackendStatus("running", true, []));
        public Task Remove(string machineId) => Task.CompletedTask;
        public Task<List<Check>> Diagnose(ConnectorConfig config, MachineSettings settings) => Task.FromResult(new List<Check>());
    }
}
