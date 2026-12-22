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

    /// <summary>The desktop in the container (msc set desktop on): computer use through msc desktop, and both VNC ports.</summary>
    [Fact]
    public async Task DrivesTheContainerDesktopAndServesVnc()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_DOCKER") != "1") return;
        var config = new ConnectorConfig
        {
            MachineId = "rd" + Guid.NewGuid().ToString("N")[..10],
            Name = "msc-real-desktop-" + Guid.NewGuid().ToString("N")[..6],
            Secret = "s",
            Server = Environment.GetEnvironmentVariable("MSC_REAL_DOCKER_SERVER") ?? "http://localhost",
        };
        var backend = DockerBackend.Instance;
        var name = Docker.ContainerName(config.MachineId);
        try
        {
            Directory.CreateDirectory(Paths.JobsDir);
            Directory.CreateDirectory(Paths.WorkspaceDir(config.Name));
            // Network off: the desktop needs none.
            await backend.Ensure(config, new MachineSettings { Network = false, Desktop = true }, _ => { });
            Assert.Equal("container", backend.Desktop);
            var computer = Assert.IsType<ContainerComputer>(backend.Computer);
            Assert.Equal("container", computer.Where);
            Assert.Equal((1280, 800), await computer.ScreenSize());

            // Typing reaches a terminal: ASCII symbols, CJK (spare keycodes) and a key combination.
            await Docker.Run(["exec", "-d", name, "xterm", "-geometry", "80x10+100+100", "-e", "sh", "-c", "cat > /tmp/typed.txt"]);
            for (var i = 0; i < 50 && !(await Docker.Run(["exec", name, "sh", "-c", "pgrep -x cat"])).Ok; i++) await Task.Delay(100);
            await Task.Delay(500);
            await computer.Click(300, 150, "left", 1);
            await computer.Type("hello 你好 ~!@#$%^&*()_+{}|:\"<>?\n");
            await computer.Key("ctrl+d");
            var typed = "";
            for (var i = 0; i < 30 && typed.Length == 0; i++)
            {
                await Task.Delay(100);
                typed = (await Docker.Run(["exec", name, "sh", "-c", "cat /tmp/typed.txt 2>/dev/null"])).Stdout;
            }
            Assert.Equal("hello 你好 ~!@#$%^&*()_+{}|:\"<>?", typed.Trim());

            // The pointer goes where it's sent; drag and scroll run.
            await computer.Move(640, 400);
            Assert.Equal((640, 400), await computer.CursorPosition());
            await computer.Drag(10, 10, 200, 200);
            await computer.Scroll(640, 400, 0, 3);
            await computer.Click(640, 400, "right", 1);
            await computer.Key("escape");

            // A PNG of the whole screen.
            var shot = await computer.Screenshot();
            Assert.Equal(("image/png", 1280, 800), (shot.MimeType, shot.Width, shot.Height));
            Assert.Equal([0x89, (byte)'P', (byte)'N', (byte)'G'], Convert.FromBase64String(shot.Base64)[..4]);

            // Both VNC servers answer on the container's loopback: 5900 (control) and 5901 (view only).
            foreach (var port in new[] { 5900, 5901 })
            {
                var greeting = await Docker.Run(["exec", name, "sh", "-c", $"sleep 1 | socat - TCP:127.0.0.1:{port} | head -c 12"]);
                Assert.Equal("RFB 003.008", greeting.Stdout.Trim());
            }

            // A stopped desktop is started again on the next action.
            await Docker.Run(["exec", name, "sh", "-c", "kill $(cat /tmp/desktop/xvfb.pid)"]);
            await Task.Delay(500);
            Assert.Equal((1280, 800), await computer.ScreenSize());
        }
        finally
        {
            await backend.Remove(config.MachineId);
            await Docker.Run(["volume", "rm", "-f", $"{name}-home"]);
            try { Directory.Delete(Paths.WorkspaceDir(config.Name), recursive: true); } catch { /* best effort */ }
        }
    }
}
