using System.Diagnostics;
using Xunit;

namespace AgentSpace.Msc.Tests;

public class ProcTests
{
    [Fact]
    public async Task ReturnsWhenTheProgramExitsThoughAChildStillHoldsItsOutput()
    {
        if (OperatingSystem.IsWindows()) return;
        // Like docker build leaving docker-credential-desktop behind: the sleep keeps stdout and stderr open.
        var clock = Stopwatch.StartNew();
        var result = await Proc.Run("sh", ["-c", "echo done; echo oops >&2; sleep 30 &"], TimeSpan.FromSeconds(20), ct: TestContext.Current.CancellationToken);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"took {clock.Elapsed}");
        Assert.Equal((0, "done", "oops"), (result.Code, result.Stdout, result.Stderr));
    }

    [Fact]
    public async Task ReadsAllTheOutputAndTheExitCode()
    {
        if (OperatingSystem.IsWindows()) return;
        var result = await Proc.Run("sh", ["-c", "seq 1 20000; exit 3"], ct: TestContext.Current.CancellationToken);
        Assert.Equal(3, result.Code);
        Assert.Equal("20000", result.Stdout.Split('\n')[^1]);
        Assert.Equal(20000, result.Stdout.Split('\n').Length);
    }

    [Fact]
    public async Task KillsAProgramThatRunsPastItsTimeout()
    {
        if (OperatingSystem.IsWindows()) return;
        var result = await Proc.Run("sleep", ["30"], TimeSpan.FromMilliseconds(300), ct: TestContext.Current.CancellationToken);
        Assert.Equal(-1, result.Code);
        Assert.Contains("timed out", result.Stderr);
    }
}
