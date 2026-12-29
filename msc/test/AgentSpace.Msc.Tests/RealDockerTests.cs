using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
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
    /// <summary>
    /// Two container instances on one computer (msc 0.27): each its own container, shared folder and jobs, neither
    /// seeing the other's, and the automatic limits split between them.
    /// </summary>
    [Fact]
    public async Task TwoInstancesKeepApart()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_DOCKER") != "1") return;
        var server = Environment.GetEnvironmentVariable("MSC_REAL_DOCKER_SERVER") ?? "http://localhost";
        ConnectorConfig Make(string tag) => new()
        {
            MachineId = "rt" + tag + Guid.NewGuid().ToString("N")[..8],
            Name = $"msc-real-{tag}-" + Guid.NewGuid().ToString("N")[..6],
            Secret = "s",
            Server = server,
            Settings = new MachineSettings { Mode = Modes.Container, Network = false },
        };
        var (a, b) = (Make("a"), Make("b"));
        var (ia, ib) = ("rt-a-" + Guid.NewGuid().ToString("N")[..6], "rt-b-" + Guid.NewGuid().ToString("N")[..6]);
        var (backendA, backendB) = (new DockerBackend(), new DockerBackend());
        try
        {
            foreach (var (name, config) in new[] { (ia, a), (ib, b) })
            {
                Paths.Instance = name;
                ConfigStore.Save(config);
                ConfigStore.EnsureDirs(config);
            }
            Assert.True(Sizes.Sharing >= 2);
            Paths.Instance = ia;
            await backendA.Ensure(a, a.Settings!, _ => { });
            Paths.Instance = ib;
            await backendB.Ensure(b, b.Settings!, _ => { });

            Paths.Instance = ia;
            var wrote = await Jobs.Start(backendA, a, "echo only-a > /workspace/a.txt && ls /jobs | wc -l", null, 30, null);
            Assert.Equal(0, (int?)wrote["exitCode"]);
            var jobA = (string)wrote["jobId"]!;

            Paths.Instance = ib;
            var looked = await Jobs.Start(backendB, b, $"test ! -e /workspace/a.txt && test ! -e /jobs/{jobA} && echo apart", null, 30, null);
            Assert.Equal("apart\n", (string?)looked["output"]);
            // B's job files are B's: A's job isn't in this instance's folder.
            Assert.Throws<JobError>(() => Jobs.ReadMeta(jobA));

            // The automatic memory is split between the container instances.
            var memory = await Docker.Run(["inspect", "-f", "{{.HostConfig.Memory}}", Docker.ContainerName(b.MachineId)]);
            Assert.Equal(Sizes.MemoryMb(b.Settings!) * 1024 * 1024, long.Parse(memory.Stdout.Trim()));
            Assert.True(Sizes.MemoryMb(b.Settings!) <= Math.Max(1024, (long)(Sizes.DockerMemoryMb * 0.75 / 2)));
        }
        finally
        {
            foreach (var (name, config) in new[] { (ia, a), (ib, b) })
            {
                await Docker.RemoveContainer(config.MachineId);
                try { Directory.Delete(Paths.InstanceDir(name), recursive: true); } catch { /* job files the container's user wrote */ }
                try { Directory.Delete(Paths.WorkspaceDir(config.Name), recursive: true); } catch { /* same */ }
            }
            Paths.Instance = null;
        }
    }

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
            // A job whose runner died without a word is found out, and one that hangs can be ended.
            var orphan = (string)(await Jobs.Start(backend, config, "sleep 300", null, 1, null))["jobId"]!;
            Assert.Contains(orphan, (await backend.LiveJobs(config, []))!);
            await backend.EndRunner(config, Jobs.ReadMeta(orphan));
            Assert.DoesNotContain(orphan, (await backend.LiveJobs(config, []))!);
            Assert.Equal("killed", (string?)(await Jobs.Kill(backend, config, orphan))["status"]);

            var big = await Jobs.Start(backend, config, "head -c 60000000 /dev/zero | tr '\\0' x; echo; echo tail-end", null, 120, null);
            Assert.Equal("exited", (string?)big["status"]);
            var meta = Jobs.ReadMeta((string)big["jobId"]!);
            Assert.True((long?)meta["base"] > 0);
            Assert.EndsWith("tail-end\n", Jobs.ReadOutput((string)big["jobId"]!, tail: true, maxBytes: 64).Text);

            // power acts on the work container only: reboot restarts it (its jobs end), shutdown stops it until the
            // next call starts it again; sleep and lock are the computer's.
            var longJob = (string)(await Jobs.Start(backend, config, "sleep 300", null, 1, null))["jobId"]!;
            var reboot = await backend.Power("reboot");
            Assert.Equal("container", (string?)reboot!["scope"]);
            for (var i = 0; i < 60 && (string?)Jobs.ReadMeta(longJob)["status"] != "lost"; i++) await Task.Delay(1000);
            Assert.Equal("lost", (string?)Jobs.ReadMeta(longJob)["status"]);
            Assert.True(await backend.IsRunning(config));
            Assert.False(backend.Stopped);

            await backend.Power("shutdown");
            Assert.True(backend.Stopped);
            for (var i = 0; i < 60 && await backend.IsRunning(config); i++) await Task.Delay(1000);
            Assert.False(await backend.IsRunning(config));
            await backend.Ensure(config, settings);
            Assert.True(await backend.IsRunning(config));
            Assert.False(backend.Stopped);
            var after = await Jobs.Start(backend, config, "echo back", null, 30, null);
            Assert.Equal("back\n", (string?)after["output"]);

            var sleep = await Assert.ThrowsAsync<JobError>(() => backend.Power("sleep"));
            Assert.Equal("unsupported", sleep.Code);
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
            await backend.Ensure(config, new MachineSettings { Mode = Modes.Container, Network = false }, _ => { });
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

            await RelaysVncAndSound(config, name);

            // A stopped desktop is started again on the next action.
            await Docker.Run(["exec", name, "sh", "-c", "kill $(cat /tmp/desktop/xvnc.pid)"]);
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

    [Fact]
    public async Task DrivesChromeInTheContainer()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_DOCKER") != "1") return;
        var config = new ConnectorConfig
        {
            MachineId = "rb" + Guid.NewGuid().ToString("N")[..10],
            Name = "msc-real-browser-" + Guid.NewGuid().ToString("N")[..6],
            Secret = "s",
            Server = Environment.GetEnvironmentVariable("MSC_REAL_DOCKER_SERVER") ?? "http://localhost",
        };
        var backend = DockerBackend.Instance;
        var name = Docker.ContainerName(config.MachineId);
        try
        {
            Directory.CreateDirectory(Paths.JobsDir);
            Directory.CreateDirectory(Paths.WorkspaceDir(config.Name));
            // Network off: the pages are data: URLs.
            await backend.Ensure(config, new MachineSettings { Mode = Modes.Container, Network = false }, _ => { });
            // Chrome arrives after the container started (downloaded here on first use, mounted read-only): no recreate.
            await Chrome.Ensure(await Docker.Arch());
            var browser = Assert.IsType<ContainerBrowser>(backend.Browser);
            Assert.Equal("container", browser.Where);

            const string form = """
                <title>Form</title>
                <label>Name <input id="name"></label>
                <select id="color" aria-label="Color"><option>red</option><option value="b">blue</option></select>
                <button onclick="document.title = 'sent:' + document.getElementById('name').value + ':' + document.getElementById('color').value">Send</button>
                <p style="margin-top: 3000px">far below</p>
                """;
            var opened = await browser.Open("data:text/html;charset=utf-8," + Uri.EscapeDataString(form));
            Assert.Equal("Form", (string?)opened["title"]);
            Assert.Equal("container", (string?)opened["where"]);

            // The snapshot: Chrome's accessibility tree with refs; by default only what is in view.
            var view = (string?)(await browser.Snapshot(false))["snapshot"] ?? "";
            var nameRef = System.Text.RegularExpressions.Regex.Match(view, "textbox \"Name\" (@\\d+)").Groups[1].Value;
            var sendRef = System.Text.RegularExpressions.Regex.Match(view, "button \"Send\" (@\\d+)").Groups[1].Value;
            Assert.True(nameRef.Length > 0 && sendRef.Length > 0, view);
            Assert.DoesNotContain("far below", view);
            Assert.Contains("far below", (string?)(await browser.Snapshot(true))["snapshot"] ?? "");

            // Typing (CJK too), a list by its option text or value, and a real click.
            await browser.Fill(nameRef, "Ada 你好");
            await browser.Fill("#color", "blue");
            await browser.Click(sendRef);
            Assert.Equal("sent:Ada 你好:b", (string?)(await browser.Evaluate("document.title"))["value"]);
            await browser.Fill(nameRef, "");
            Assert.Equal("", (string?)(await browser.Evaluate("document.getElementById('name').value"))["value"]);

            await browser.Wait("text=far below", 2000);
            await Assert.ThrowsAsync<JobError>(() => browser.Wait("#missing", 500));
            await Assert.ThrowsAsync<JobError>(() => browser.Click("@999999999"));
            Assert.Equal(2, (int?)(await browser.Evaluate("Promise.resolve(1 + 1)"))["value"]);

            var shot = await browser.Screenshot();
            Assert.Equal("image/png", shot.MimeType);
            Assert.True(shot.Width > 600 && shot.Height > 400, $"{shot.Width}x{shot.Height}");

            // Chrome is on the desktop, so the person sees it there; the next call goes to the same page.
            Assert.True((bool?)(await browser.HandOff())["handedOff"]);
            await browser.Goto("data:text/html,<title>Second</title>");
            Assert.Equal("Second", (string?)(await browser.Evaluate("document.title"))["value"]);
            Assert.True((bool?)(await browser.Finish())["finished"]);
            Assert.Equal("about:blank", (string?)(await browser.Open(null))["url"]);

            // Its profile is in the home volume (sign-ins survive the container), and it runs on the desktop.
            Assert.True((await Docker.Run(["exec", name, "sh", "-c", "test -d $HOME/.config/agentspace-chrome/Default"])).Ok);
            Assert.All(await browser.Diagnose(), c => Assert.Equal(CheckStatus.Ok, c.Status));
        }
        finally
        {
            await backend.Remove(config.MachineId);
            await Docker.Run(["volume", "rm", "-f", $"{name}-home"]);
            try { Directory.Delete(Paths.WorkspaceDir(config.Name), recursive: true); } catch { /* best effort */ }
        }
    }

    /// <summary>
    /// A remote desktop session against a stand-in relay: the session dials it, VNC arrives on channel 0, and once
    /// the viewer turns the sound on (channel 2) a tone played in the container arrives on channel 1; off stops it.
    /// </summary>
    private static async Task RelaysVncAndSound(ConnectorConfig config, string container)
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        using var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();
        var accepted = Task.Run(async () =>
        {
            var context = await listener.GetContextAsync();
            Assert.Equal($"/machines/{config.MachineId}/desktop/test-session-0001/connect", context.Request.Url!.AbsolutePath);
            Assert.Equal("Bearer s", context.Request.Headers["Authorization"]);
            return (await context.AcceptWebSocketAsync(null)).WebSocket;
        });
        var relay = new ConnectorConfig { MachineId = config.MachineId, Name = config.Name, Secret = "s", Server = $"http://127.0.0.1:{port}" };
        await ContainerDesktop.Open(relay, new JsonObject { ["sid"] = "test-session-0001", ["mode"] = "control" });
        using var viewer = await accepted.WaitAsync(TimeSpan.FromSeconds(15));
        // One reader for the whole session (a cancelled ReceiveAsync aborts a WebSocket), timeouts on the queue.
        var inbox = System.Threading.Channels.Channel.CreateUnbounded<byte[]>();
        _ = Task.Run(async () =>
        {
            var message = new MemoryStream();
            var buffer = new byte[64 * 1024];
            try
            {
                while (true)
                {
                    var received = await viewer.ReceiveAsync(buffer, CancellationToken.None);
                    if (received.MessageType == WebSocketMessageType.Close) break;
                    message.Write(buffer, 0, received.Count);
                    if (!received.EndOfMessage) continue;
                    inbox.Writer.TryWrite(message.ToArray());
                    message.SetLength(0);
                }
            }
            catch (WebSocketException) { /* closed */ }
            inbox.Writer.TryComplete();
        });
        async Task<byte[]?> Receive(TimeSpan within)
        {
            if (within <= TimeSpan.Zero) return null;
            using var timeout = new CancellationTokenSource(within);
            try { return await inbox.Reader.ReadAsync(timeout.Token); }
            catch (Exception) { return null; }
        }

        var greeting = await Receive(TimeSpan.FromSeconds(10));
        Assert.Equal(ContainerDesktop.Channel.Vnc, greeting![0]);
        Assert.Equal("RFB 003.008\n", Encoding.ASCII.GetString(greeting, 1, 12));

        var tone = "python3 -c 'import math,struct,sys; sys.stdout.buffer.write(b\"\".join(struct.pack(\"<h\", int(8000*math.sin(2*math.pi*440*i/24000))) for i in range(48000)))' | pacat --format=s16le --rate=24000 --channels=1";
        async Task<int> LoudChunks(TimeSpan within)
        {
            var playing = Docker.Run(["exec", container, "sh", "-c", tone], TimeSpan.FromSeconds(20));
            var loud = 0;
            var until = DateTime.UtcNow + within;
            while (DateTime.UtcNow < until)
            {
                var message = await Receive(until - DateTime.UtcNow);
                if (message is null) break;
                if (message[0] != ContainerDesktop.Channel.Audio) continue;
                Assert.Equal(0, (message.Length - 1) % 2);
                var peak = 0;
                for (var i = 1; i + 1 < message.Length; i += 2) peak = Math.Max(peak, Math.Abs((int)BitConverter.ToInt16(message, i)));
                if (peak > 4000) loud++;
            }
            await playing;
            return loud;
        }
        async Task Control(string json) =>
            await viewer.SendAsync((byte[])[ContainerDesktop.Channel.Control, .. Encoding.UTF8.GetBytes(json)], WebSocketMessageType.Binary, true, CancellationToken.None);

        await Control("""{"audio":true}""");
        await Task.Delay(1000);
        Assert.True(await LoudChunks(TimeSpan.FromSeconds(4)) >= 10, "the tone played in the container reaches the viewer");
        await Control("""{"audio":false}""");
        await Task.Delay(500);
        Assert.Equal(0, await LoudChunks(TimeSpan.FromSeconds(3)));

        await viewer.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "done", CancellationToken.None);
        for (var i = 0; i < 50 && ContainerDesktop.Sessions > 0; i++) await Task.Delay(100);
        Assert.Equal(0, ContainerDesktop.Sessions);
        Assert.False((await Docker.Run(["exec", container, "pgrep", "-x", "parec"])).Ok, "the recording stops with the sound");
    }
}
