namespace AgentSpace.Connector.Tests;

/// <summary>
/// Against the real cua computer-server: installs it with uv into the test home, starts it the way msc
/// does and runs the commands that change nothing on the desktop. Opt-in (downloads ~100 MB and needs
/// uv): MSC_REAL_CUA=1 dotnet test. Without Screen Recording for cua's Python (macOS), the screenshot
/// must fail with the message that says how to grant it.
/// </summary>
[Collection("agent-space home")]
public class RealCuaTests
{
    [Fact]
    public async Task InstallsStartsAndAnswersReadOnlyCommands()
    {
        if (Environment.GetEnvironmentVariable("MSC_REAL_CUA") != "1") return;
        Environment.SetEnvironmentVariable("MSC_CUA_URL", null);
        await CuaComputer.Install(line => Console.WriteLine($"install: {line}"));
        Assert.True(CuaComputer.Installed);
        var computer = CuaComputer.Host;
        try
        {
            var (x, y) = await computer.CursorPosition();
            Console.WriteLine($"cursor: {x},{y}");

            try
            {
                var shot = await computer.Screenshot();
                Console.WriteLine($"screenshot: {shot.MimeType} {shot.Width}x{shot.Height}, {shot.Base64.Length * 3 / 4 / 1024} KB");
                Assert.Equal("image/jpeg", shot.MimeType);
                Assert.Equal(await computer.ScreenSize(), (shot.Width, shot.Height));
            }
            catch (JobError denied) when (OperatingSystem.IsMacOS() && denied.Message.Contains("Screen Recording"))
            {
                Console.WriteLine($"screenshot not allowed: {denied.Message}");
                Assert.Contains(CuaComputer.PermissionHolder, denied.Message);
            }

            var (w, h) = await computer.ScreenSize();
            Console.WriteLine($"coordinate space: {w}x{h}, screen {Native.MainDisplayPoints()}");
            Assert.InRange(w, 1, CuaComputer.MaxWidth);

            // Pillow from the venv scales and converts (the same path a real screenshot takes).
            var resized = await CuaComputer.Resize(Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), 64, 40);
            var info = CuaComputer.ImageInfo(resized);
            Assert.Equal(("image/jpeg", ((int, int)?)(64, 40)), (info.Mime, info.Size));

            var checks = await computer.Diagnose();
            Assert.Contains(checks, c => c.Id == "computer" && c.Status == CheckStatus.Ok && c.Detail.Contains("running"));
        }
        finally
        {
            await computer.Stop();
        }
    }
}
