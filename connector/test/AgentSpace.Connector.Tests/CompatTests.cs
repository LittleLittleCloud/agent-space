using System.Text.Json;

namespace AgentSpace.Connector.Tests;

/// <summary>Computers switching from the npx connector keep their image, container and pairing.</summary>
[Collection("agent-space home")]
public class CompatTests
{
    [Fact]
    public void ImageTagHashesTheEmbeddedImageFilesLikeTheNpxConnector()
    {
        Assert.Matches("^agentspace-work:[0-9a-f]{12}$", Docker.ImageTag());
        // The repo's image files must be what's embedded (LF endings, see .gitattributes).
        var repoImage = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "image");
        if (Directory.Exists(repoImage))
        {
            foreach (var file in new[] { "Dockerfile", "setup.sh", "jobrun.py" })
                Assert.Equal(File.ReadAllBytes(Path.Combine(repoImage, file)), Docker.ImageFile(file));
        }
    }

    [Fact]
    public void ConfigHashMatchesJsonStringifyInTheNpxConnector()
    {
        // node: sha256(JSON.stringify([tag, workspace, network, gpu, shares])).slice(0, 12)
        var hash = Docker.ConfigHash("agentspace-work:0123456789ab", "/home/me/AgentSpace/Studio PC", new MachineSettings { Network = true, Gpu = false },
            [new Share { Name = "data", Path = "/srv/数据 & <x>", Write = false }, new Share { Name = "out", Path = @"C:\Users\me\out", Write = true }]);
        Assert.Equal("4da5c4f7a9aa", hash);
    }

    [Fact]
    public void ReadsAndKeepsConfigWrittenByTheNpxConnector()
    {
        File.WriteAllText(Paths.ConfigFile, """
            {"server":"https://example.com","machineId":"abcdef12-3456","name":"Studio PC","secret":"s3cret","pairedAt":"2026-12-01T00:00:00.000Z",
             "settings":{"network":false,"gpu":true},"shares":[{"name":"data","path":"/srv/data","write":true}],"future":{"x":1}}
            """);
        var config = ConfigStore.Load()!;
        Assert.True(config.IsPaired);
        Assert.Equal(("Studio PC", false, true, "docker"), (config.Name, config.Settings!.Network, config.Settings.Gpu, config.Settings.BackendId));
        Assert.Equal("data", Assert.Single(config.Shares).Name);
        ConfigStore.Save(config);
        using var saved = JsonDocument.Parse(File.ReadAllText(Paths.ConfigFile));
        Assert.Equal(1, saved.RootElement.GetProperty("future").GetProperty("x").GetInt32());
        Assert.False(saved.RootElement.TryGetProperty("removed", out _));
        if (!OperatingSystem.IsWindows()) Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(Paths.ConfigFile));
    }

    [Fact]
    public void HostInfoFitsTheServersLimits()
    {
        var info = HostFacts.Info(new ConnectorConfig { Name = "Studio" });
        Assert.True(((string)info["os"]!).Length <= 120);
        Assert.Equal("docker", (string?)info["backends"]![0]);
        Assert.EndsWith(Path.Combine("AgentSpace", "Studio"), (string)info["workspace"]!);
    }

    [Fact]
    public void UnknownBackendsAreRefusedWithAHint()
    {
        Assert.Same(DockerBackend.Instance, Backends.For(new MachineSettings()));
        var error = Assert.Throws<JobError>(() => Backends.For("vm"));
        Assert.Equal("unsupported", error.Code);
    }
}
