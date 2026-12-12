namespace AgentSpace.Connector.Tests;

/// <summary>The space's GPU setting where Docker can't pass a GPU through (macOS, Linux without NVIDIA's runtime).</summary>
[Collection("agent-space home")]
public class GpuTests
{
    private static readonly ConnectorConfig Config = new() { MachineId = "gpu-test-machine", Name = "gpu test", Server = "http://127.0.0.1:9", Secret = "x" };

    [Fact]
    public async Task DropsTheGpuWhereItCantWorkSoTheContainerStillStarts()
    {
        var wanted = new MachineSettings { Network = true, Gpu = true };
        var effective = await Docker.Effective(wanted, () => Task.FromResult(false));

        Assert.False(effective.Gpu);
        Assert.True(effective.Network);
        Assert.True(wanted.Gpu); // the space's setting itself is left alone
        Assert.NotNull(Docker.GpuSkipped);
        var args = Docker.RunArgs(Config, effective, "agentspace-work:0123456789ab");
        Assert.DoesNotContain("--gpus", args);
        // A container left from a failed --gpus run has a different hash, so it is recreated, not restarted.
        Assert.NotEqual(Docker.ConfigHash(Config, wanted, "t"), Docker.ConfigHash(Config, effective, "t"));
    }

    [Fact]
    public async Task KeepsTheGpuWhereDockerCanPassItThrough()
    {
        var effective = await Docker.Effective(new MachineSettings { Gpu = true }, () => Task.FromResult(true));
        Assert.True(effective.Gpu);
        Assert.Null(Docker.GpuSkipped);
        Assert.Contains("--gpus", Docker.RunArgs(Config, effective, "agentspace-work:0123456789ab"));
    }

    [Fact]
    public async Task GpuOffNeedsNoCheck()
    {
        var asked = false;
        var effective = await Docker.Effective(new MachineSettings { Gpu = false }, () => { asked = true; return Task.FromResult(false); });
        Assert.False(effective.Gpu);
        Assert.False(asked);
        Assert.Null(Docker.GpuSkipped);
    }

    [Fact]
    public async Task MacOsNeverClaimsAGpu()
    {
        if (!OperatingSystem.IsMacOS()) return;
        Assert.False(await Docker.GpuUsable());
    }
}
