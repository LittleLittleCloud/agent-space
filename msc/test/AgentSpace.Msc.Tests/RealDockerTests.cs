using System.Text.Json.Nodes;

namespace AgentSpace.Msc.Tests;

/// <summary>
/// The Docker backend for real: builds the work image with a Linux msc in it, starts the hardened container and runs
/// jobs through msc jobrun there. Needs Docker and a Linux msc of this version, so it runs only with MSC_REAL_DOCKER=1
/// (set AGENTSPACE_LINUX_MSC to a Linux build, or let it download the published one from MSC_REAL_DOCKER_SERVER).
/// </summary>
[Collection("agent-space home")]
public class RealDockerTests
{
    [Fact]
    public async Task RunsKillsAndCapsJobsInTheContainer()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_DOCKER") != "1") return;
        var config = new ConnectorConfig
        {
            MachineId = "rt" + Guid.NewGuid().ToString("N")[..10],
            Name = "msc-real-docker-" + Guid.NewGuid().ToString("N")[..6],
            Secret = "s",
            Server = Environment.GetEnvironmentVariable("MSC_REAL_DOCKER_SERVER") ?? "http://localhost",
        };
        var backend = DockerBackend.Instance;
        var settings = new MachineSettings { Network = false };
        Environment.SetEnvironmentVariable("AGENTSPACE_OUTPUT_CAP", null);
        try
        {
            // msc creates these before it starts the container; Docker Desktop mounts an empty folder otherwise.
            Directory.CreateDirectory(Paths.JobsDir);
            Directory.CreateDirectory(Paths.WorkspaceDir(config.Name));
            await backend.Ensure(config, settings, _ => { });
            Assert.True(await backend.IsRunning(config));

            // Output, exit code and the cwd, with no Python involved.
            var done = await Jobs.Start(backend, config, "pwd; echo 中文 ok; echo err >&2; exit 3", null, 30, null);
            Assert.Equal("exited", (string?)done["status"]);
            Assert.Equal(3, (int?)done["exitCode"]);
            Assert.Equal("/workspace\n中文 ok\nerr\n", (string?)done["output"]);

            // A missing directory is reported, not left starting.
            var missing = await Jobs.Start(backend, config, "true", "/nope", 30, null);
            Assert.Equal(127, (int?)missing["exitCode"]);

            // exec_kill ends the whole process group, children included.
            var slow = await Jobs.Start(backend, config, "sleep 300 & sleep 300; echo never", null, 1, null);
            Assert.Equal("running", (string?)slow["status"]);
            var id = (string)slow["jobId"]!;
            Assert.True((long?)Jobs.ReadMeta(id)["pid"] > 0);
            var killed = await Jobs.Kill(backend, config, id);
            Assert.Equal("killed", (string?)killed["status"]);
            var left = await Docker.Run(["exec", Docker.ContainerName(config.MachineId), "sh", "-c", "ps -eo args | grep -c '^sleep 300$' || true"]);
            Assert.Equal("0", left.Stdout.Trim());

            // Past the 50 MB cap only the tail stays, and `base` says how much was dropped.
            var big = await Jobs.Start(backend, config, "head -c 60000000 /dev/zero | tr '\\0' x; echo; echo tail-end", null, 120, null);
            Assert.Equal("exited", (string?)big["status"]);
            var meta = Jobs.ReadMeta((string)big["jobId"]!);
            Assert.True((long?)meta["base"] > 0);
            Assert.EndsWith("tail-end\n", Jobs.ReadOutput((string)big["jobId"]!, tail: true, maxBytes: 64).Text);
        }
        finally
        {
            await backend.Remove(config.MachineId);
            await Docker.Run(["volume", "rm", "-f", $"{Docker.ContainerName(config.MachineId)}-home"]);
            try { Directory.Delete(Paths.WorkspaceDir(config.Name), recursive: true); } catch { /* best effort */ }
        }
    }
}
