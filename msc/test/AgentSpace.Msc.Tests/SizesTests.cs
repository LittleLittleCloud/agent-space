using System.Text.Json.Nodes;

namespace AgentSpace.Msc.Tests;

/// <summary>What the space may use and the disk a machine takes, shown by mode.</summary>
[Collection("agent-space home")]
public class SizesTests
{
    [Theory]
    [InlineData("1.49GB", 1490)]
    [InlineData("593.6MB", 594)]
    [InlineData("7.153kB", 0)]
    [InlineData("0B", 0)]
    [InlineData("1.2TB", 1_200_000)]
    public void ReadsDockersSizes(string text, long mb) => Assert.Equal(mb, Sizes.ParseMb(text));

    [Fact]
    public void UnknownSizesAreNotGuessed()
    {
        Assert.Null(Sizes.ParseMb("N/A"));
        Assert.Null(Sizes.ParseMb("12PB"));
    }

    [Fact]
    public void FindsTheMachinesImageAndHomeVolumeInSystemDf()
    {
        const string json = """
            {"Images":[{"Repository":"agentspace-desktop","Tag":"aaa","Size":"1.93GB"},{"Repository":"agentspace-desktop","Tag":"bbb","Size":"1.49GB"}],
             "Containers":[],
             "Volumes":[{"Name":"agentspace-12345678-home","Size":"593.6MB"},{"Name":"other-home","Size":"3GB"}],
             "BuildCache":[]}
            """;
        var (image, home) = Sizes.ReadSystemDf(json, "agentspace-desktop:bbb", "agentspace-12345678-home");
        Assert.Equal(1490, image);
        Assert.Equal(594, home);
        Assert.Equal((null, null), Sizes.ReadSystemDf("""{"Images":[],"Volumes":[]}""", "x:y", "z"));
    }

    [Theory]
    [InlineData("8g", 8192)]
    [InlineData("8GB", 8192)]
    [InlineData("1.5g", 1536)]
    [InlineData("512m", 512)]
    [InlineData("2048", 2048)]
    public void ReadsMemorySizes(string text, long mb) => Assert.Equal(mb, Cli.ParseMemoryMb(text));

    [Fact]
    public void ReadsWhatDockerHas()
    {
        // docker info under Docker Desktop on a 48 GB Mac: its VM has 8 GB.
        Assert.Equal((7933L, 18), Docker.ParseCapacity("8319213568 18\n"));
        Assert.Null(Docker.ParseCapacity(""));
        Assert.Null(Docker.ParseCapacity("<no value> 18"));
    }

    [Fact]
    public void LimitsFollowTheMode()
    {
        var container = new MachineSettings { Mode = Modes.Container };
        var limits = Sizes.Limits(container);
        Assert.Equal("container", (string?)limits["scope"]);
        Assert.Equal(Sizes.AutoMemoryMb, (long)limits["memoryMb"]!);
        Assert.Equal(Sizes.AutoCpus, (int)limits["cpus"]!);

        container.MemoryMb = 4096;
        container.Cpus = 2;
        limits = Sizes.Limits(container);
        Assert.Equal(4096, (long)limits["memoryMb"]!);
        Assert.Equal(2, (int)limits["cpus"]!);

        // Host mode: the whole computer, whatever was set for the container.
        var host = new MachineSettings { Mode = Modes.Host, MemoryMb = 4096 };
        limits = Sizes.Limits(host);
        Assert.Equal("host", (string?)limits["scope"]);
        Assert.Equal(Native.TotalMemoryMb, (long)limits["memoryMb"]!);
        Assert.Equal(Environment.ProcessorCount, (int)limits["cpus"]!);
    }

    [Fact]
    public void TheLineSaysWhatTheDiskHolds()
    {
        // Small enough for any runner: limits set by hand are capped at what Docker (or the computer) has.
        var container = new MachineSettings { Mode = Modes.Container, MemoryMb = 1000, Cpus = 1 };
        Assert.Equal("1 GB memory · 1 CPUs", Sizes.Describe(container, null));
        var disk = new JsonObject { ["imageMb"] = 1490, ["homeMb"] = 594, ["folderMb"] = 12, ["freeMb"] = 200_000 };
        Assert.Equal("1 GB memory · 1 CPUs · disk 2.1 GB (image 1.5 GB · home 594 MB · folder 12 MB)", Sizes.Describe(container, disk));
        Assert.EndsWith("(this computer) · 200 GB free", Sizes.Describe(new MachineSettings { Mode = Modes.Host }, disk));
    }

    [Fact]
    public void LimitsAreSetOnlyInContainerModeAndRecreateTheContainer()
    {
        var config = new ConnectorConfig { MachineId = "m-sizes", Name = "Sizes Test", Secret = "s", Server = "http://localhost", Settings = new MachineSettings { Mode = Modes.Container } };
        ConfigStore.Save(config);
        try
        {
            var before = MachineSettings.Chosen(config);
            Settings.SetLimit(config, "memory", 4096);
            Settings.SetLimit(config, "cpus", 2);
            var after = MachineSettings.Chosen(config);
            Assert.Equal(4096, after.MemoryMb);
            Assert.Equal(2, after.Cpus);
            Assert.False(before.SameAs(after));
            Assert.NotEqual(Docker.ConfigHash("i:t", "/w", before, []), Docker.ConfigHash("i:t", "/w", after, []));

            // Back to automatic: the same container as before.
            Settings.SetLimit(config, "memory", null);
            Settings.SetLimit(config, "cpus", null);
            Assert.Equal(Docker.ConfigHash("i:t", "/w", before, []), Docker.ConfigHash("i:t", "/w", MachineSettings.Chosen(config), []));

            Settings.SetMode(config, Modes.Host);
            Assert.Throws<UserError>(() => Settings.SetLimit(config, "memory", 4096));
        }
        finally
        {
            foreach (var kind in Grants.Kinds) Grants.Set(kind, null);
            File.Delete(Paths.ConfigFile);
        }
    }
}
