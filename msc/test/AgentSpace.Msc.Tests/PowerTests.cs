namespace AgentSpace.Msc.Tests;

/// <summary>In container mode, power acts on the work container only; the computer's own actions are host mode's.</summary>
public class PowerTests
{
    [Theory]
    [InlineData("sleep")]
    [InlineData("lock")]
    public async Task ContainerModeNeverSleepsOrLocksTheComputer(string action)
    {
        var error = await Assert.ThrowsAsync<JobError>(() => DockerBackend.Instance.Power(action));
        Assert.Equal("unsupported", error.Code);
        Assert.Contains("host mode", error.Message);
    }

    [Fact]
    public async Task HostModeLeavesPowerToTheComputer() => Assert.Null(await ((IExecutionBackend)HostBackend.Instance).Power("reboot"));
}
