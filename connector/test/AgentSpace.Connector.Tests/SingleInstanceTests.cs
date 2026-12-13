using System.Diagnostics;

namespace AgentSpace.Connector.Tests;

/// <summary>One supervisor and one connector per pairing, and restart never stops a process that isn't msc.</summary>
[Collection("agent-space home")]
public class SingleInstanceTests
{
    [Fact]
    public void OnlyOneHolderOfALockAtATime()
    {
        var name = $"test-{Guid.NewGuid():N}.lock";
        using (var first = Service.TryLock(name))
        {
            Assert.NotNull(first);
            Assert.Null(Service.TryLock(name));
        }
        using var again = Service.TryLock(name);
        Assert.NotNull(again);
    }

    [Fact]
    public void OnlyMscCountsAsTheSupervisor()
    {
        using var self = Process.GetCurrentProcess();
        // The test host is not msc, so a stale pid file naming it (or any other program) must not count as the service.
        Assert.False(Service.IsMsc(self));
    }
}
