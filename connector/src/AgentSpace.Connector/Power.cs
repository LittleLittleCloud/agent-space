// The fixed host actions. Nothing else from the space ever runs on the host.
using System.Text.Json.Nodes;

namespace AgentSpace.Connector;

public static class Power
{
    public const int DelayMs = 3000;

    private static (string File, string[] Args)? CommandFor(string action)
    {
        if (OperatingSystem.IsMacOS())
        {
            return action switch
            {
                "reboot" => ("osascript", ["-e", "tell application \"System Events\" to restart"]),
                "shutdown" => ("osascript", ["-e", "tell application \"System Events\" to shut down"]),
                "sleep" => ("pmset", ["sleepnow"]),
                "lock" => ("pmset", ["displaysleepnow"]),
                _ => null,
            };
        }
        if (OperatingSystem.IsLinux())
        {
            return action switch
            {
                "reboot" => ("systemctl", ["reboot"]),
                "shutdown" => ("systemctl", ["poweroff"]),
                "sleep" => ("systemctl", ["suspend"]),
                "lock" => ("loginctl", ["lock-sessions"]),
                _ => null,
            };
        }
        if (OperatingSystem.IsWindows())
        {
            return action switch
            {
                "reboot" => ("shutdown", ["/r", "/t", "0"]),
                "shutdown" => ("shutdown", ["/s", "/t", "0"]),
                "sleep" => ("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]),
                "lock" => ("rundll32.exe", ["user32.dll,LockWorkStation"]),
                _ => null,
            };
        }
        return null;
    }

    /// <summary>Answers first, acts a few seconds later: a reboot would otherwise cut the answer off.</summary>
    public static JsonObject Schedule(string action)
    {
        var command = CommandFor(action) ?? throw new JobError("unsupported", $"{action} is not supported on {HostFacts.Platform}.");
        _ = Task.Run(async () =>
        {
            await Task.Delay(DelayMs);
            Log.Write($"power: {action}");
            var result = await Proc.Run(command.File, command.Args, TimeSpan.FromSeconds(30));
            if (!result.Ok) Log.Write($"power {action} failed ({result.Code}): {result.Stderr}");
        });
        return new JsonObject { ["accepted"] = true, ["action"] = action, ["inSeconds"] = DelayMs / 1000 };
    }
}
