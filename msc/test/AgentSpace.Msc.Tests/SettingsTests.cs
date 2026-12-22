namespace AgentSpace.Msc.Tests;

/// <summary>A machine's settings are chosen on the computer: msc set for network and GPU, msc allow shell for the backend.</summary>
[Collection("agent-space home")]
public class SettingsTests
{
    [Fact]
    public void ChosenOnTheComputer()
    {
        var config = new ConnectorConfig { MachineId = "m-settings", Name = "Settings Test", Secret = "s", Server = "http://localhost" };
        ConfigStore.Save(config);
        Grants.Set(Grants.Shell, null);
        try
        {
            var chosen = MachineSettings.Chosen(config);
            Assert.True(chosen.Network);
            Assert.False(chosen.Gpu);
            Assert.Equal("docker", chosen.BackendId);

            Settings.Set(config, "network", false);
            Settings.Set(config, "gpu", true);
            chosen = MachineSettings.Chosen(config);
            Assert.False(chosen.Network);
            Assert.True(chosen.Gpu);

            // msc allow shell moves commands onto the computer; msc deny shell moves them back.
            Grants.Set(Grants.Shell, new Grant(config.MachineId, Jobs.Now, null));
            Assert.Equal(HostBackend.Name, MachineSettings.Chosen(config).BackendId);
            Grants.Set(Grants.Shell, null);
            Assert.Equal("docker", MachineSettings.Chosen(config).BackendId);
        }
        finally
        {
            Grants.Set(Grants.Shell, null);
            File.Delete(Paths.ConfigFile);
        }
    }

    [Fact]
    public void TheBrowserCountsOnlyWithTheDesktop()
    {
        var plain = new MachineSettings();
        var browserOnly = new MachineSettings { Browser = true };
        var desktop = new MachineSettings { Desktop = true };
        var both = new MachineSettings { Desktop = true, Browser = true };
        Assert.False(browserOnly.ContainerBrowser);
        Assert.True(both.ContainerBrowser);
        // Turning the browser on without the desktop changes nothing that runs: the container isn't recreated.
        Assert.True(plain.SameAs(browserOnly));
        Assert.False(desktop.SameAs(both));
        Assert.NotEqual(Docker.TagFor(desktop), Docker.TagFor(both));
        Assert.Equal(Docker.ImageTag(), Docker.TagFor(browserOnly));
        Assert.Contains("browser", both.ToString());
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
