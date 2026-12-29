// Jobs: every exec is a job whose files live in ~/.agent-space/jobs/<id> (mounted at /jobs).
// msc jobrun (in the container, or on the computer for the host backend) writes `out` and meta.json; the connector
// only reads them, plus flag files of its own: `background` (exec returned before the end), `notified` and `kill`.
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AgentSpace.Msc;

/// <summary>An error the connector answers with as { code, message } (busy, not_found, container, unsupported…).</summary>
public sealed class JobError(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// meta.json, which the connector and msc jobrun both read and write (across Docker Desktop's file sharing in
/// container mode). On Windows a file can't be replaced while someone reads it, so readers share it as far as they
/// can and writers try again: a runner that failed here used to die and leave its job "starting" or "running".
/// </summary>
internal static class JobFile
{
    private const int Tries = 100;
    private const int RetryMs = 50;

    public static JsonObject Read(string path)
    {
        for (var i = 1; ; i++)
        {
            try
            {
                using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var reader = new StreamReader(stream);
                return JsonNode.Parse(reader.ReadToEnd())!.AsObject();
            }
            catch (Exception error) when (i < 5 && error is IOException or UnauthorizedAccessException && File.Exists(path))
            {
                Thread.Sleep(RetryMs); // being replaced
            }
        }
    }

    /// <summary>`writer` keeps the connector's and the runner's temporary files apart.</summary>
    public static void Write(string path, JsonObject meta, string writer)
    {
        var tmp = $"{path}.{writer}.tmp";
        for (var i = 1; ; i++)
        {
            try
            {
                File.WriteAllText(tmp, meta.ToJsonString());
                File.Move(tmp, path, overwrite: true);
                return;
            }
            catch (Exception error) when (i < Tries && error is IOException or UnauthorizedAccessException && Directory.Exists(Path.GetDirectoryName(path)))
            {
                Thread.Sleep(RetryMs);
            }
        }
    }
}

public static partial class Jobs
{
    public const int MaxRunning = 4;
    /// <summary>How long a job may take to show a sign of life before it counts as one that never started.</summary>
    internal const long StartGraceMs = 60_000;
    private static readonly TimeSpan Retention = TimeSpan.FromDays(7);
    private static readonly HashSet<string> Final = ["exited", "killed", "lost"];

    [GeneratedRegex("^[a-z0-9-]{4,40}$")]
    private static partial Regex IdPattern();

    private static string Dir(string id) => Path.Combine(Paths.JobsDir, id);
    public static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    private static string NewId() => $"j{Base36(Now)}-{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(3))}";

    private static string Base36(long value)
    {
        const string digits = "0123456789abcdefghijklmnopqrstuvwxyz";
        var text = new StringBuilder();
        do { text.Insert(0, digits[(int)(value % 36)]); value /= 36; } while (value > 0);
        return text.ToString();
    }

    public static bool IsFinal(JsonObject meta) => Final.Contains((string?)meta["status"] ?? "");

    public static JsonObject ReadMeta(string id)
    {
        if (!IdPattern().IsMatch(id)) throw new JobError("not_found", $"No job {id}.");
        try
        {
            return JobFile.Read(Path.Combine(Dir(id), "meta.json"));
        }
        catch
        {
            throw new JobError("not_found", $"No job {id} on this machine (jobs are kept 7 days).");
        }
    }

    private static void WriteMeta(string id, JsonObject meta) => JobFile.Write(Path.Combine(Dir(id), "meta.json"), meta, "msc");

    /// <summary>Ends a job whose runner can't do it any more. A status the runner wrote meanwhile stays.</summary>
    private static JsonObject Finish(string id, string status)
    {
        var meta = ReadMeta(id);
        if (IsFinal(meta)) return meta;
        meta["status"] = status;
        meta["finishedAt"] = Now;
        WriteMeta(id, meta);
        return meta;
    }

    private static bool Flag(string id, string name) => File.Exists(Path.Combine(Dir(id), name));
    private static void SetFlag(string id, string name) => File.WriteAllText(Path.Combine(Dir(id), name), "");

    public static List<JsonObject> List()
    {
        string[] ids;
        try
        {
            ids = Directory.GetDirectories(Paths.JobsDir).Select(Path.GetFileName).Where(n => n is not null && IdPattern().IsMatch(n)).ToArray()!;
        }
        catch
        {
            return [];
        }
        var jobs = new List<JsonObject>();
        foreach (var id in ids)
        {
            try { jobs.Add(ReadMeta(id)); } catch { /* half-written or foreign */ }
        }
        return jobs;
    }

    public static List<JsonObject> Running() => List().Where(j => !IsFinal(j)).ToList();

    /// <summary>Cuts a UTF-8 buffer at the last complete character so a split multibyte sequence isn't garbled.</summary>
    internal static int Utf8Boundary(ReadOnlySpan<byte> buffer)
    {
        var end = buffer.Length;
        for (var i = 1; i <= 3 && i <= end; i++)
        {
            var b = buffer[end - i];
            if ((b & 0xc0) == 0x80) continue; // continuation byte
            var need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
            if (need > i) end -= i;
            break;
        }
        return end;
    }

    public sealed record Output(string Text, long NextOffset, long Skipped, long Size);

    /// <summary>Output from absolute byte `offset`, at most maxBytes; `tail` reads the last maxBytes instead.</summary>
    public static Output ReadOutput(string id, long offset = 0, int maxBytes = 65_536, bool tail = false)
    {
        var meta = ReadMeta(id);
        var @base = (long?)meta["base"] ?? 0;
        FileStream stream;
        try
        {
            stream = new FileStream(Path.Combine(Dir(id), "out"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        }
        catch
        {
            return new Output("", @base, 0, @base);
        }
        using (stream)
        {
            var end = @base + stream.Length;
            var start = tail ? Math.Max(@base, end - maxBytes) : Math.Max(offset, @base);
            if (start > end) start = end;
            var skipped = tail ? start - Math.Min(offset, start) : Math.Max(0, @base - offset);
            var buffer = new byte[Math.Min(maxBytes, end - start)];
            stream.Seek(start - @base, SeekOrigin.Begin);
            var read = stream.ReadAtLeast(buffer, buffer.Length, throwOnEndOfStream: false);
            var cut = read == buffer.Length && start + read < end ? Utf8Boundary(buffer.AsSpan(0, read)) : read;
            return new Output(Encoding.UTF8.GetString(buffer, 0, cut), start + cut, skipped, end);
        }
    }

    private static JsonObject Summary(JsonObject meta, Output? output)
    {
        var final = IsFinal(meta);
        var finishedAt = (long?)meta["finishedAt"] ?? Now;
        var summary = new JsonObject
        {
            ["jobId"] = (string?)meta["id"],
            ["status"] = final ? (string?)meta["status"] : "running",
            ["exitCode"] = final ? meta["exitCode"]?.DeepClone() : null,
            ["durationMs"] = finishedAt - ((long?)meta["startedAt"] ?? Now),
        };
        if (output is not null)
        {
            summary["output"] = output.Text;
            summary["nextOffset"] = output.NextOffset;
            summary["skipped"] = output.Skipped;
            summary["size"] = output.Size;
        }
        return summary;
    }

    /// <summary>Starts a command in the container and waits up to `wait` seconds for it to end.</summary>
    public static async Task<JsonObject> Start(IExecutionBackend backend, ConnectorConfig config, string command, string? cwd, int wait, JsonNode? actor)
    {
        if (Running().Count >= MaxRunning) await Reconcile(backend, config);
        if (Running().Count >= MaxRunning)
            throw new JobError("busy", $"{MaxRunning} jobs are already running on this machine; wait for one to finish or stop one with exec_kill.");
        var id = NewId();
        var dir = string.IsNullOrEmpty(cwd) ? backend.Workspace : cwd.StartsWith('/') ? cwd : $"{backend.Workspace}/{cwd}";
        Directory.CreateDirectory(Dir(id));
        Native.Chmod(Dir(id), 0b111_111_111);
        var meta = new JsonObject { ["id"] = id, ["command"] = command, ["cwd"] = dir, ["actor"] = actor?.DeepClone(), ["startedAt"] = Now, ["status"] = "starting", ["base"] = 0 };
        WriteMeta(id, meta);
        Native.Chmod(Path.Combine(Dir(id), "meta.json"), 0b110_110_110);
        var started = await backend.StartJob(config, id, dir, command);
        if (!started.Ok)
        {
            meta["status"] = "lost";
            meta["finishedAt"] = Now;
            WriteMeta(id, meta);
            throw new JobError("container", $"Could not start the command in the container: {started.Stderr}");
        }
        var deadline = Now + wait * 1000L;
        var current = ReadMeta(id);
        while (!IsFinal(current) && Now < deadline)
        {
            await Task.Delay(200);
            current = ReadMeta(id);
        }
        if (!IsFinal(current)) SetFlag(id, "background");
        return Summary(current, ReadOutput(id, tail: true));
    }

    /// <summary>Waits up to `wait` seconds for output past `offset` or for the job to end, then reads from offset.</summary>
    public static async Task<JsonObject> OutputOf(string jobId, long offset, int wait, int maxBytes)
    {
        var deadline = Now + wait * 1000L;
        var meta = ReadMeta(jobId);
        while (!IsFinal(meta) && Now < deadline && ReadOutput(jobId, offset, 1).Size <= offset)
        {
            await Task.Delay(300);
            meta = ReadMeta(jobId);
        }
        return Summary(ReadMeta(jobId), ReadOutput(jobId, offset, maxBytes));
    }

    /// <summary>
    /// SIGTERM to the job's process group, SIGKILL after 5 s if it is still there. The runner then writes the final
    /// status; if it doesn't (it hangs, or it is gone), it is ended too and the status is written here, so the job
    /// always gives its slot back. Throws when the job can't be confirmed to have ended.
    /// </summary>
    public static async Task<JsonObject> Kill(IExecutionBackend backend, ConnectorConfig config, string jobId)
    {
        var meta = ReadMeta(jobId);
        if (IsFinal(meta)) return Summary(meta, null);
        var startedAt = (long?)meta["startedAt"] ?? 0;
        var pid = PidOf(jobId, meta);
        if (pid is null && Now - startedAt < StartGraceMs) throw new JobError("busy", "The job is still starting; try again in a moment.");
        SetFlag(jobId, "kill");
        if (pid is { } group)
        {
            await backend.Signal(config, group, "TERM", startedAt);
            for (var i = 0; i < 25 && !IsFinal(meta); i++)
            {
                await Task.Delay(200);
                meta = ReadMeta(jobId);
            }
            if (!IsFinal(meta)) await backend.Signal(config, group, "KILL", startedAt);
            for (var i = 0; i < 10 && !IsFinal(meta); i++)
            {
                await Task.Delay(200);
                meta = ReadMeta(jobId);
            }
        }
        if (IsFinal(meta)) return Summary(meta, null);

        await backend.EndRunner(config, meta);
        HashSet<string>? live = null;
        for (var i = 0; i < 5; i++)
        {
            live = await backend.LiveJobs(config, [meta]);
            if (live is null || !live.Contains(jobId)) break;
            await Task.Delay(200);
        }
        if (live is null) throw new JobError("container", "Couldn't check whether the job ended: the work container doesn't answer. Try again, or call diagnose.");
        if (live.Contains(jobId)) throw new JobError("busy", "The job didn't end when it was told to; try exec_kill again.");
        return Summary(Finish(jobId, "killed"), null);
    }

    /// <summary>The command's process group: from meta.json, else from the file its shell writes first.</summary>
    private static long? PidOf(string id, JsonObject meta)
    {
        if ((long?)meta["pid"] is > 0 and var pid) return pid;
        try { return long.TryParse(File.ReadAllText(Path.Combine(Dir(id), "pid")).Trim(), out var written) && written > 0 ? written : null; }
        catch { return null; }
    }

    /// <summary>
    /// Marks unfinished jobs as lost when their runner is gone: it never started, was killed, or went with a container
    /// or computer that restarted while msc wasn't looking. Nothing changes while the backend can't tell.
    /// </summary>
    public static async Task Reconcile(IExecutionBackend backend, ConnectorConfig config)
    {
        List<JsonObject> Old() => Running().Where(j => Now - ((long?)j["startedAt"] ?? 0) >= StartGraceMs).ToList();
        async Task<List<string>> Gone(List<JsonObject> jobs) =>
            jobs.Count > 0 && await backend.LiveJobs(config, jobs) is { } live
                ? jobs.Select(j => (string)j["id"]!).Where(id => !live.Contains(id)).ToList()
                : [];

        var gone = await Gone(Old());
        if (gone.Count == 0) return;
        // A runner that just ended may have written a status that isn't visible here yet: look twice.
        await Task.Delay(1000);
        foreach (var id in await Gone(Old().Where(j => gone.Contains((string)j["id"]!)).ToList()))
        {
            if ((string?)Finish(id, "lost")["status"] == "lost") Log.Write($"job {id}: its runner is gone; marked lost");
        }
    }

    /// <summary>After the container (re)started, whatever was running in it is gone.</summary>
    public static void MarkLost(long before)
    {
        foreach (var job in Running())
        {
            if (((long?)job["startedAt"] ?? 0) >= before) continue;
            job["status"] = "lost";
            job["finishedAt"] = Now;
            WriteMeta((string)job["id"]!, job);
        }
    }

    /// <summary>Background jobs that ended and were not reported yet; `report` returns true once it was sent.</summary>
    public static void ReportFinished(Func<JsonObject, bool> report)
    {
        foreach (var job in List())
        {
            var id = (string)job["id"]!;
            if (!IsFinal(job) || !Flag(id, "background") || Flag(id, "notified")) continue;
            var sent = report(new JsonObject
            {
                ["id"] = id,
                ["command"] = (string?)job["command"],
                ["status"] = (string?)job["status"],
                ["exitCode"] = job["exitCode"]?.DeepClone(),
                ["durationMs"] = ((long?)job["finishedAt"] ?? Now) - ((long?)job["startedAt"] ?? Now),
                ["actor"] = job["actor"]?.DeepClone(),
            });
            if (sent) SetFlag(id, "notified");
        }
    }

    public static void SweepOld()
    {
        var cutoff = Now - (long)Retention.TotalMilliseconds;
        foreach (var job in List())
        {
            if (IsFinal(job) && ((long?)job["finishedAt"] ?? (long?)job["startedAt"] ?? 0) < cutoff)
            {
                try { Directory.Delete(Dir((string)job["id"]!), recursive: true); } catch { /* retried next sweep */ }
            }
        }
    }
}
