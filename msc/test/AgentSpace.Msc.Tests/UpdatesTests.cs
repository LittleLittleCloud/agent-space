namespace AgentSpace.Msc.Tests;

[Collection("agent-space home")]
public class UpdatesTests
{
    [Theory]
    [InlineData("0.8.1", "0.9.0", true)]
    [InlineData("0.9.0", "0.9.0", false)]
    [InlineData("0.10.0", "0.9.3", false)]
    [InlineData("0.9", "0.9.1", true)]
    [InlineData("0.0.0-dev", "0.9.0", true)]
    [InlineData("0.9.0-rc.1", "0.9.0", true)]
    [InlineData("0.9.0", "0.9.0-rc.1", false)]
    public void ComparesVersions(string current, string latest, bool older) => Assert.Equal(older, Updates.Older(current, latest));

    [Fact]
    public void NamesThisComputersDownloadTarget()
    {
        Assert.Matches("^(osx|win|linux)-(x64|arm64)$", Updates.Target);
        Assert.True(new UpdateInfo("0.8.0", "0.9.0").Available);
        Assert.False(new UpdateInfo("0.9.0", null).Available);
    }

    [Fact]
    public void AReplacedProgramThatStillRunsDoesntBlockTheNextUpdate()
    {
        Directory.CreateDirectory(Paths.BinDir);
        var old = Paths.InstalledBinary + ".old";
        try
        {
            Assert.Equal(old, Updates.OldName());
            File.WriteAllText(old, "");
            var next = Updates.OldName();
            Assert.NotEqual(old, next);
            File.WriteAllText(next, "");
            File.WriteAllText(Paths.InstalledBinary, "");
            Updates.RemoveOld();
            Assert.Equal([Paths.InstalledBinary], Directory.GetFiles(Paths.BinDir));
        }
        finally
        {
            Directory.Delete(Paths.BinDir, recursive: true);
        }
    }
}
