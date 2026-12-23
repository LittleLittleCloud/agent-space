namespace AgentSpace.Msc;

public static class Log
{
    private static readonly Lock Gate = new();
    private static bool toFile;
    private static bool toConsole = true;

    /// <summary>From `run` on, lines also go to ~/.agent-space/logs/connector.log (kept under ~5 MB).</summary>
    public static void ToFile(bool rotate = true)
    {
        Directory.CreateDirectory(Paths.LogDir);
        toFile = true;
        if (!rotate) return; // the service's instances write to the one log; only the service rotates it
        try
        {
            if (new FileInfo(Paths.LogFile) is { Exists: true, Length: > 5 * 1024 * 1024 })
                File.Move(Paths.LogFile, Paths.LogFile + ".1", overwrite: true);
        }
        catch
        {
            // Rotating is best effort.
        }
    }

    /// <summary>The TUI owns the terminal: lines must not be printed over it.</summary>
    public static void Quiet() => toConsole = false;

    public static void Write(string message)
    {
        var line = $"{DateTime.UtcNow:yyyy-MM-ddTHH:mm:ss.fffZ} {(toFile && Paths.Instance is { } instance ? $"[{instance}] " : "")}{message}";
        lock (Gate)
        {
            if (toConsole) Console.WriteLine(line);
            if (!toFile) return;
            try
            {
                // Shared with the service's other instances (other processes): append, and let them write too.
                using var stream = new FileStream(Paths.LogFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
                var bytes = System.Text.Encoding.UTF8.GetBytes(line + Environment.NewLine);
                stream.Write(bytes);
            }
            catch
            {
                // A full disk must not stop the connector.
            }
        }
    }

    /// <summary>The last `count` lines of the connector log.</summary>
    public static List<string> Tail(int count)
    {
        try
        {
            using var stream = new FileStream(Paths.LogFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var start = Math.Max(0, stream.Length - Math.Max(4096, count * 400L));
            stream.Seek(start, SeekOrigin.Begin);
            using var reader = new StreamReader(stream);
            var lines = reader.ReadToEnd().Split('\n').Select(l => l.TrimEnd('\r')).Where(l => l.Length > 0).ToList();
            if (start > 0 && lines.Count > 0) lines.RemoveAt(0); // probably cut in the middle
            return lines.Count > count ? lines[^count..] : lines;
        }
        catch
        {
            return [];
        }
    }
}
