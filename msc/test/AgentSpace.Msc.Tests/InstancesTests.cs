namespace AgentSpace.Msc.Tests;

/// <summary>One computer, several instances: at most one host, any number of containers, each paired on its own.</summary>
[Collection("agent-space home")]
public class InstancesTests
{
    private static ConnectorConfig Config(string id, string mode, string server = "http://localhost") =>
        new() { MachineId = id, Name = $"Machine {id}", Secret = "s", Server = server, Settings = new MachineSettings { Mode = mode } };

    /// <summary>Saves a pairing as the instance `name`.</summary>
    private static void Add(string name, ConnectorConfig config)
    {
        var saved = Paths.Instance;
        Paths.Instance = name;
        ConfigStore.Save(config);
        Paths.Instance = saved;
    }

    private static void Clean()
    {
        Paths.Instance = null;
        if (Directory.Exists(Paths.InstancesDir)) Directory.Delete(Paths.InstancesDir, recursive: true);
        File.Delete(Paths.LegacyConfigFile);
        File.Delete(Paths.ComputerFile);
        foreach (var file in new[] { "local.json", "state.json" }) File.Delete(Path.Combine(Paths.Home, file));
        if (Directory.Exists(Path.Combine(Paths.Home, "jobs"))) Directory.Delete(Path.Combine(Paths.Home, "jobs"), recursive: true);
    }

    [Fact]
    public void TheModeIsFixedOnceThereAreSeveralInstances()
    {
        Clean();
        try
        {
            Add("default", Config("m1", Modes.Container));
            Assert.Null(Instances.ModeLocked());
            Add("sandbox-2", Config("m2", Modes.Container));
            Assert.NotNull(Instances.ModeLocked());
        }
        finally { Clean(); }
    }

    [Fact]
    public void AnOldPairingMovesIntoAnInstance()
    {
        Clean();
        try
        {
            // msc 0.26: one pairing at the root, with its switches, state and a job.
            ConfigStore.Save(Config("m-old", Modes.Container));
            File.WriteAllText(Path.Combine(Paths.Home, "state.json"), "{}");
            Directory.CreateDirectory(Path.Combine(Paths.Home, "jobs", "j1"));

            Instances.Migrate();
            var all = Instances.List();
            var only = Assert.Single(all);
            Assert.Equal(Instances.DefaultName, only.Name);
            Assert.Equal("m-old", only.Config.MachineId);
            Assert.Equal("s", only.Config.Secret);
            Assert.True(File.Exists(Path.Combine(Paths.InstanceDir("default"), "state.json")));
            Assert.True(Directory.Exists(Path.Combine(Paths.InstanceDir("default"), "jobs", "j1")));
            // What an older msc reads at the root: nothing to connect with.
            var marker = ConfigStore.LoadFrom(Paths.LegacyConfigFile);
            Assert.NotNull(marker);
            Assert.False(marker!.IsPaired);
            Assert.True(marker.IsRemoved);

            // Once is enough.
            Instances.Migrate();
            Assert.Single(Instances.List());

            Instances.Resolve();
            Assert.Equal("default", Paths.Instance);
            Assert.Equal(Path.Combine(Paths.InstanceDir("default"), "config.json"), Paths.ConfigFile);
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void AnOldHostPairingBecomesTheHostInstance()
    {
        Clean();
        try
        {
            ConfigStore.Save(Config("m-host", Modes.Host));
            Grants.Set(Grants.Shell, new Grant("m-host", Jobs.Now, null));
            Instances.Migrate();
            var only = Assert.Single(Instances.List());
            Assert.Equal(Instances.HostName, only.Name);
            Assert.True(only.IsHost);
            // Its switches went with it.
            Paths.Instance = only.Name;
            Assert.NotNull(Grants.Active(Grants.Shell, "m-host"));
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void SaysWhatRemovingAnInstanceLeaves()
    {
        var gone = Config("12345678-abcd", Modes.Container);
        gone.Removed = true;
        var note = Instances.KeptNote(new InstanceInfo("default", gone));
        Assert.Contains("docker volume rm agentspace-12345678-home", note);
        Assert.DoesNotContain("stays listed", note);
        // A host instance has no container; one still in its space stays listed there.
        note = Instances.KeptNote(new InstanceInfo("host", Config("m-host", Modes.Host)));
        Assert.DoesNotContain("docker", note);
        Assert.Contains("stays listed", note);
    }

    [Fact]
    public void WhereAPairingGoes()
    {
        Clean();
        try
        {
            // Nothing yet: a plain pair makes the first container instance.
            Assert.Equal((Instances.DefaultName, Modes.Container), Cli.PairTarget([], [], null, false));
            Assert.Equal((Instances.HostName, Modes.Host), Cli.PairTarget(["--host"], [], null, false));

            Add("default", Config("m1", Modes.Container));
            var existing = Instances.List();
            // With an instance, say which kind.
            Assert.Throws<UserError>(() => Cli.PairTarget([], existing, null, false));
            Assert.Equal(("sandbox-2", Modes.Container), Cli.PairTarget(["--container"], existing, null, false));
            Assert.Equal(("work", Modes.Container), Cli.PairTarget(["--container", "--name", "work"], existing, null, false));
            Assert.Throws<UserError>(() => Cli.PairTarget(["--container", "--name", "default"], existing, null, false));
            Assert.Throws<UserError>(() => Cli.PairTarget(["--container", "--name", "Bad Name"], existing, null, false));
            Assert.Throws<UserError>(() => Cli.PairTarget(["--container", "--host"], existing, null, false));
            // -i pairs that one again, in its mode.
            Assert.Equal(("default", Modes.Container), Cli.PairTarget([], existing, "default", true));

            // One host per computer.
            Add("host", Config("m2", Modes.Host));
            existing = Instances.List();
            Assert.Throws<UserError>(() => Cli.PairTarget(["--host"], existing, null, false));
            Assert.Equal(("host", Modes.Host), Cli.PairTarget([], existing, "host", true));
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void ContainersSplitWhatDockerHas()
    {
        Clean();
        try
        {
            Add("default", Config("m1", Modes.Container));
            Assert.Equal(1, Sizes.Sharing);
            var one = Sizes.AutoCpus;
            var hashOne = Docker.ConfigHash("t", "/w", new MachineSettings { Mode = Modes.Container }, []);

            Add("sandbox-2", Config("m2", Modes.Container));
            Add("host", Config("m3", Modes.Host)); // the host instance isn't a container
            Assert.Equal(2, Sizes.Sharing);
            Assert.Equal(Math.Max(1, (Sizes.DockerCpus - 1) / 2), Sizes.AutoCpus);
            Assert.True(Sizes.AutoCpus <= one);
            Assert.True(Sizes.AutoMemoryMb >= 1024);
            // A new split recreates the container (once its jobs end); limits set by hand don't change with it.
            Assert.NotEqual(hashOne, Docker.ConfigHash("t", "/w", new MachineSettings { Mode = Modes.Container }, []));
            var byHand = new MachineSettings { Mode = Modes.Container, MemoryMb = 2048, Cpus = 1 };
            var hashByHand = Docker.ConfigHash("t", "/w", byHand, []);
            Directory.Delete(Paths.InstanceDir("sandbox-2"), recursive: true);
            Assert.Equal(hashByHand, Docker.ConfigHash("t", "/w", byHand, []));
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void TheGpuIsForOneAtATimeUnlessShared()
    {
        Clean();
        try
        {
            var gpuOn = Config("m1", Modes.Container);
            gpuOn.Settings!.Gpu = true;
            Add("default", gpuOn);
            var second = Config("m2", Modes.Container);
            Add("sandbox-2", second);
            Paths.Instance = "sandbox-2";

            Assert.Throws<UserError>(() => Settings.SetGpu(second, "on"));
            // Sharing needs the one that has it to share too.
            Assert.Throws<UserError>(() => Settings.SetGpu(second, "shared"));
            Paths.Instance = "default";
            Settings.SetGpu(gpuOn, "shared");
            Paths.Instance = "sandbox-2";
            Settings.SetGpu(second, "shared");
            var chosen = MachineSettings.Chosen(second);
            Assert.True(chosen.Gpu);
            Assert.Equal(true, chosen.GpuShared);
            Assert.Contains("gpu shared", chosen.ToString());
            // Plain on clears sharing… and is refused while another has it.
            Assert.Throws<UserError>(() => Settings.SetGpu(second, "on"));
            Settings.SetGpu(second, "off");
            Assert.False(MachineSettings.Chosen(second).Gpu);
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void TheComputerKeyStaysAndDependsOnTheServer()
    {
        Clean();
        try
        {
            var a = Instances.ComputerKey("https://one.example");
            Assert.Equal(a, Instances.ComputerKey("https://one.example"));
            Assert.NotEqual(a, Instances.ComputerKey("https://two.example"));
            Assert.Matches("^[0-9a-f]{32}$", a);
            // The raw id stays on the computer.
            Assert.DoesNotContain(Instances.ComputerId(), a);
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void NamesForNewContainers()
    {
        Clean();
        try
        {
            Assert.Equal("default", Instances.NewContainerName());
            Add("default", Config("m1", Modes.Container));
            Assert.Equal("sandbox-2", Instances.NewContainerName());
            Add("sandbox-2", Config("m2", Modes.Container));
            Assert.Equal("sandbox-3", Instances.NewContainerName());
            Assert.True(Instances.ValidName("work-1"));
            Assert.False(Instances.ValidName("../x"));
            Assert.False(Instances.ValidName(""));
        }
        finally
        {
            Clean();
        }
    }
}
