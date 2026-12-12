namespace AgentSpace.Connector.Tests;

[Collection("agent-space home")]
public class SharesTests
{
    private static readonly string Tmp = Shares.RealOrResolved(Directory.CreateTempSubdirectory("share-").FullName);
    private static readonly string Data = Directory.CreateDirectory(Path.Combine(Tmp, "My Datasets")).FullName;

    [Fact]
    public void NamesAreSafeContainerPathSegments()
    {
        Assert.Equal("my-datasets", Shares.Name("My Datasets"));
        Assert.Equal("secret", Shares.Name("..secret"));
        Assert.Equal("", Shares.Name("数据"));
        Assert.Equal("cafe", Shares.Name("Café"));
    }

    [Fact]
    public void AddsReadOnlyByDefaultReplacesByNameAndMountsWithRo()
    {
        var (first, added) = Shares.Add([], Data, null, false);
        Assert.Equal(("my-datasets", Data, false), (added.Name, added.Path, added.Write));
        var (second, _) = Shares.Add(first, Data, "my-datasets", true);
        Assert.True(Assert.Single(second).Write);
        Assert.Equal(["-v", $"{Data}:/shares/my-datasets:ro"], Shares.Mounts(first));
        Assert.Equal(["-v", $"{Data}:/shares/my-datasets"], Shares.Mounts(second));
        Assert.Contains("already shared", Assert.Throws<UserError>(() => Shares.Add(first, Data, "other", false)).Message);
        Assert.Empty(Shares.Remove(first, "my-datasets"));
        Assert.Contains("No shared folder", Assert.Throws<UserError>(() => Shares.Remove([], "nope")).Message);
    }

    [Fact]
    public void RefusesDrivesHomeParentsCredentialsAndMissingFolders()
    {
        Assert.Contains("whole drive", Assert.Throws<UserError>(() => Shares.CheckShareable(Path.GetPathRoot(Tmp)!)).Message);
        Assert.Contains("home folder", Assert.Throws<UserError>(() => Shares.CheckShareable(Paths.UserHome)).Message);
        Assert.Contains("contains your home folder", Assert.Throws<UserError>(() => Shares.CheckShareable(Path.GetDirectoryName(Paths.UserHome)!)).Message);
        Directory.CreateDirectory(Paths.Home);
        Assert.Contains("credentials", Assert.Throws<UserError>(() => Shares.CheckShareable(Paths.Home)).Message);
        Assert.Contains("does not exist", Assert.Throws<UserError>(() => Shares.CheckShareable(Path.Combine(Tmp, "missing"))).Message);
        File.WriteAllText(Path.Combine(Tmp, "file.txt"), "");
        Assert.Contains("not a folder", Assert.Throws<UserError>(() => Shares.CheckShareable(Path.Combine(Tmp, "file.txt"))).Message);
        Assert.Equal(Data, Shares.CheckShareable(Data));
    }
}
