using System.Diagnostics;

namespace AgentSpace.Msc.Tests;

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

    [Theory]
    [InlineData("msc", true)]
    [InlineData("MSC", true)]
    [InlineData("msc.exe", true)] // what Windows calls it once an update renamed the running program to msc.exe.old
    [InlineData("mscorsvw", false)]
    [InlineData("msc-helper", false)]
    [InlineData("dotnet", false)]
    public void KnowsMscByName(string name, bool msc) => Assert.Equal(msc, Service.IsMscName(name));

    [Fact]
    public async Task TheRunningServiceSaysItsVersion()
    {
        try
        {
            File.Delete(Paths.ServiceFile);
            Assert.Null(Service.RunningVersion());
            Assert.False(await Service.WaitForStart(null, TimeSpan.Zero));

            Service.SaveRunning();
            Assert.Equal(Versions.Connector, Service.RunningVersion());
            Assert.True(await Service.WaitForStart(null, TimeSpan.Zero));
            Assert.True(await Service.WaitForStart(Versions.Connector, TimeSpan.Zero));
            // The old version still running after an update is not a success.
            Assert.False(await Service.WaitForStart("999.0.0", TimeSpan.Zero));

            // Left behind by a service that is gone.
            File.WriteAllText(Paths.ServiceFile, $"{int.MaxValue} {Versions.Connector}");
            Assert.Null(Service.RunningVersion());
        }
        finally
        {
            File.Delete(Paths.ServiceFile);
        }
    }

    /// <summary>What `msc update` does on Windows: the running program is renamed first, then stopped.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)] // the pid file is gone too, as after an update that failed to stop it
    public async Task StopsAServiceWhoseProgramWasRenamed(bool withoutPidFile)
    {
        if (!OperatingSystem.IsWindows()) return;
        var ct = TestContext.Current.CancellationToken;
        var bin = Directory.CreateTempSubdirectory("msc-bin-").FullName;
        foreach (var file in Directory.GetFiles(AppContext.BaseDirectory)) File.Copy(file, Path.Combine(bin, Path.GetFileName(file)));
        var program = Path.Combine(bin, "msc.exe");
        using var service = Process.Start(new ProcessStartInfo(program, "supervise") { UseShellExecute = false, CreateNoWindow = true })!;
        try
        {
            for (var i = 0; i < 150 && !File.Exists(Paths.PidFile); i++) await Task.Delay(100, ct);
            Assert.False(service.HasExited);
            Assert.Equal([service.Id], LockHolders.Of(Path.Combine(Paths.Home, "supervise.lock")));

            File.Move(program, program + ".old");
            using (var renamed = Process.GetProcessById(service.Id)) TestContext.Current.TestOutputHelper?.WriteLine($"renamed, Windows calls it {renamed.ProcessName}");
            if (withoutPidFile) File.Delete(Paths.PidFile);
            Service.StopWindows();

            Assert.True(service.HasExited);
            Assert.False(File.Exists(Paths.PidFile));
            using var free = Service.TryLock("supervise.lock");
            Assert.NotNull(free);
        }
        finally
        {
            if (!service.HasExited) service.Kill(entireProcessTree: true);
        }
    }

    [Fact]
    public void SaysSoWhenTheServiceCantBeStopped()
    {
        if (!OperatingSystem.IsWindows()) return;
        // Held by a process that isn't msc (this one): it must not be stopped, and it must not look like success.
        using var held = Service.TryLock("supervise.lock");
        Assert.NotNull(held);
        var error = Assert.Throws<UserError>(Service.StopWindows);
        Assert.Contains($"{Environment.ProcessId}", error.Message);
        Assert.Contains("msc restart", error.Message);
    }
}
