namespace AgentSpace.Connector.Tests;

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
}
