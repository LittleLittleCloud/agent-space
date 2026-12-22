namespace AgentSpace.Msc.Tests;

/// <summary>A machine's settings are chosen on the computer: the mode, the container's network and GPU, host mode's switches.</summary>
[Collection("agent-space home")]
public class SettingsTests
{
    private static ConnectorConfig NewConfig(MachineSettings? settings = null)
    {
        var config = new ConnectorConfig { MachineId = "m-settings", Name = "Settings Test", Secret = "s", Server = "http://localhost", Settings = settings };
        ConfigStore.Save(config);
        foreach (var kind in Grants.Kinds) Grants.Set(kind, null);
        return config;
    }

    private static void Clean()
    {
        foreach (var kind in Grants.Kinds) Grants.Set(kind, null);
        File.Delete(Paths.ConfigFile);
    }

    [Fact]
    public void ChosenOnTheComputer()
    {
        var config = NewConfig();
        try
        {
            var chosen = MachineSettings.Chosen(config);
            Assert.Equal(Modes.Container, chosen.Mode);
            Assert.True(chosen.Network);
            Assert.False(chosen.Gpu);
            Assert.Equal("docker", chosen.BackendId);

            Settings.Set(config, "network", false);
            Settings.Set(config, "gpu", true);
            chosen = MachineSettings.Chosen(config);
            Assert.False(chosen.Network);
            Assert.True(chosen.Gpu);

            // Host mode: directly on the computer, with every switch off until turned on here.
            Grants.Set(Grants.Computer, new Grant(config.MachineId, Jobs.Now, null));
            Assert.True(Settings.SetMode(config, Modes.Host));
            chosen = MachineSettings.Chosen(config);
            Assert.True(chosen.IsHost);
            Assert.Equal(HostBackend.Name, chosen.BackendId);
            Assert.All(Grants.Kinds, kind => Assert.Null(Grants.Get(kind)));
            // The container's settings belong to container mode.
            Assert.Throws<UserError>(() => Settings.Set(config, "network", true));
            Assert.Equal("host", chosen.ToString());

            // Back to the container: its own settings are as they were, and nothing allowed on the host carries over.
            Grants.Set(Grants.Shell, new Grant(config.MachineId, Jobs.Now, null));
            Assert.True(Settings.SetMode(config, Modes.Container));
            chosen = MachineSettings.Chosen(config);
            Assert.Equal("docker", chosen.BackendId);
            Assert.False(chosen.Network);
            Assert.Null(Grants.Get(Grants.Shell));
            Assert.False(Settings.SetMode(config, Modes.Container));
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void ModeNames()
    {
        Assert.Equal(Modes.Container, Modes.Parse("container"));
        Assert.Equal(Modes.Container, Modes.Parse("Docker"));
        Assert.Equal(Modes.Host, Modes.Parse("host"));
        Assert.Null(Modes.Parse("vm"));
        Assert.Null(Modes.Parse(null));
    }

    [Fact]
    public void SettingsFromBeforeModesBecomeHostWhenTheShellWasAllowed()
    {
        var config = NewConfig(new MachineSettings { Network = false, LegacyDesktop = true, LegacyBrowser = true });
        try
        {
            Grants.Set(Grants.Shell, new Grant(config.MachineId, Jobs.Now, null));
            Grants.Set(Grants.Browser, new Grant(config.MachineId, Jobs.Now, null));
            Assert.Equal(Modes.Host, MachineSettings.Chosen(config).Mode);
            // Saved once, without the old desktop and browser settings; what was allowed stays allowed.
            var saved = ConfigStore.Load()!.Settings!;
            Assert.Equal(Modes.Host, saved.Mode);
            Assert.Null(saved.LegacyDesktop);
            Assert.False(saved.Network);
            Assert.NotNull(Grants.Active(Grants.Shell, config.MachineId));
            Assert.NotNull(Grants.Active(Grants.Browser, config.MachineId));
            Assert.DoesNotContain("\"desktop\"", File.ReadAllText(Paths.ConfigFile));
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void SettingsFromBeforeModesBecomeContainerOtherwiseAndDropTheHostsComputerAndBrowser()
    {
        var config = NewConfig(new MachineSettings { LegacyDesktop = true });
        try
        {
            Grants.Set(Grants.Computer, new Grant(config.MachineId, Jobs.Now, null));
            Assert.Equal(Modes.Container, MachineSettings.Chosen(config).Mode);
            Assert.Equal(Modes.Container, ConfigStore.Load()!.Settings!.Mode);
            // The container has its own desktop now: the host's grant would otherwise come back in host mode.
            Assert.Null(Grants.Get(Grants.Computer));
        }
        finally
        {
            Clean();
        }
    }

    [Fact]
    public void TheContainerAlwaysHasTheDesktopAndAChromeMount()
    {
        var config = new ConnectorConfig { MachineId = "m-settings", Name = "Settings Test", Secret = "s", Server = "http://localhost" };
        var settings = new MachineSettings { Mode = Modes.Container };
        Assert.Equal(Docker.DesktopTag(), Docker.TagFor(settings));
        var args = Docker.RunArgs(config, settings, "tag");
        Assert.Contains($"{Paths.ChromeDir}:{Chrome.MountPath}:ro", args);
        Assert.Contains("512m", args);
        // Network and GPU recreate the container; nothing else does.
        Assert.True(settings.SameAs(new MachineSettings { Mode = Modes.Container }));
        Assert.False(settings.SameAs(new MachineSettings { Mode = Modes.Container, Network = false }));
        Assert.False(settings.SameAs(new MachineSettings { Mode = Modes.Host }));
        Assert.True(new MachineSettings { Mode = Modes.Host }.SameAs(new MachineSettings { Mode = Modes.Host, Network = false }));
    }

    [Fact]
    public void ChromeKeepsEnglishAndChineseOnly()
    {
        var dir = Directory.CreateTempSubdirectory("chrome-").FullName;
        try
        {
            var locales = Directory.CreateDirectory(Path.Combine(dir, "locales")).FullName;
            foreach (var name in new[] { "en-US.pak", "en-US_FEMININE.pak", "zh-CN.pak", "zh-TW.pak", "de.pak", "en-GB.pak", "fr_MASCULINE.pak" })
                File.WriteAllText(Path.Combine(locales, name), "");
            Directory.CreateDirectory(Path.Combine(dir, "WidevineCdm"));
            File.WriteAllText(Path.Combine(dir, "chrome"), "");
            Chrome.Trim(dir);
            Assert.Equal(["en-US.pak", "en-US_FEMININE.pak", "zh-CN.pak", "zh-TW.pak"], Directory.GetFiles(locales).Select(Path.GetFileName).Order(StringComparer.Ordinal));
            Assert.False(Directory.Exists(Path.Combine(dir, "WidevineCdm")));
            Assert.True(File.Exists(Path.Combine(dir, "chrome")));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
