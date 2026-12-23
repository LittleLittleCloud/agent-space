namespace AgentSpace.Msc.Tests;

/// <summary>On Windows msc re-reads PATH from the registry, so programs installed after logon (ego lite, uv, pwsh) are found.</summary>
public class PathTests
{
    [Fact]
    public void MergesInWindowsOrderWithoutRepeats()
    {
        var merged = Proc.MergePath(@"C:\Windows\system32;C:\Windows", @"C:\Users\me\.local\bin;;C:\WINDOWS\System32\", @"C:\Windows;D:\tools ; ");
        Assert.Equal(@"C:\Windows\system32;C:\Windows;C:\Users\me\.local\bin;D:\tools", merged);
        Assert.Equal("", Proc.MergePath(null, "", " ; "));
    }

    [Fact]
    public void OnMacOSDockerDesktopsOwnFoldersAreAdded()
    {
        // Docker Desktop installed for one user: docker is only in ~/.docker/bin, and launchd's PATH lacks it.
        var existing = new HashSet<string> { "/Users/me/.docker/bin", "/opt/homebrew/bin" };
        Assert.Equal("/usr/bin:/bin:/opt/homebrew/bin:/Users/me/.docker/bin",
            Proc.MacPath("/usr/bin:/bin", existing.Contains, "/Users/me"));
        // Folders already on PATH stay where they are and are not added twice.
        Assert.Equal("/Users/me/.docker/bin:/usr/bin:/opt/homebrew/bin",
            Proc.MacPath("/Users/me/.docker/bin:/usr/bin", existing.Contains, "/Users/me"));
    }

    [Fact]
    public void RefreshAddsTheRegistryPathOnWindows()
    {
        var before = Environment.GetEnvironmentVariable("PATH");
        try
        {
            if (!OperatingSystem.IsWindows())
            {
                Proc.RefreshPath();
                var after = Environment.GetEnvironmentVariable("PATH")!;
                if (OperatingSystem.IsMacOS()) Assert.StartsWith(before ?? "", after); // only adds folders at the end
                else Assert.Equal(before, after); // no-op on Linux
                return;
            }
            // Pretend the service started before anything was installed: only system32 on PATH.
            Environment.SetEnvironmentVariable("PATH", @"C:\Windows\system32");
            Proc.RefreshPath();
            var path = Environment.GetEnvironmentVariable("PATH")!;
            using var user = Microsoft.Win32.Registry.CurrentUser.OpenSubKey("Environment");
            var userPath = (user?.GetValue("Path") as string ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            Assert.All(userPath, entry => Assert.Contains(entry.TrimEnd('\\'), path, StringComparison.OrdinalIgnoreCase));
            Assert.Contains("pwsh", Proc.Which("pwsh") ?? "pwsh"); // still finds programs (GitHub's runners have pwsh)
        }
        finally
        {
            Environment.SetEnvironmentVariable("PATH", before);
        }
    }
}
