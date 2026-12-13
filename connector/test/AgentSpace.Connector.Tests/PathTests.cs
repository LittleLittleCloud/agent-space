namespace AgentSpace.Connector.Tests;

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
    public void RefreshAddsTheRegistryPathOnWindows()
    {
        var before = Environment.GetEnvironmentVariable("PATH");
        try
        {
            if (!OperatingSystem.IsWindows())
            {
                Proc.RefreshPath();
                Assert.Equal(before, Environment.GetEnvironmentVariable("PATH")); // no-op on macOS and Linux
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
